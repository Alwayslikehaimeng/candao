import { app, BrowserWindow } from 'electron'
import { execFile } from 'child_process'
import { existsSync, mkdirSync, readdirSync, statSync, unlinkSync } from 'fs'
import { join } from 'path'
import { getVideo, listVideos } from '../database/video'
import { probeVideo } from '../ffprobe/probe'
import { issueVaultStreamForVideo } from '../vault/vault-manager'
import type { PreviewSpriteInfo, PreviewBatchProgress } from '../../shared/types'

export const SPRITE_FRAMES = 12
const FRAME_WIDTH = 320
const FRAME_HEIGHT = 180
const MAX_CONCURRENT = 2

let activeCount = 0
const waitQueue: (() => void)[] = []
const inFlight = new Map<number, Promise<PreviewSpriteInfo>>()

let batchRunning = false
let batchStopRequested = false
let batchProgress: PreviewBatchProgress = {
  running: false,
  total: 0,
  done: 0,
  failed: 0,
  currentCode: ''
}

export function getPreviewsDir(): string {
  const dir = join(app.getPath('userData'), 'previews')
  mkdirSync(dir, { recursive: true })
  return dir
}

export function getSpritePath(videoId: number): string {
  return join(getPreviewsDir(), `${videoId}.jpg`)
}

function acquireSlot(): Promise<void> {
  if (activeCount < MAX_CONCURRENT) {
    activeCount++
    return Promise.resolve()
  }
  return new Promise((resolve) => {
    waitQueue.push(() => {
      activeCount++
      resolve()
    })
  })
}

function releaseSlot(): void {
  activeCount = Math.max(0, activeCount - 1)
  const next = waitQueue.shift()
  if (next) next()
}

function runFfmpegSprite(filePath: string, duration: number, outPath: string): Promise<boolean> {
  return new Promise((resolve) => {
    const safeDur = Math.max(duration, 10)
    const args: string[] = ['-hide_banner', '-loglevel', 'error']

    // 避开头尾 5%，等距取 SPRITE_FRAMES 个关键帧（-ss 放在 -i 前极速 seek）
    const startRatio = 0.05
    const endRatio = 0.95
    for (let i = 0; i < SPRITE_FRAMES; i++) {
      const ratio = SPRITE_FRAMES > 1
        ? startRatio + (i / (SPRITE_FRAMES - 1)) * (endRatio - startRatio)
        : 0.5
      const ts = Math.max(0.5, Math.min(safeDur - 0.5, safeDur * ratio))
      args.push('-ss', ts.toFixed(2), '-i', filePath)
    }

    const scaleParts: string[] = []
    const stackInputs: string[] = []
    for (let i = 0; i < SPRITE_FRAMES; i++) {
      scaleParts.push(
        `[${i}:v]scale=${FRAME_WIDTH}:${FRAME_HEIGHT}:force_original_aspect_ratio=increase,crop=${FRAME_WIDTH}:${FRAME_HEIGHT}[v${i}]`
      )
      stackInputs.push(`[v${i}]`)
    }
    const filterComplex = `${scaleParts.join(';')};${stackInputs.join('')}hstack=inputs=${SPRITE_FRAMES}[out]`

    args.push(
      '-filter_complex', filterComplex,
      '-map', '[out]',
      '-frames:v', '1',
      '-q:v', '4',
      '-y', outPath
    )

    execFile('ffmpeg', args, { windowsHide: true, timeout: 45000 }, (err) => {
      if (err) {
        console.error('[预览图] ffmpeg 抽帧失败:', filePath, err.message)
        resolve(false)
        return
      }
      resolve(existsSync(outPath))
    })
  })
}

export function getPreviewSpriteInfo(videoId: number): PreviewSpriteInfo {
  const video = getVideo(videoId)
  const spritePath = getSpritePath(videoId)
  const duration = video?.duration || 0
  if (existsSync(spritePath)) {
    return { exists: true, path: spritePath, frames: SPRITE_FRAMES, duration }
  }
  return { exists: false, path: null, frames: SPRITE_FRAMES, duration }
}

