import { BrowserWindow } from 'electron'
import { existsSync, rmSync, statSync } from 'fs'
import { dirname } from 'path'
import { getSetting, setSetting } from '../database/schema'
import { getVideo } from '../database/video'
import {
  listWorkflowTasks,
  getWorkflowTask,
  getNextOnlinePrecheckTasks,
  getNextGpuQueuedTask,
  enqueueWorkflowTask,
  updateWorkflowTask,
  recoverInterruptedTasks,
  deleteWorkflowTask,
  clearFinishedWorkflowTasks
} from '../database/workflow-db'
import { getWorkflowGeneralConfig } from './workflow-config'
import { runXunleiSubtitlePrecheck } from './xunlei-sub'
import { startYiMuRunner, getExpectedSrtPath } from './yimu-runner'
import {
  attachAndEncryptSubtitle,
  getVaultRecord,
  getVaultRecordByPath,
  getVaultSubtitles
} from '../vault/vault-manager'
import type {
  EnqueueOptions,
  EnqueueWorkflowResult,
  LocalSubtitleStatus,
  WorkflowOnlineStatus,
  WorkflowSnapshot,
  WorkflowStage
} from '../../shared/types'

const MAX_LOGS = 300
const FAST_CONCURRENCY = 2
const PAUSED_SETTING_KEY = 'workflow_queue_paused'

function readPersistedPausedState(): boolean {
  try {
    return getSetting(PAUSED_SETTING_KEY) === 'true'
  } catch {
    return false
  }
}

function writePersistedPausedState(paused: boolean): void {
  try {
    setSetting(PAUSED_SETTING_KEY, paused ? 'true' : 'false')
  } catch {}
}

class WorkflowManager {
  private paused = false
  private shuttingDown = false
  private activeTaskId: number | null = null
  private activeVideoId: number | null = null
  private activeAbort: (() => void) | null = null
  private loopRunning = false
  private fastControllers = new Map<number, { videoId: number; controller: AbortController }>()
  private logs: string[] = []
  private broadcastTimer: NodeJS.Timeout | null = null

  init(): void {
    const recovered = recoverInterruptedTasks()
    if (recovered > 0) {
      this.appendLog(`[队列] 已恢复 ${recovered} 个上次中断的字幕任务`)
    }
    const persistedPaused = readPersistedPausedState()
    const hasPausedTasks = listWorkflowTasks().some((t) => t.overall_status === 'paused')
    if (persistedPaused || hasPausedTasks) {
      this.paused = true
      this.appendLog('[队列] 已保留上次暂停状态，点击「恢复队列」后继续后台生成字幕')
    }
    this.scheduleFastPrecheck()
    if (!this.paused) {
      this.scheduleLoop()
    }
  }

  hasActiveTasks(): boolean {
    if (this.fastControllers.size > 0) return true
    const tasks = listWorkflowTasks()
    return tasks.some(
      (t) =>
        t.overall_status === 'running' ||
        t.overall_status === 'queued' ||
        ((t.overall_status === 'paused') && (t.online_status === 'running' || t.online_status === 'pending'))
    )
  }

  isPaused(): boolean {
    return this.paused
  }

  checkLocalSubtitle(filePath: string): LocalSubtitleStatus {
    const vaultRec = getVaultRecordByPath(filePath)
    if (vaultRec) {
      const subs = getVaultSubtitles(vaultRec.video_id).filter((s) => existsSync(s.vault_path))
      if (subs.length > 0) {
        return {
          exists: true,
          path: subs[0].original_filename,
          size: subs[0].file_size || 1
        }
      }
      return { exists: false, path: '', size: 0 }
    }

    const srtPath = getExpectedSrtPath(filePath)
    try {
      if (existsSync(srtPath)) {
        const size = statSync(srtPath).size
        return { exists: size > 0, path: srtPath, size }
      }
    } catch {}
    return { exists: false, path: srtPath, size: 0 }
  }

  getSnapshot(): WorkflowSnapshot {
    return {
      paused: this.paused,
      activeTaskId: this.activeTaskId,
      tasks: listWorkflowTasks(),
      logs: [...this.logs]
    }
  }

