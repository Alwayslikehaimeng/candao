import { spawn, execFile, type ChildProcess } from 'child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { findFfmpegExecutable, findFfprobeExecutable } from './video-probe'

const ALASS_TIMEOUT_MS = 120_000
const FFMPEG_EXTRACT_TIMEOUT_MS = 120_000

const SRT_TIME_RE =
  /(\d{1,2}):(\d{2}):(\d{2})[.,](\d{1,3})\s*-->\s*(\d{1,2}):(\d{2}):(\d{2})[.,](\d{1,3})/

export interface SubtitleSyncResult {
  ok: true
  syncedSrt: string
  shiftSec: number
}

export interface SubtitleSyncFailure {
  ok: false
  reason: string
}

export type SyncSubtitleOutcome = SubtitleSyncResult | SubtitleSyncFailure

export type SyncSubtitleFn = (options: SyncSubtitleOptions) => Promise<SyncSubtitleOutcome>

export interface SyncSubtitleOptions {
  referenceTarget: string
  srtContent: string
  videoDurationSec: number | null
  maxShiftSec?: number
  signal?: AbortSignal
  extraToolDirs?: string[]
  onLog?: (line: string) => void
}

function killProcessTree(pid: number): void {
  if (!pid) return
  if (process.platform === 'win32') {
    execFile('taskkill', ['/F', '/T', '/PID', String(pid)], { windowsHide: true }, () => {})
  } else {
    try {
      process.kill(-pid, 'SIGKILL')
    } catch {
      try {
        process.kill(pid, 'SIGKILL')
      } catch {}
    }
  }
}

/**
 * 查找内置或外部的 alass-cli 可执行文件。
 * 优先级：打包后的 resources/bin → 开发态 build/bin → 编译产物相对路径 → 额外搜索目录。
 */
export function findAlassExecutable(extraSearchDirs: string[] = []): string | null {
  const exeNames = process.platform === 'win32' ? ['alass-cli.exe', 'alass.exe'] : ['alass-cli', 'alass']
  const baseDirs: string[] = []

  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
  if (resourcesPath) {
    baseDirs.push(join(resourcesPath, 'bin'))
    baseDirs.push(resourcesPath)
  }
  baseDirs.push(join(process.cwd(), 'build', 'bin'))
  baseDirs.push(resolve(__dirname, '../../build/bin'))
  for (const dir of extraSearchDirs) {
    if (!dir) continue
    baseDirs.push(dir)
    baseDirs.push(join(dir, 'bin'))
  }

  for (const dir of baseDirs) {
    for (const exe of exeNames) {
      const full = join(dir, exe)
      if (existsSync(full)) return full
    }
  }
  return null
}

function parseSrtTimeline(srtText: string): Array<{ startSec: number; endSec: number }> {
  const cues: Array<{ startSec: number; endSec: number }> = []
  const lines = srtText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n')
  for (const line of lines) {
    if (!line.includes('-->')) continue
    const m = line.match(SRT_TIME_RE)
    if (!m) continue
    const toSec = (h: string, min: string, s: string, frac: string) =>
      parseInt(h, 10) * 3600 +
      parseInt(min, 10) * 60 +
      parseInt(s, 10) +
      parseInt(frac.padEnd(3, '0').slice(0, 3), 10) / 1000
    const startSec = toSec(m[1], m[2], m[3], m[4])
    const endSec = toSec(m[5], m[6], m[7], m[8])
    if (endSec > startSec) cues.push({ startSec, endSec })
  }
  return cues
}

function computeMedian(values: number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid]
}

function runChildWithAbort(
  command: string,
  args: string[],
  options: {
    timeoutMs: number
    signal?: AbortSignal
    env?: NodeJS.ProcessEnv
  }
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolvePromise, reject) => {
    if (options.signal?.aborted) {
      reject(new Error('ABORTED'))
      return
    }

    let child: ChildProcess | null = null
    let settled = false
    let stdout = ''
    let stderr = ''

    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', onAbort)
      fn()
    }

    const onAbort = () => {
      if (child?.pid) killProcessTree(child.pid)
      finish(() => reject(new Error('ABORTED')))
    }

    const timer = setTimeout(() => {
      if (child?.pid) killProcessTree(child.pid)
      finish(() => reject(new Error(`执行超时 (${Math.round(options.timeoutMs / 1000)}s)`)))
    }, options.timeoutMs)

    options.signal?.addEventListener('abort', onAbort, { once: true })

    child = spawn(command, args, {
      windowsHide: true,
      env: options.env || process.env
    })

    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf-8')
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf-8')
    })
    child.on('error', (err) => {
      finish(() => reject(err))
    })
    child.on('close', (code) => {
      finish(() => resolvePromise({ code, stdout, stderr }))
    })
  })
}

/**
 * 使用 alass-cli（稳健版：--no-split --disable-fps-guessing）基于视频人声 VAD 自动矫正字幕时间轴。
 * 加密视频（http:// 本地流）会自动用 ffmpeg 抽取 16kHz 单声道临时音轨供 alass 分析，零明文视频落盘。
 */