export async function ensurePreviewSprite(videoId: number): Promise<PreviewSpriteInfo> {
  const existing = getPreviewSpriteInfo(videoId)
  if (existing.exists) return existing

  const running = inFlight.get(videoId)
  if (running) return running

  const task = (async (): Promise<PreviewSpriteInfo> => {
    const video = getVideo(videoId)
    if (!video || !video.file_path || !existsSync(video.file_path)) {
      return { exists: false, path: null, frames: SPRITE_FRAMES, duration: video?.duration || 0 }
    }

    await acquireSlot()
    try {
      const spritePath = getSpritePath(videoId)
      if (existsSync(spritePath)) {
        return { exists: true, path: spritePath, frames: SPRITE_FRAMES, duration: video.duration || 0 }
      }

      const vaultStream = video.is_encrypted ? issueVaultStreamForVideo(video.id) : null
      const mediaInput = vaultStream ? vaultStream.videoUrl : video.file_path

      let duration = video.duration || 0
      if (!duration || duration <= 0) {
        try {
          const probed = await probeVideo(mediaInput)
          duration = probed.duration || 0
        } catch {
          duration = 0
        }
      }
      if (!duration || duration < 3) {
        return { exists: false, path: null, frames: SPRITE_FRAMES, duration }
      }

      const ok = await runFfmpegSprite(mediaInput, duration, spritePath)
      return {
        exists: ok,
        path: ok ? spritePath : null,
        frames: SPRITE_FRAMES,
        duration
      }
    } finally {
      releaseSlot()
    }
  })()

  inFlight.set(videoId, task)
  try {
    return await task
  } finally {
    inFlight.delete(videoId)
  }
}

export function deletePreviewSprite(videoId: number): void {
  const spritePath = getSpritePath(videoId)
  if (existsSync(spritePath)) {
    try {
      unlinkSync(spritePath)
    } catch {}
  }
}

export async function regeneratePreviewSprite(videoId: number): Promise<PreviewSpriteInfo> {
  deletePreviewSprite(videoId)
  return ensurePreviewSprite(videoId)
}

function broadcastBatchProgress(): void {
  const snapshot = { ...batchProgress }
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send('preview:batchProgress', snapshot)
    }
  }
}

export function getPreviewBatchProgress(): PreviewBatchProgress {
  return { ...batchProgress }
}

export function stopBatchPreviewGeneration(): PreviewBatchProgress {
  batchStopRequested = true
  return { ...batchProgress }
}

export async function startBatchPreviewGeneration(): Promise<PreviewBatchProgress> {
  if (batchRunning) return { ...batchProgress }

  const all = listVideos({})
  const pending = all.filter((v) => v.file_path && existsSync(v.file_path) && !existsSync(getSpritePath(v.id)))

  batchRunning = true
  batchStopRequested = false
  batchProgress = {
    running: true,
    total: pending.length,
    done: 0,
    failed: 0,
    currentCode: ''
  }
  broadcastBatchProgress()

  // 后台异步串行跑，不阻塞 IPC 返回
  ;(async () => {
    try {
      for (const v of pending) {
        if (batchStopRequested) break
        batchProgress.currentCode = v.code || v.title || String(v.id)
        broadcastBatchProgress()
        const res = await ensurePreviewSprite(v.id)
        if (res.exists) batchProgress.done++
        else batchProgress.failed++
        broadcastBatchProgress()
      }
    } finally {
      batchRunning = false
      batchProgress.running = false
      batchProgress.currentCode = ''
      broadcastBatchProgress()
    }
  })()

  return { ...batchProgress }
}

export function getPreviewCacheStats(): { count: number; totalBytes: number } {
  const dir = getPreviewsDir()
  let count = 0
  let totalBytes = 0
  try {
    for (const file of readdirSync(dir)) {
      if (!file.endsWith('.jpg')) continue
      try {
        const st = statSync(join(dir, file))
        count++
        totalBytes += st.size
      } catch {}
    }
  } catch {}
  return { count, totalBytes }
}

export function clearPreviewCache(): { deleted: number; freedBytes: number } {
  const dir = getPreviewsDir()
  let deleted = 0
  let freedBytes = 0
  try {
    for (const file of readdirSync(dir)) {
      if (!file.endsWith('.jpg')) continue
      const full = join(dir, file)
      try {
        const st = statSync(full)
        unlinkSync(full)
        deleted++
        freedBytes += st.size
      } catch {}
    }
  } catch {}
  return { deleted, freedBytes }
}
