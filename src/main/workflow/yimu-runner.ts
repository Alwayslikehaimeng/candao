import { spawn, execFile, type ChildProcess } from 'child_process'
import { existsSync, renameSync, statSync, writeFileSync, unlinkSync } from 'fs'
import { dirname, basename, extname, join } from 'path'
import { tmpdir } from 'os'
import { getWorkflowGeneralConfig } from './workflow-config'
import { getVaultRecord, issueVaultStreamForVideo } from '../vault/vault-manager'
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
  const vaultSession = vaultRec ? issueVaultStreamForVideo(video.id) : null
  const inputTarget = vaultSession ? vaultSession.videoUrl : video.file_path
  const outputPath = vaultRec
    ? join(tmpdir(), `${basename(vaultRec.original_filename, extname(vaultRec.original_filename))}.srt`)
    : getExpectedSrtPath(video.file_path)
  const useTempOutput = existsSync(outputPath)
  const actualWritePath = useTempOutput
    ? join(dirname(outputPath), `${basename(outputPath, '.srt')}.yimu.tmp.srt`)
    : outputPath

  let child: ChildProcess | null = null
  let aborted = false

  const ctxFile = join(tmpdir(), `candao_yimu_ctx_${video.id}_${Date.now()}.txt`)

  const promise = new Promise<{ outputPath: string }>((resolve, reject) => {
    if (!existsSync(video.file_path)) {
      reject(new Error(`视频文件不存在: ${video.file_path}`))
      return
    }
    if (!existsSync(pythonExe)) {
      reject(new Error(`未找到 YiMu Python 解释器: ${pythonExe}`))
      return
    }
    if (!existsSync(cliScript)) {
      reject(new Error(`未找到 YiMu CLI 脚本: ${cliScript}`))
      return
    }

    if (useTempOutput) {
      cleanupTemp()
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
      cleanupTemp()
      cleanupCtx()
      reject(new Error(`启动 YiMu 进程失败: ${err.message}`))
    })

    child.on('close', (code) => {
      if (stdoutBuf.trim()) handleLine(stdoutBuf)
      cleanupCtx()
      if (aborted) {
        cleanupTemp()
        reject(new Error('ABORTED'))
        return
      }
      if (code === 0 && existsSync(actualWritePath) && statSync(actualWritePath).size > 0) {
        if (useTempOutput) {
          try {
            renameSync(actualWritePath, outputPath)
          } catch (renameErr: any) {
            cleanupTemp()
            reject(new Error(`替换旧字幕文件失败: ${renameErr?.message || renameErr}`))
            return
          }
        }
        resolve({ outputPath })
      } else {
        cleanupTemp()
        reject(new Error(lastError || `YiMu 进程异常退出 (code=${code})`))
      }
    })
  })

  function cleanupTemp() {
    if (!useTempOutput) return
    try {
      if (existsSync(actualWritePath)) unlinkSync(actualWritePath)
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
      cleanupTemp()
      cleanupCtx()
    },
    promise
  }
}