  enqueue(videoIds: number[], options?: EnqueueOptions): EnqueueWorkflowResult {
    const forceYiMu = Boolean(options?.forceYiMu)
    const general = getWorkflowGeneralConfig()
    const enablePrecheck = !forceYiMu && general.enable_xunlei_precheck

    let enqueuedCount = 0
    let skippedExistingCount = 0

    for (const vid of videoIds) {
      const video = getVideo(vid)
      if (!video) continue

      if (!forceYiMu) {
        const localSub = this.checkLocalSubtitle(video.file_path)
        if (localSub.exists) {
          skippedExistingCount++
          this.appendLog(`[队列] ${video.code} 已有本地字幕 (${localSub.path})，已自动跳过保护`)
          continue
        }
      }

      const onlineStatus: WorkflowOnlineStatus = enablePrecheck ? 'pending' : 'skipped'
      const statusMessage = forceYiMu
        ? '已指定强制喰译重制，等待 GPU 队列...'
        : enablePrecheck
          ? '等待迅雷字幕严苛预检...'
          : '等待排队中...'

      const created = enqueueWorkflowTask(vid, onlineStatus, statusMessage, forceYiMu)
      if (created) {
        enqueuedCount++
        if (forceYiMu) {
          const runningFast = this.fastControllers.get(created.id)
          if (runningFast) {
            runningFast.controller.abort()
            this.fastControllers.delete(created.id)
          }
          if (this.paused) {
            updateWorkflowTask(created.id, {
              overall_status: 'paused',
              status_message: '已指定强制喰译重制，队列已暂停（恢复后自动执行）'
            })
          }
        } else if (!enablePrecheck && this.paused) {
          updateWorkflowTask(created.id, {
            overall_status: 'paused',
            status_message: '队列已暂停（恢复后自动执行）'
          })
        }
      }
    }

    this.broadcastNow()
    this.scheduleFastPrecheck()
    this.scheduleLoop()

    return {
      snapshot: this.getSnapshot(),
      enqueuedCount,
      skippedExistingCount
    }
  }

  pauseQueue(): WorkflowSnapshot {
    if (this.paused) return this.getSnapshot()
    this.paused = true
    writePersistedPausedState(true)
    this.appendLog('[队列] 用户已暂停 GPU 队列，正在释放显卡显存（迅雷预检快通道不受影响）...')
    if (this.activeTaskId !== null) {
      const task = getWorkflowTask(this.activeTaskId)
      if (task) {
        const nextSub = task.subtitle_status === 'done' ? 'done' : 'pending'
        updateWorkflowTask(task.id, {
          overall_status: 'paused',
          subtitle_status: nextSub,
          current_stage: null,
          status_message: '已暂停（显卡已释放）'
        })
      }
      this.activeAbort?.()
    }
    this.broadcastNow()
    return this.getSnapshot()
  }

  resumeQueue(): WorkflowSnapshot {
    if (!this.paused) {
      writePersistedPausedState(false)
      this.scheduleFastPrecheck()
      this.scheduleLoop()
      return this.getSnapshot()
    }
    this.paused = false
    writePersistedPausedState(false)
    this.appendLog('[队列] 队列已恢复，继续后台生成字幕')
    const tasks = listWorkflowTasks()
    for (const t of tasks) {
      if (t.overall_status === 'paused') {
        updateWorkflowTask(t.id, {
          overall_status: 'queued',
          status_message:
            t.online_status === 'pending' ? '等待迅雷字幕严苛预检...' : '等待排队中...'
        })
      }
    }
    this.broadcastNow()
    this.scheduleFastPrecheck()
    this.scheduleLoop()
    return this.getSnapshot()
  }

  cancelTask(taskId: number): WorkflowSnapshot {
    const task = getWorkflowTask(taskId)
    if (!task) return this.getSnapshot()

    const fast = this.fastControllers.get(taskId)
    if (fast) {
      fast.controller.abort()
      this.fastControllers.delete(taskId)
    }

    if (this.activeTaskId === taskId) {
      updateWorkflowTask(taskId, {
        overall_status: 'cancelled',
        current_stage: null,
        status_message: '已取消'
      })
      this.activeAbort?.()
    } else if (
      task.overall_status === 'queued' ||
      task.overall_status === 'paused' ||
      task.online_status === 'running'
    ) {
      updateWorkflowTask(taskId, {
        overall_status: 'cancelled',
        online_status: task.online_status === 'running' || task.online_status === 'pending' ? 'skipped' : task.online_status,
        current_stage: null,
        status_message: '已取消'
      })
    } else {
      deleteWorkflowTask(taskId)
    }
    this.broadcastNow()
    return this.getSnapshot()
  }

  cancelByVideoId(videoId: number): void {
    if (this.activeVideoId === videoId) {
      this.activeAbort?.()
    }
    for (const [tid, entry] of this.fastControllers.entries()) {
      if (entry.videoId === videoId) {
        entry.controller.abort()
        this.fastControllers.delete(tid)
      }
    }
  }

