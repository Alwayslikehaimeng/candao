import { spawn, execFile, type ChildProcess } from 'child_process'
import { existsSync } from 'fs'
import { join } from 'path'
import { httpGetBuffer, httpPostJson } from './http'

// 默认空闲 60 秒后自动卸载显存并关闭由本程序拉起的 Ollama
const DEFAULT_IDLE_MS = 60_000

let managedProc: ChildProcess | null = null
let startingPromise: Promise<void> | null = null
let activeUsers = 0
let idleTimer: ReturnType<typeof setTimeout> | null = null
let lastOrigin = 'http://127.0.0.1:11434'
let lastUsedModel = ''

/** 判断 API 地址是否为本地 Ollama（localhost / 127.0.0.1 端口 11434） */
export function isLocalOllamaEndpoint(apiBase: string): boolean {
  try {
    const u = new URL(apiBase)
    const host = u.hostname.toLowerCase()
    const isLocalHost = host === 'localhost' || host === '127.0.0.1' || host === '::1'
    if (!isLocalHost) return false
    const port = u.port || (u.protocol === 'https:' ? '443' : '80')
    return port === '11434'
  } catch {
    return false
  }
}

function getOllamaOrigin(apiBase: string): string {
  try {
    const u = new URL(apiBase)
    return `${u.protocol}//${u.host}`
  } catch {
    return 'http://127.0.0.1:11434'
  }
}

/** 探测本地 Ollama 是否已在线 */
async function pingOllama(origin: string, timeoutMs = 1500): Promise<boolean> {
  try {
    const res = await httpGetBuffer(`${origin}/api/tags`, { timeoutMs, proxy: false })
    return res.status >= 200 && res.status < 300
  } catch {
    return false
  }
}

/** 解析本机 ollama.exe 路径 */
function resolveOllamaExecutable(): string {
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || ''
    const candidates = [
      localAppData ? join(localAppData, 'Programs', 'Ollama', 'ollama.exe') : '',
      'C:\\Program Files\\Ollama\\ollama.exe'
    ].filter(Boolean)
    for (const p of candidates) {
      if (existsSync(p)) return p
    }
    return 'ollama.exe'
  }
  return 'ollama'
}

/** 卸载 Ollama 显存中驻留的模型 */
async function unloadModel(origin: string, model: string): Promise<void> {
  if (!model) return
  try {
    await httpPostJson(
      `${origin}/api/generate`,
      { model, keep_alive: 0, prompt: '' },
      { timeoutMs: 5000, proxy: false }
    )
    console.log('[Ollama] 已发送模型显存卸载指令:', model)
  } catch {
    // 忽略（可能服务已停止或模型未加载）
  }
}

/** 强制静默终止由本程序拉起的 Ollama 进程树 */
function killManagedProcess(): void {
  const proc = managedProc
  managedProc = null
  if (!proc || proc.killed || !proc.pid) return

  const pid = proc.pid
  console.log('[Ollama] 空闲自动关闭后台进程, PID=', pid)
  if (process.platform === 'win32') {
    execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {})
  } else {
    try {
      proc.kill('SIGTERM')
    } catch {}
  }
}

/** 启动空闲关闭倒计时 */
function scheduleIdleShutdown(idleMs = DEFAULT_IDLE_MS): void {
  if (idleTimer) clearTimeout(idleTimer)
  idleTimer = setTimeout(async () => {
    idleTimer = null
    if (activeUsers > 0) return

    // 先释放显存，再关闭由本程序拉起的后台进程
    if (lastUsedModel) {
      await unloadModel(lastOrigin, lastUsedModel)
    }
    if (managedProc && activeUsers === 0) {
      killManagedProcess()
    }
  }, idleMs)
}

/** 按需静默拉起本地 Ollama 并等待就绪 */
async function ensureStarted(origin: string): Promise<void> {
  if (await pingOllama(origin, 1200)) {
    return
  }

  if (startingPromise) {
    return startingPromise
  }

  startingPromise = (async () => {
    // 双重检查
    if (await pingOllama(origin, 1200)) return

    const exe = resolveOllamaExecutable()
    console.log('[Ollama] 后台静默拉起:', exe, 'serve')

    const child = spawn(exe, ['serve'], {
      windowsHide: true,
      stdio: 'ignore',
      detached: false,
      env: {
        ...process.env,
        OLLAMA_KEEP_ALIVE: '2m'
      }
    })

    managedProc = child
    const state: { error: Error | null } = { error: null }

    child.once('error', (err) => {
      state.error = err
      if (managedProc === child) managedProc = null
    })

    child.once('exit', () => {
      if (managedProc === child) managedProc = null
    })

    // 轮询等待服务就绪（最多 15 秒）
    const deadline = Date.now() + 15_000
    while (Date.now() < deadline) {
      if (state.error) {
        throw new Error(`无法启动本地 Ollama (${exe}): ${state.error.message}`)
      }
      if (await pingOllama(origin, 1000)) {
        console.log('[Ollama] 后台服务已就绪, PID=', child.pid)
        return
      }
      await new Promise((r) => setTimeout(r, 350))
    }

    killManagedProcess()
    throw new Error('后台启动 Ollama 超时（15 秒内未响应），请检查是否已安装 Ollama')
  })().finally(() => {
    startingPromise = null
  })

  return startingPromise
}

/**
 * 标记开始使用本地 Ollama（若服务未启动则自动静默拉起）
 * 返回一个 release 函数，必须在 finally 中调用
 */
export async function acquireOllama(apiBase: string, modelName: string): Promise<() => void> {
  if (!isLocalOllamaEndpoint(apiBase)) {
    return () => {}
  }

  const origin = getOllamaOrigin(apiBase)
  lastOrigin = origin
  if (modelName) lastUsedModel = modelName

  if (idleTimer) {
    clearTimeout(idleTimer)
    idleTimer = null
  }

  activeUsers++
  try {
    await ensureStarted(origin)
  } catch (err) {
    activeUsers = Math.max(0, activeUsers - 1)
    if (activeUsers === 0 && managedProc) {
      scheduleIdleShutdown(5000)
    }
    throw err
  }

  let released = false
  return () => {
    if (released) return
    released = true
    activeUsers = Math.max(0, activeUsers - 1)
    if (activeUsers === 0) {
      scheduleIdleShutdown()
    }
  }
}

/** 应用退出时立即关闭由本程序拉起的 Ollama */
export function shutdownManagedOllama(): void {
  if (idleTimer) {
    clearTimeout(idleTimer)
    idleTimer = null
  }
  if (managedProc) {
    killManagedProcess()
  }
}
