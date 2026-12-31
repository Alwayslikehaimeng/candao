import { spawn, execFile, type ChildProcess } from 'child_process'
import { existsSync, mkdtempSync, renameSync, rmSync, statSync, writeFileSync, unlinkSync } from 'fs'
import { dirname, basename, extname, join } from 'path'
import { tmpdir } from 'os'
import { getWorkflowGeneralConfig } from './workflow-config'
import { findFfmpegExecutable } from './video-probe'
import {
  ensureVaultStreamStarted,
  getVaultRecord,
  issueVaultStreamForVideo
} from '../vault/vault-manager'
import type { Video, WorkflowStage } from '../../shared/types'

const EVENT_PREFIX = '__YIMU_EVENT__'

export interface YiMuRunCallbacks {
  onProgress: (stage: WorkflowStage, progress: number, message: string) => void
  onLog: (line: string) => void
}

export interface RunningHandle {
  abort: () => void
  promise: Promise<{ outputPath: string }>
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

function buildVideoContext(video: Video): string {
  const parts: string[] = []
  if (video.code) parts.push(`番号：${video.code}`)
  if (video.title) parts.push(`标题：${video.title}`)
  if (video.actors && video.actors.length > 0) {
    parts.push(`演员：${video.actors.map((a) => a.name).join('、')}`)
  }
  if (video.tags && video.tags.length > 0) {
    parts.push(`标签：${video.tags.map((t) => t.name).join('、')}`)
  }
  if (video.description) {
    parts.push(`剧情简介：${video.description}`)
  }
  return parts.join('\n')
}

export function getExpectedSrtPath(videoFilePath: string): string {
  const dir = dirname(videoFilePath)
  const stem = basename(videoFilePath, extname(videoFilePath))
  return join(dir, `${stem}.srt`)
}

export function startYiMuRunner(video: Video, callbacks: YiMuRunCallbacks): RunningHandle {
  const general = getWorkflowGeneralConfig()
  const yimuDir = general.yimu_dir
  const pythonExe = general.yimu_python_path
  const cliScript = join(yimuDir, 'yimu_cli.py')
  const vaultRec = getVaultRecord(video.id)
  const vaultTempDir = vaultRec ? mkdtempSync(join(tmpdir(), 'candao-yimu-')) : null
  const origStem = vaultRec
    ? basename(vaultRec.original_filename, extname(vaultRec.original_filename))
    : basename(video.file_path, extname(video.file_path))
  const outputPath = vaultRec && vaultTempDir
    ? join(vaultTempDir, `${origStem}.srt`)
    : getExpectedSrtPath(video.file_path)
  // P-INV-2: 无论目标 .srt 是否已存在，一律先写入 .yimu.tmp.srt，仅在 code===0 && !aborted && size>0 时原子替换
  const actualWritePath = join(dirname(outputPath), `${basename(outputPath, '.srt')}.yimu.tmp.srt`)
  const vaultAudioPath = vaultRec && vaultTempDir ? join(vaultTempDir, `${origStem}.wav`) : null

  let child: ChildProcess | null = null
  let aborted = false

  const ctxFile = join(tmpdir(), `candao_yimu_ctx_${video.id}_${Date.now()}.txt`)

  const promise = new Promise<{ outputPath: string }>((resolve, reject) => {
    if (!existsSync(video.file_path)) {
      cleanupVaultTempDir()
      reject(new Error(`视频文件不存在: ${video.file_path}`))
      return
    }
    if (!existsSync(pythonExe)) {
      cleanupVaultTempDir()
      reject(new Error(`未找到 YiMu Python 解释器: ${pythonExe}`))
      return
    }
    if (!existsSync(cliScript)) {
      cleanupVaultTempDir()
      reject(new Error(`未找到 YiMu CLI 脚本: ${cliScript}`))
      return
    }

    cleanupTemp()

    const launchYiMu = (inputTarget: string) => {
      if (aborted) {
        cleanupAudio()
        cleanupTemp()
        cleanupVaultTempDir()
        cleanupCtx()
        reject(new Error('ABORTED'))
        return
      }

      const contextText = buildVideoContext(video)
      try {
        writeFileSync(ctxFile, contextText, 'utf-8')
      } catch {}

      const args = [
        '-u',
        cliScript,
        '--input',
        inputTarget,
        '--output',
        actualWritePath,
        '--video-context-file',
        ctxFile
      ]

      callbacks.onLog(
        `[YiMu] 启动字幕生成: ${vaultRec ? vaultRec.original_filename : basename(video.file_path)}`
      )

      child = spawn(pythonExe, args, {
        cwd: yimuDir,
        windowsHide: true,
        env: {
          ...process.env,
          PYTHONUTF8: '1',
          PYTHONIOENCODING: 'utf-8',
          PYTHONUNBUFFERED: '1'
        }
      })

      let stdoutBuf = ''
      let lastError = ''

      const handleLine = (line: string) => {
        const trimmed = line.trim()
        if (!trimmed) return
        if (trimmed.startsWith(EVENT_PREFIX)) {
          try {
            const payload = JSON.parse(trimmed.slice(EVENT_PREFIX.length))
            if (payload.event === 'progress') {
              callbacks.onProgress(
                (payload.stage || 'transcribing') as WorkflowStage,
                Number(payload.progress || 0),
                String(payload.message || '')
              )
            } else if (payload.event === 'log') {
              callbacks.onLog(`[YiMu] ${payload.message || ''}`)
            } else if (payload.event === 'error') {
              lastError = String(payload.error || '未知错误')
              callbacks.onLog(`[YiMu 错误] ${lastError}`)
            } else if (payload.event === 'done') {
              callbacks.onLog(`[YiMu] 字幕已保存: ${payload.output || outputPath}`)
            }
          } catch {
            callbacks.onLog(`[YiMu] ${trimmed}`)
          }
        } else {
          callbacks.onLog(`[YiMu] ${trimmed}`)
        }
      }

      child.stdout?.on('data', (chunk: Buffer) => {
        stdoutBuf += chunk.toString('utf-8')
        const lines = stdoutBuf.split(/\r?\n/)
        stdoutBuf = lines.pop() || ''
        for (const ln of lines) handleLine(ln)
      })

      child.stderr?.on('data', (chunk: Buffer) => {
        const text = chunk.toString('utf-8')
        for (const ln of text.split(/\r?\n/)) {
          const trimmed = ln.trim()
          if (trimmed) callbacks.onLog(`[YiMu] ${trimmed}`)
        }
      })

      child.on('error', (err) => {
        cleanupAudio()
        cleanupTemp()
        cleanupVaultTempDir()
        cleanupCtx()
        reject(new Error(`启动 YiMu 进程失败: ${err.message}`))
      })

      child.on('close', (code) => {
        if (stdoutBuf.trim()) handleLine(stdoutBuf)
        cleanupAudio()
        cleanupCtx()
        if (aborted) {
          cleanupTemp()
          cleanupVaultTempDir()
          reject(new Error('ABORTED'))
          return
        }
        if (code === 0 && existsSync(actualWritePath) && statSync(actualWritePath).size > 0) {
          try {
            renameSync(actualWritePath, outputPath)
          } catch (renameErr: any) {
            cleanupTemp()
            cleanupVaultTempDir()
            reject(new Error(`替换字幕文件失败: ${renameErr?.message || renameErr}`))
            return
          }
          resolve({ outputPath })
        } else {
          cleanupTemp()
          cleanupVaultTempDir()
          reject(new Error(lastError || `YiMu 进程异常退出 (code=${code})`))
        }
      })
    }

    if (!vaultRec || !vaultAudioPath) {
      launchYiMu(video.file_path)
      return
    }

    // 加密保险箱视频：先确保本地解密流服务已启动，再用 ffmpeg 流式抽取 16kHz 单声道 WAV（零明文视频落盘）
    void (async () => {
      try {
        await ensureVaultStreamStarted()
        if (aborted) {
          cleanupVaultTempDir()
          reject(new Error('ABORTED'))
          return
        }
        const vaultSession = issueVaultStreamForVideo(video.id)
        if (!vaultSession) {
          cleanupVaultTempDir()
          reject(new Error('无法签发保险箱本地解密流，请检查加密文件是否存在'))
          return
        }

        const ffmpegExe = findFfmpegExecutable(yimuDir ? [yimuDir] : [])
        callbacks.onProgress('transcribing', 1, '正在从加密保险箱流式提取音轨...')
        callbacks.onLog(`[YiMu] 检测到加密视频，正在通过本地流提取 16kHz 音轨（零明文视频落盘）...`)

        let ffErr = ''
        const ffChild = spawn(
          ffmpegExe,
          [
            '-y',
            '-hide_banner',
            '-loglevel',
            'error',
            '-i',
            vaultSession.videoUrl,
            '-vn',
            '-ac',
            '1',
            '-ar',
            '16000',
            '-c:a',
            'pcm_s16le',
            vaultAudioPath
          ],
          { windowsHide: true }
        )
        child = ffChild

        ffChild.stderr?.on('data', (chunk: Buffer) => {
          ffErr += chunk.toString('utf-8')
        })

        ffChild.on('error', (err) => {
          cleanupAudio()
          cleanupVaultTempDir()
          reject(new Error(`调用 ffmpeg 提取加密视频音轨失败: ${err.message}`))
        })

        ffChild.on('close', (code) => {
          if (aborted) {
            cleanupAudio()
            cleanupVaultTempDir()
            reject(new Error('ABORTED'))
            return
          }
          if (code === 0 && existsSync(vaultAudioPath) && statSync(vaultAudioPath).size > 0) {
            launchYiMu(vaultAudioPath)
          } else {
            cleanupAudio()
            cleanupVaultTempDir()
            reject(
              new Error(
                `提取加密视频音轨失败 (code=${code})${ffErr.trim() ? `: ${ffErr.trim().slice(0, 200)}` : ''}`
              )
            )
          }
        })
      } catch (err: any) {
        cleanupAudio()
        cleanupVaultTempDir()
        reject(new Error(`准备加密视频音轨失败: ${err?.message || err}`))
      }
    })()
  })

  function cleanupAudio() {
    if (!vaultAudioPath) return
    try {
      if (existsSync(vaultAudioPath)) unlinkSync(vaultAudioPath)
    } catch {}
  }

  function cleanupTemp() {
    try {
      if (existsSync(actualWritePath)) unlinkSync(actualWritePath)
    } catch {}
  }

  function cleanupVaultTempDir() {
    if (!vaultTempDir) return
    try {
      rmSync(vaultTempDir, { recursive: true, force: true })
    } catch {}
  }

  function cleanupCtx() {
    try {
      if (existsSync(ctxFile)) unlinkSync(ctxFile)
    } catch {}
  }

  return {
    abort: () => {
      aborted = true
      if (child?.pid) killProcessTree(child.pid)
      cleanupAudio()
      cleanupTemp()
      cleanupCtx()
    },
    promise
  }
}