  retryTask(taskId: number): WorkflowSnapshot {
    const task = getWorkflowTask(taskId)
    if (!task) return this.getSnapshot()
    const keepOnline = task.online_status === 'missed' || task.online_status === 'skipped'
      ? task.online_status
      : 'pending'
    updateWorkflowTask(taskId, {
      overall_status: this.paused && keepOnline !== 'pending' ? 'paused' : 'queued',
      subtitle_status: 'pending',
      online_status: keepOnline,
      current_stage: null,
      progress: 0,
      status_message: keepOnline === 'pending' ? '重新进入迅雷预检...' : '重新排队等待喰译...',
      error_message: null
    })
    this.broadcastNow()
    this.scheduleFastPrecheck()
    this.scheduleLoop()
    return this.getSnapshot()
  }

  clearFinished(): WorkflowSnapshot {
    clearFinishedWorkflowTasks()
    this.broadcastNow()
    return this.getSnapshot()
  }

  clearLogs(): WorkflowSnapshot {
    this.logs = []
    this.broadcastNow()
    return this.getSnapshot()
  }

  shutdown(): void {
    this.shuttingDown = true
    this.paused = true
    for (const [tid, entry] of this.fastControllers.entries()) {
      entry.controller.abort()
      const task = getWorkflowTask(tid)
      if (task && task.online_status === 'running') {
        updateWorkflowTask(tid, {
          online_status: 'pending',
          current_stage: null,
          status_message: '软件退出时已中止预检，下次启动继续'
        })
      }
    }
    this.fastControllers.clear()

    if (this.activeTaskId !== null) {
      const task = getWorkflowTask(this.activeTaskId)
      if (task && task.overall_status === 'running') {
        const nextSub = task.subtitle_status === 'done' ? 'done' : 'pending'
        updateWorkflowTask(task.id, {
          overall_status: 'queued',
          subtitle_status: nextSub,
          current_stage: null,
          status_message: '软件退出时已保存断点，下次启动继续'
        })
      }
      this.activeAbort?.()
    }
  }

