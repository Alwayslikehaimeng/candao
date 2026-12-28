import test from 'node:test'
import assert from 'node:assert/strict'
import * as fc from 'fast-check'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { loadTsModule } from './helpers/load-ts.mjs'

test('PBT[05a96c6][C-INV-1]: 双通道字幕队列随机操作状态机（GPU单并发互斥 + 暂停零启动 + shutdown后零幽灵重拉）', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'candao-pbt-wf-'))
  try {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.constantFrom('enqueue1', 'enqueue2', 'enqueueForce', 'pause', 'resume', 'cancel', 'retry', 'tick', 'shutdown'),
          { minLength: 5, maxLength: 25 }
        ),
        async (ops) => {
          const videos = new Map()
          for (let i = 1; i <= 3; i++) {
            const p = join(dir, `V-${i}.mp4`)
            writeFileSync(p, 'v')
            videos.set(i, { id: i, code: `V-${i}`, title: `t${i}`, file_path: p })
          }
          let nextTaskId = 1
          const tasks = new Map()
          let shutdownCalled = false
          let ghostCallsAfterShutdown = 0
          let activeGpuRunning = 0
          let maxObservedGpuRunning = 0
          let pausedGpuStarts = 0
          let isPausedRef = false
          const pendingResolvers = []

          const dbMock = {
            listWorkflowTasks: () => Array.from(tasks.values()),
            getWorkflowTask: (id) => tasks.get(id) || null,
            getNextOnlinePrecheckTasks: (limit) =>
              Array.from(tasks.values())
                .filter((t) => t.online_status === 'pending' && (t.overall_status === 'queued' || t.overall_status === 'paused'))
                .slice(0, limit),
            getNextGpuQueuedTask: () =>
              Array.from(tasks.values()).find(
                (t) => t.overall_status === 'queued' && (t.online_status === 'missed' || t.online_status === 'skipped')
              ) || null,
            enqueueWorkflowTask: (videoId, onlineStatus = 'pending', statusMessage = '', forceReset = false) => {
              const existing = Array.from(tasks.values()).find(
                (t) => t.video_id === videoId && ['queued', 'paused', 'running'].includes(t.overall_status)
              )
              if (existing) {
                if (forceReset && existing.overall_status !== 'running') {
                  existing.online_status = onlineStatus
                  existing.overall_status = 'queued'
                  existing.status_message = statusMessage
                }
                return existing
              }
              const v = videos.get(videoId)
              const t = {
                id: nextTaskId++,
                video_id: videoId,
                video_code: v.code,
                video_title: v.title,
                file_path: v.file_path,
                cover_path: null,
                subtitle_status: 'pending',
                online_status: onlineStatus,
                subtitle_source: null,
                overall_status: 'queued',
                current_stage: null,
                progress: 0,
                status_message: statusMessage,
                error_message: null,
                created_at: '',
                updated_at: ''
              }
              tasks.set(t.id, t)
              return t
            },
            updateWorkflowTask: (id, patch) => {
              const t = tasks.get(id)
              if (t) Object.assign(t, patch)
            },
            recoverInterruptedTasks: () => 0,
            deleteWorkflowTask: (id) => tasks.delete(id),
            clearFinishedWorkflowTasks: () => {}
          }

          const { workflowManager } = loadTsModule('src/main/workflow/workflow-manager.ts', {
            electron: { BrowserWindow: { getAllWindows: () => [] } },
            '../database/video': { getVideo: (id) => videos.get(id) || null },
            '../database/workflow-db': dbMock,
            '../vault/vault-manager': {
              attachAndEncryptSubtitle: () => true,
              getVaultRecord: () => null,
              getVaultRecordByPath: () => null,
              getVaultSubtitles: () => []
            },
            './workflow-config': {
              getWorkflowGeneralConfig: () => ({
                yimu_dir: '',
                yimu_python_path: '',
                default_check_subtitle: true,
                close_to_tray_when_busy: true,
                enable_xunlei_precheck: true
              })
            },
            './xunlei-sub': {
              runXunleiSubtitlePrecheck: (_video, opts) => {
                if (shutdownCalled) ghostCallsAfterShutdown++
                return new Promise((resolve) => {
                  const finish = () => resolve({ hit: false, reason: 'miss' })
                  opts?.signal?.addEventListener('abort', finish, { once: true })
                  pendingResolvers.push(finish)
                })
              }
            },
            './yimu-runner': {
              getExpectedSrtPath: (fp) => fp.replace(/\.[^.]+$/, '.srt'),
              startYiMuRunner: (video) => {
                if (shutdownCalled) ghostCallsAfterShutdown++
                if (isPausedRef) pausedGpuStarts++
                activeGpuRunning++
                if (activeGpuRunning > maxObservedGpuRunning) maxObservedGpuRunning = activeGpuRunning
                let rej
                const promise = new Promise((resolve, reject) => {
                  rej = reject
                  pendingResolvers.push(() => {
                    activeGpuRunning = Math.max(0, activeGpuRunning - 1)
                    resolve({ outputPath: video.file_path.replace(/\.[^.]+$/, '.srt') })
                  })
                })
                return {
                  abort: () => {
                    activeGpuRunning = Math.max(0, activeGpuRunning - 1)
                    rej?.(new Error('ABORTED'))
                  },
                  promise
                }
              }
            }
          })

          for (const op of ops) {
            if (op === 'enqueue1') workflowManager.enqueue([1])
            else if (op === 'enqueue2') workflowManager.enqueue([2, 3])
            else if (op === 'enqueueForce') workflowManager.enqueue([1], { forceYiMu: true })
            else if (op === 'pause') {
              isPausedRef = true
              workflowManager.pauseQueue()
            } else if (op === 'resume') {
              if (!shutdownCalled) {
                isPausedRef = false
                workflowManager.resumeQueue()
              }
            } else if (op === 'cancel') {
              const first = Array.from(tasks.keys())[0]
              if (first) workflowManager.cancelTask(first)
            } else if (op === 'retry') {
              const first = Array.from(tasks.keys())[0]
              if (first && !shutdownCalled) workflowManager.retryTask(first)
            } else if (op === 'tick') {
              const fn = pendingResolvers.shift()
              if (fn) fn()
              await new Promise((r) => setTimeout(r, 2))
            } else if (op === 'shutdown') {
              shutdownCalled = true
              isPausedRef = true
              workflowManager.shutdown()
            }
          }

          while (pendingResolvers.length > 0) {
            pendingResolvers.shift()()
          }
          await new Promise((r) => setTimeout(r, 10))

          assert.ok(maxObservedGpuRunning <= 1, `GPU 并发不得超过 1，实际=${maxObservedGpuRunning}`)
          assert.equal(pausedGpuStarts, 0, 'GPU 暂停态绝不能启动新的 YiMu 任务')
          assert.equal(ghostCallsAfterShutdown, 0, 'shutdown 后绝不能再派发新任务')
        }
      ),
      { numRuns: 30 }
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
