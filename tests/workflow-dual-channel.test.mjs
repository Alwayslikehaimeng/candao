import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadTsModule } from './helpers/load-ts.mjs'

const tmpDir = mkdtempSync(join(tmpdir(), 'candao-wf-'))
test.after(() => {
  rmSync(tmpDir, { recursive: true, force: true })
})

function createTestEnv(overrides = {}) {
  const videos = new Map()
  let nextTaskId = 1
  const tasks = new Map()
  const yimuStarted = []
  const xunleiStarted = []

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
      const task = {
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
      tasks.set(task.id, task)
      return task
    },
    updateWorkflowTask: (id, patch) => {
      const t = tasks.get(id)
      if (t) Object.assign(t, patch)
    },
    recoverInterruptedTasks: () => 0,
    deleteWorkflowTask: (id) => tasks.delete(id),
    clearFinishedWorkflowTasks: () => {
      for (const [k, t] of tasks.entries()) {
        if (t.overall_status === 'done' || t.overall_status === 'cancelled') tasks.delete(k)
      }
    }
  }

  const mod = loadTsModule('src/main/workflow/workflow-manager.ts', {
    electron: { BrowserWindow: { getAllWindows: () => [] } },
    '../database/video': { getVideo: (id) => videos.get(id) || null },
    '../database/workflow-db': dbMock,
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
      runXunleiSubtitlePrecheck: async (video, opts) => {
        xunleiStarted.push({ video, signal: opts?.signal })
        if (overrides.runXunlei) return overrides.runXunlei(video, opts)
        return { hit: false, reason: '未命中' }
      }
    },
    './yimu-runner': {
      getExpectedSrtPath: (fp) => fp.replace(/\.[^.]+$/, '.srt'),
      startYiMuRunner: (video) => {
        yimuStarted.push(video.id)
        return {
          abort: () => {},
          promise: Promise.resolve({ outputPath: video.file_path.replace(/\.[^.]+$/, '.srt') })
        }
      }
    }
  })

  return { workflowManager: mod.workflowManager, videos, tasks, yimuStarted, xunleiStarted }
}

test('普通入队跳过已有非空 .srt；forceYiMu=true 跳过迅雷直奔 GPU', async () => {
  const { workflowManager, videos, tasks } = createTestEnv()
  const vp = join(tmpDir, 'EXISTING-001.mp4')
  const srt = join(tmpDir, 'EXISTING-001.srt')
  writeFileSync(vp, 'video')
  writeFileSync(srt, '1\n00:00:01,000 --> 00:00:03,000\n已有精制字幕\n', 'utf-8')
  videos.set(1, { id: 1, code: 'EXISTING-001', title: 't', file_path: vp })

  // 暂停 GPU 防止立刻跑完，便于断言队列状态
  workflowManager.pauseQueue()

  const r1 = workflowManager.enqueue([1])
  assert.equal(r1.enqueuedCount, 0)
  assert.equal(r1.skippedExistingCount, 1)
  assert.equal(tasks.size, 0)

  const r2 = workflowManager.enqueue([1], { forceYiMu: true })
  assert.equal(r2.enqueuedCount, 1)
  assert.equal(r2.skippedExistingCount, 0)
  const t = Array.from(tasks.values())[0]
  assert.equal(t.online_status, 'skipped')
})

test('GPU 暂停期间快通道照常运行：命中直接完成，未命中转为 paused 不唤醒 GPU', async () => {
  const { workflowManager, videos, tasks, yimuStarted } = createTestEnv({
    runXunlei: async (video) => {
      if (video.code === 'HIT-001') {
        return {
          hit: true,
          outputPath: video.file_path.replace('.mp4', '.srt'),
          matchType: 'cid',
          durDiffSec: 0.1,
          cueCount: 120,
          removedAdCount: 0,
          convertedTraditional: false,
          summary: '迅雷秒配 (同源CID · 误差0.10s · 120条)'
        }
      }
      return { hit: false, reason: '未命中' }
    }
  })

  const v1 = join(tmpDir, 'HIT-001.mp4')
  const v2 = join(tmpDir, 'MISS-002.mp4')
  writeFileSync(v1, 'v1')
  writeFileSync(v2, 'v2')
  videos.set(1, { id: 1, code: 'HIT-001', title: 'hit', file_path: v1 })
  videos.set(2, { id: 2, code: 'MISS-002', title: 'miss', file_path: v2 })

  workflowManager.pauseQueue()
  workflowManager.enqueue([1, 2])

  await new Promise((r) => setTimeout(r, 60))

  const list = Array.from(tasks.values())
  const tHit = list.find((t) => t.video_code === 'HIT-001')
  const tMiss = list.find((t) => t.video_code === 'MISS-002')

  assert.equal(tHit.overall_status, 'done')
  assert.equal(tHit.online_status, 'hit')
  assert.equal(tHit.subtitle_source, 'xunlei')

  assert.equal(tMiss.online_status, 'missed')
  assert.equal(tMiss.overall_status, 'paused')
  assert.equal(yimuStarted.length, 0, 'GPU 暂停期间不应启动 YiMu')
})

test('快通道检索进行中 cancelTask 立即触发 AbortSignal 且标为 cancelled', async () => {
  let capturedSignal = null
  const { workflowManager, videos, tasks } = createTestEnv({
    runXunlei: async (_video, opts) => {
      capturedSignal = opts?.signal
      await new Promise((resolve) => {
        opts?.signal?.addEventListener('abort', resolve, { once: true })
        setTimeout(resolve, 2000)
      })
      return { hit: false, reason: '已取消' }
    }
  })

  const v3 = join(tmpDir, 'CANCEL-003.mp4')
  writeFileSync(v3, 'v3')
  videos.set(3, { id: 3, code: 'CANCEL-003', title: 'cancel', file_path: v3 })

  workflowManager.pauseQueue()
  workflowManager.enqueue([3])
  await new Promise((r) => setTimeout(r, 20))

  const task = Array.from(tasks.values())[0]
  workflowManager.cancelTask(task.id)
  assert.equal(capturedSignal?.aborted, true)
  assert.equal(task.overall_status, 'cancelled')
})

test('回归修复：shutdown() 退出后旧快通道 finally 绝不重拉已复位任务', async () => {
  let callCount = 0
  const { workflowManager, videos, tasks } = createTestEnv({
    runXunlei: async (_video, opts) => {
      callCount++
      await new Promise((resolve) => {
        opts?.signal?.addEventListener('abort', resolve, { once: true })
        setTimeout(resolve, 1000)
      })
      return { hit: false, reason: '已取消' }
    }
  })

  const v4 = join(tmpDir, 'SHUT-004.mp4')
  writeFileSync(v4, 'v4')
  videos.set(4, { id: 4, code: 'SHUT-004', title: 'shut', file_path: v4 })

  workflowManager.pauseQueue()
  workflowManager.enqueue([4])
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(callCount, 1)

  workflowManager.shutdown()
  await new Promise((r) => setTimeout(r, 40))

  assert.equal(callCount, 1, 'shutdown 后绝不能重新触发第二轮迅雷请求')
  const task = Array.from(tasks.values())[0]
  assert.equal(task.online_status, 'pending')
})