  private appendLog(line: string): void {
    const now = new Date()
    const ts = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`
    this.logs.push(`[${ts}] ${line}`)
    if (this.logs.length > MAX_LOGS) {
      this.logs.splice(0, this.logs.length - MAX_LOGS)
    }
    this.broadcastThrottled()
  }

  private broadcastNow(): void {
    if (this.broadcastTimer) {
      clearTimeout(this.broadcastTimer)
      this.broadcastTimer = null
    }
    const snapshot = this.getSnapshot()
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send('workflow:updated', snapshot)
      }
    }
  }

  private broadcastThrottled(): void {
    if (this.broadcastTimer) return
    this.broadcastTimer = setTimeout(() => {
      this.broadcastTimer = null
      this.broadcastNow()
    }, 250)
  }

  private notifyVideoUpdated(videoId: number): void {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send('workflow:videoUpdated', videoId)
      }
    }
  }

  /**
   * 快通道：0 显存迅雷字幕严苛预检（最大并发 2，不受 GPU 暂停影响）
   */
  private scheduleFastPrecheck(): void {
    if (this.shuttingDown) return
    const slots = FAST_CONCURRENCY - this.fastControllers.size
    if (slots <= 0) return

    const pendingTasks = getNextOnlinePrecheckTasks(slots)
    for (const task of pendingTasks) {
      if (this.fastControllers.has(task.id)) continue
      const video = getVideo(task.video_id)
      if (!video) {
        deleteWorkflowTask(task.id)
        this.broadcastNow()
        continue
      }

      const controller = new AbortController()
      this.fastControllers.set(task.id, { videoId: task.video_id, controller })

      updateWorkflowTask(task.id, {
        online_status: 'running',
        current_stage: 'searching',
        status_message: '正在迅雷字幕库严苛检索与 5 层质检...'
      })
      this.broadcastNow()

      const generalCfg = getWorkflowGeneralConfig()
      runXunleiSubtitlePrecheck(video, {
        signal: controller.signal,
        onLog: (line) => this.appendLog(line),
        extraFfprobeDirs: generalCfg.yimu_dir ? [generalCfg.yimu_dir] : []
      })
        .then((res) => {
          const fresh = getWorkflowTask(task.id)
          if (!fresh || fresh.overall_status === 'cancelled' || controller.signal.aborted) {
            return
          }
          if (res.hit) {
            updateWorkflowTask(task.id, {
              online_status: 'hit',
              subtitle_status: 'done',
              subtitle_source: 'xunlei',
              overall_status: 'done',
              current_stage: null,
              progress: 100,
              error_message: null,
              status_message: res.summary
            })
            this.notifyVideoUpdated(task.video_id)
          } else {
            this.appendLog(`[迅雷预检] ${video.code} 未命中达标字幕（${res.reason}），转入喰译 GPU 队列`)
            updateWorkflowTask(task.id, {
              online_status: 'missed',
              overall_status: this.paused ? 'paused' : 'queued',
              current_stage: null,
              status_message: this.paused
                ? '迅雷未命中达标字幕，队列已暂停（恢复后自动喰译）'
                : '迅雷未命中达标字幕，排队等待喰译 GPU 生成...'
            })
            this.scheduleLoop()
          }
        })
        .catch((err: any) => {
          const fresh = getWorkflowTask(task.id)
          if (!fresh || fresh.overall_status === 'cancelled' || controller.signal.aborted) {
            return
          }
          this.appendLog(`[迅雷预检] ${video.code} 检索异常（${err?.message || err}），转入喰译 GPU 队列`)
          updateWorkflowTask(task.id, {
            online_status: 'missed',
            overall_status: this.paused ? 'paused' : 'queued',
            current_stage: null,
            status_message: this.paused
              ? '迅雷预检异常，队列已暂停（恢复后自动喰译）'
              : '迅雷预检异常，排队等待喰译 GPU 生成...'
          })
          this.scheduleLoop()
        })
        .finally(() => {
          this.fastControllers.delete(task.id)
          if (!this.shuttingDown) {
            this.broadcastNow()
            this.scheduleFastPrecheck()
          }
        })
    }
  }

  private scheduleLoop(): void {
    if (this.shuttingDown || this.loopRunning || this.paused) return
    this.loopRunning = true
    this.processLoop().finally(() => {
      this.loopRunning = false
    })
  }

  /**
   * 慢通道：单通道独占 GPU 串行调度（仅消费 online_status IN ('missed', 'skipped')）
   */
  private async processLoop(): Promise<void> {
    while (!this.paused) {
      const task = getNextGpuQueuedTask()
      if (!task) break

      this.activeTaskId = task.id
      this.activeVideoId = task.video_id

      const video = getVideo(task.video_id)
      if (!video) {
        deleteWorkflowTask(task.id)
        this.activeTaskId = null
        this.activeVideoId = null
        this.broadcastNow()
        continue
      }

      const srtPath = getExpectedSrtPath(video.file_path)
      updateWorkflowTask(task.id, {
        overall_status: 'running',
        subtitle_status: 'running',
        current_stage: 'transcribing',
        progress: 0,
        error_message: null,
        status_message: '启动喰译语音识别与字幕翻译...'
      })
      this.broadcastNow()

      try {
        const handle = startYiMuRunner(video, {
          onProgress: (stage: WorkflowStage, progress: number, message: string) => {
            updateWorkflowTask(
              task.id,
              { current_stage: stage, progress, status_message: message },
              false
            )
            this.broadcastThrottled()
          },
          onLog: (line) => this.appendLog(line)
        })
        this.activeAbort = handle.abort

        try {
          const runRes = await handle.promise
          if (getVaultRecord(video.id) && runRes?.outputPath && existsSync(runRes.outputPath)) {
            attachAndEncryptSubtitle(video.id, runRes.outputPath)
            const tempDir = dirname(runRes.outputPath)
            if (tempDir.includes('candao-yimu-')) {
              try {
                rmSync(tempDir, { recursive: true, force: true })
              } catch {}
            }
          }
        } catch (err: any) {
          if (err?.message !== 'ABORTED') {
            updateWorkflowTask(task.id, {
              subtitle_status: 'failed',
              overall_status: 'failed',
              current_stage: null,
              error_message: err?.message || String(err),
              status_message: '中文字幕生成失败'
            })
          }
          throw err
        } finally {
          this.activeAbort = null
        }

        const freshDone = getWorkflowTask(task.id)
        if (freshDone && freshDone.overall_status === 'running') {
          updateWorkflowTask(task.id, {
            subtitle_status: 'done',
            subtitle_source: 'yimu',
            overall_status: 'done',
            current_stage: null,
            progress: 100,
            status_message: `喰译精制完成: ${srtPath}`
          })
          this.appendLog(`[队列] ${video.code} 中文字幕生成完成`)
          this.notifyVideoUpdated(task.video_id)
        }
      } catch (err: any) {
        if (err?.message !== 'ABORTED') {
          this.appendLog(`[队列] ${video.code} 任务异常: ${err?.message || err}`)
        }
      } finally {
        this.activeAbort = null
        this.activeTaskId = null
        this.activeVideoId = null
        this.broadcastNow()
      }
    }
  }
}

export const workflowManager = new WorkflowManager()