export async function syncSubtitleWithAlass(options: SyncSubtitleOptions): Promise<SyncSubtitleOutcome> {
  const {
    referenceTarget,
    srtContent,
    videoDurationSec,
    maxShiftSec = 180,
    signal,
    extraToolDirs = [],
    onLog
  } = options

  if (signal?.aborted) {
    return { ok: false, reason: '已取消' }
  }

  const alassExe = findAlassExecutable(extraToolDirs)
  if (!alassExe) {
    return { ok: false, reason: '未找到内置 alass-cli 声学对齐引擎' }
  }

  const ffmpegExe = findFfmpegExecutable(extraToolDirs)
  const ffprobeExe = findFfprobeExecutable(extraToolDirs)

  const workDir = mkdtempSync(join(tmpdir(), 'candao-alass-'))
  const inSrtPath = join(workDir, 'in.srt')
  const outSrtPath = join(workDir, 'out.srt')

  try {
    writeFileSync(inSrtPath, srtContent, 'utf-8')

    let refFile = referenceTarget
    const isHttpStream = /^https?:\/\//i.test(referenceTarget)
    if (isHttpStream) {
      const refWavPath = join(workDir, 'ref.wav')
      onLog?.('[迅雷对轴] 检测到加密视频，正在通过本地流极速抽取音轨供声学对齐...')
      const ffRes = await runChildWithAbort(
        ffmpegExe,
        [
          '-y',
          '-hide_banner',
          '-loglevel',
          'error',
          '-i',
          referenceTarget,
          '-vn',
          '-ac',
          '1',
          '-ar',
          '16000',
          '-c:a',
          'pcm_s16le',
          refWavPath
        ],
        { timeoutMs: FFMPEG_EXTRACT_TIMEOUT_MS, signal }
      )
      if (ffRes.code !== 0 || !existsSync(refWavPath) || statSync(refWavPath).size === 0) {
        return {
          ok: false,
          reason: `抽取对齐音轨失败 (code=${ffRes.code})${ffRes.stderr.trim() ? `: ${ffRes.stderr.trim().slice(0, 120)}` : ''}`
        }
      }
      refFile = refWavPath
    }

    if (signal?.aborted) {
      return { ok: false, reason: '已取消' }
    }

    const env: NodeJS.ProcessEnv = { ...process.env }
    if (ffmpegExe !== 'ffmpeg') env.ALASS_FFMPEG_PATH = ffmpegExe
    if (ffprobeExe !== 'ffprobe') env.ALASS_FFPROBE_PATH = ffprobeExe

    onLog?.('[迅雷对轴] 启动 alass 声学 VAD 整体平移矫正（--no-split 稳健模式）...')
    const alassRes = await runChildWithAbort(
      alassExe,
      ['--no-split', '--disable-fps-guessing', '--encoding-inc', 'utf-8', refFile, inSrtPath, outSrtPath],
      { timeoutMs: ALASS_TIMEOUT_MS, signal, env }
    )

    if (alassRes.code !== 0 || !existsSync(outSrtPath) || statSync(outSrtPath).size === 0) {
      const detail = (alassRes.stderr || alassRes.stdout || '').trim().slice(0, 160)
      return {
        ok: false,
        reason: `alass 对轴失败 (code=${alassRes.code})${detail ? `: ${detail}` : ''}`
      }
    }

    const syncedSrt = readFileSync(outSrtPath, 'utf-8').replace(/^\uFEFF/, '')
    const beforeCues = parseSrtTimeline(srtContent)
    const afterCues = parseSrtTimeline(syncedSrt)

    if (afterCues.length === 0 || afterCues.length < Math.floor(beforeCues.length * 0.9)) {
      return { ok: false, reason: `alass 输出字幕条目异常 (${afterCues.length}/${beforeCues.length})` }
    }

    const pairLen = Math.min(beforeCues.length, afterCues.length)
    const diffs: number[] = []
    for (let i = 0; i < pairLen; i++) {
      diffs.push(afterCues[i].startSec - beforeCues[i].startSec)
    }
    const shiftSec = Math.round(computeMedian(diffs) * 100) / 100

    if (Math.abs(shiftSec) > maxShiftSec) {
      return {
        ok: false,
        reason: `声学计算偏移量过大 (${shiftSec >= 0 ? '+' : ''}${shiftSec.toFixed(1)}s > ±${maxShiftSec}s)，放弃采用`
      }
    }

    if (videoDurationSec && videoDurationSec > 0) {
      let maxEndSec = 0
      for (const c of afterCues) {
        if (c.endSec > maxEndSec) maxEndSec = c.endSec
      }
      if (maxEndSec > videoDurationSec + 5.0) {
        return {
          ok: false,
          reason: `对轴后末句仍越界 (${maxEndSec.toFixed(1)}s > ${videoDurationSec.toFixed(1)}s + 5s)`
        }
      }
      if (videoDurationSec >= 300 && maxEndSec < videoDurationSec * 0.5) {
        return {
          ok: false,
          reason: `对轴后覆盖率过低 (${Math.round((maxEndSec / videoDurationSec) * 100)}% < 50%)`
        }
      }
    }

    return {
      ok: true,
      syncedSrt,
      shiftSec
    }
  } catch (err: any) {
    if (err?.message === 'ABORTED' || signal?.aborted) {
      return { ok: false, reason: '已取消' }
    }
    return { ok: false, reason: `alass 对轴异常: ${err?.message || err}` }
  } finally {
    try {
      rmSync(workDir, { recursive: true, force: true })
    } catch {}
  }
}
