import { globalShortcut, BrowserWindow, shell } from 'electron'
import { spawn, execFileSync } from 'child_process'
import { existsSync } from 'fs'
import net from 'net'
import { getSetting, setSetting } from '../database/schema'
import type { MpvPaceConfig, MpvPaceStatus, MpvCooldownMode } from '../../shared/types'

const SETTING_KEY = 'mpv_pace_config'

export const DEFAULT_MPV_PACE_CONFIG: MpvPaceConfig = {
  enabled: true,
  mpvPath: '',
  cooldownEnabled: true,
  cooldownShortcut: 'Alt+C',
  cooldownSeconds: 20,
  cooldownBlackout: true,
  cooldownMode: 'blackout',
  cooldownUrl: '',
  intervalEnabled: false,
  intervalMode: 'random',
  intervalFixedSeconds: 90,
  intervalMinSeconds: 60,
  intervalMaxSeconds: 120,
  intervalWarnSeconds: 3,
  intervalCooldownSeconds: 20,
  milestoneEnabled: true,
  milestoneMinutes: 5
}

let currentConfig: MpvPaceConfig = { ...DEFAULT_MPV_PACE_CONFIG }
let cachedDetectedMpvPath: string | null = null
let shortcutRegistered = false
let shortcutSuspended = false
let lastShortcutTrigger = 0

// MPV IPC 运行态
let pipeSeq = 0
let ipcSocket: net.Socket | null = null
let ipcBuffer = ''
let connected = false
let isPaused = false
let isMuted = false
let eofReached = false

// 延时控制运行态
let inCooldown = false
let cooldownRemaining = 0
let cooldownElapsed = 0
let savedMuteBeforeCooldown = false
let minimizedByCooldown = false
let cooldownTimer: ReturnType<typeof setInterval> | null = null
let heartbeatTimer: ReturnType<typeof setInterval> | null = null
let badgeClearTimer: ReturnType<typeof setTimeout> | null = null
let activePlaySeconds = 0
let intervalRemaining: number | null = null
let statusChangeCallback: (() => void) | null = null

function clampInt(val: unknown, fallback: number, min: number, max: number): number {
  const n = Number(val)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, Math.round(n)))
}

function normalizeCooldownUrl(raw: string): string {
  const trimmed = (raw || '').trim()
  if (!trimmed) return ''
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
  try {
    const u = new URL(withProto)
    if (u.protocol === 'http:' || u.protocol === 'https:') {
      return u.toString()
    }
  } catch {}
  return ''
}

function normalizeConfig(raw: Partial<MpvPaceConfig> | null | undefined): MpvPaceConfig {
  const src = raw || {}
  const minSec = clampInt(src.intervalMinSeconds, DEFAULT_MPV_PACE_CONFIG.intervalMinSeconds, 15, 3600)
  const maxSec = Math.max(
    minSec,
    clampInt(src.intervalMaxSeconds, DEFAULT_MPV_PACE_CONFIG.intervalMaxSeconds, 15, 3600)
  )
  const fallbackBlackout =
    typeof src.cooldownBlackout === 'boolean' ? src.cooldownBlackout : DEFAULT_MPV_PACE_CONFIG.cooldownBlackout
  const validModes: MpvCooldownMode[] = ['blackout', 'open_url', 'overlay_only']
  const cooldownMode: MpvCooldownMode = validModes.includes(src.cooldownMode as MpvCooldownMode)
    ? (src.cooldownMode as MpvCooldownMode)
    : fallbackBlackout
      ? 'blackout'
      : 'overlay_only'
  return {
    enabled: typeof src.enabled === 'boolean' ? src.enabled : DEFAULT_MPV_PACE_CONFIG.enabled,
    mpvPath: typeof src.mpvPath === 'string' ? src.mpvPath.trim() : DEFAULT_MPV_PACE_CONFIG.mpvPath,
    cooldownEnabled:
      typeof src.cooldownEnabled === 'boolean' ? src.cooldownEnabled : DEFAULT_MPV_PACE_CONFIG.cooldownEnabled,
    cooldownShortcut:
      typeof src.cooldownShortcut === 'string' && src.cooldownShortcut.trim()
        ? src.cooldownShortcut.trim()
        : DEFAULT_MPV_PACE_CONFIG.cooldownShortcut,
    cooldownSeconds: clampInt(src.cooldownSeconds, DEFAULT_MPV_PACE_CONFIG.cooldownSeconds, 5, 300),
    cooldownBlackout: cooldownMode !== 'overlay_only',
    cooldownMode,
    cooldownUrl: typeof src.cooldownUrl === 'string' ? src.cooldownUrl.trim() : DEFAULT_MPV_PACE_CONFIG.cooldownUrl,
    intervalEnabled:
      typeof src.intervalEnabled === 'boolean' ? src.intervalEnabled : DEFAULT_MPV_PACE_CONFIG.intervalEnabled,
    intervalMode: src.intervalMode === 'fixed' || src.intervalMode === 'random' ? src.intervalMode : DEFAULT_MPV_PACE_CONFIG.intervalMode,
    intervalFixedSeconds: clampInt(src.intervalFixedSeconds, DEFAULT_MPV_PACE_CONFIG.intervalFixedSeconds, 15, 3600),
    intervalMinSeconds: minSec,
    intervalMaxSeconds: maxSec,
    intervalWarnSeconds: clampInt(src.intervalWarnSeconds, DEFAULT_MPV_PACE_CONFIG.intervalWarnSeconds, 0, 15),
    intervalCooldownSeconds: clampInt(
      src.intervalCooldownSeconds,
      DEFAULT_MPV_PACE_CONFIG.intervalCooldownSeconds,
      5,
      300
    ),
    milestoneEnabled:
      typeof src.milestoneEnabled === 'boolean' ? src.milestoneEnabled : DEFAULT_MPV_PACE_CONFIG.milestoneEnabled,
    milestoneMinutes: clampInt(src.milestoneMinutes, DEFAULT_MPV_PACE_CONFIG.milestoneMinutes, 1, 120)
  }
}

export function detectMpvPath(forceRefresh = false): string {
  if (!forceRefresh && cachedDetectedMpvPath !== null) {
    return cachedDetectedMpvPath
  }

  let found = ''
  if (process.platform === 'win32') {
    // 1. 从 Windows .mp4 默认关联程序读取
    try {
      const ucOut = execFileSync(
        'reg.exe',
        ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\.mp4\\UserChoice', '/v', 'ProgId'],
        { encoding: 'utf8', windowsHide: true, timeout: 2500 }
      )
      const progMatch = ucOut.match(/ProgId\s+REG_SZ\s+([^\r\n]+)/i)
      const progId = progMatch?.[1]?.trim()
      if (progId) {
        const cmdOut = execFileSync(
          'reg.exe',
          ['query', `HKCR\\${progId}\\shell\\open\\command`, '/ve'],
          { encoding: 'utf8', windowsHide: true, timeout: 2500 }
        )
        const exeMatch = cmdOut.match(/"([^"]+?mpv[^"]*\.exe)"/i) || cmdOut.match(/([A-Za-z]:\\[^\s"]+?mpv[^\s"]*\.exe)/i)
        if (exeMatch?.[1] && existsSync(exeMatch[1])) {
          found = exeMatch[1]
        }
      }
    } catch {
      // 忽略注册表读取失败
    }

    // 2. 尝试 where mpv
    if (!found) {
      try {
        const whereOut = execFileSync('where.exe', ['mpv'], {
          encoding: 'utf8',
          windowsHide: true,
          timeout: 2000
        })
        const firstLine = whereOut.split(/\r?\n/).map((s) => s.trim()).find(Boolean)
        if (firstLine && existsSync(firstLine)) {
          found = firstLine
        }
      } catch {
        // 不在 PATH 中
      }
    }

    // 3. 常见路径兜底
    if (!found) {
      const localApp = process.env.LOCALAPPDATA || ''
      const candidates = [
        'A:\\mpv\\mpv.exe',
        'C:\\mpv\\mpv.exe',
        'D:\\mpv\\mpv.exe',
        'C:\\Program Files\\mpv\\mpv.exe',
        'C:\\Program Files (x86)\\mpv\\mpv.exe',
        localApp ? `${localApp}\\mpv\\mpv.exe` : ''
      ].filter(Boolean)
      for (const p of candidates) {
        if (existsSync(p)) {
          found = p
          break
        }
      }
    }
  }

  cachedDetectedMpvPath = found
  return found
}

function resolveEffectiveMpvPath(): string {
  if (currentConfig.mpvPath && existsSync(currentConfig.mpvPath)) {
    return currentConfig.mpvPath
  }
  return detectMpvPath()
}

function loadConfigFromDb(): MpvPaceConfig {
  const raw = getSetting(SETTING_KEY)
  if (!raw) return { ...DEFAULT_MPV_PACE_CONFIG }
  try {
    return normalizeConfig(JSON.parse(raw))
  } catch {
    return { ...DEFAULT_MPV_PACE_CONFIG }
  }
}

export function getMpvPaceStatus(): MpvPaceStatus {
  return {
    config: { ...currentConfig },
    detectedMpvPath: cachedDetectedMpvPath ?? '',
    shortcutRegistered,
    connected,
    isPaused,
    inCooldown,
    cooldownRemaining,
    activePlaySeconds,
    nextIntervalIn: currentConfig.intervalEnabled && connected ? intervalRemaining : null
  }
}

function broadcastStatus(): void {
  const snapshot = getMpvPaceStatus()
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send('mpvPace:statusChanged', snapshot)
    }
  }
  statusChangeCallback?.()
}

function sendIpc(payload: Record<string, unknown>): boolean {
  if (!ipcSocket || ipcSocket.destroyed || !connected) return false
  try {
    ipcSocket.write(JSON.stringify(payload) + '\n')
    return true
  } catch {
    return false
  }
}

function setOverlay(id: number, assData: string): void {
  sendIpc({
    command: {
      name: 'osd-overlay',
      id,
      format: 'ass-events',
      data: assData,
      res_x: 1280,
      res_y: 720
    }
  })
}

function clearOverlay(id: number): void {
  sendIpc({
    command: {
      name: 'osd-overlay',
      id,
      format: 'none',
      data: ''
    }
  })
}

function showCornerBadge(text: string, durationMs = 3000): void {
  if (badgeClearTimer) {
    clearTimeout(badgeClearTimer)
    badgeClearTimer = null
  }
  const safeText = text.replace(/[{}]/g, '')
  const ass = `{\\an9\\pos(1240,32)\\fnMicrosoft YaHei\\fs24\\bord2\\shad1\\3c&H000000&\\c&HF0E8E2&\\b1}${safeText}`
  setOverlay(2, ass)
  if (durationMs > 0) {
    badgeClearTimer = setTimeout(() => {
      badgeClearTimer = null
      clearOverlay(2)
    }, durationMs)
  }
}

function getBreathCue(elapsedSec: number): { breath: string; posture: string } {
  // 4s 深吸气 -> 6s 缓慢呼气（延长呼气激活副交感神经）
  const cycle = elapsedSec % 10
  if (cycle < 4) {
    return {
      breath: `深吸气（${4 - cycle}s）`,
      posture: '放松大腿、腹部与臀部'
    }
  }
  return {
    breath: `缓慢呼气（${10 - cycle}s）`,
    posture: '彻底松开盆底肌，放慢心率'
  }
}

function renderCooldownOverlay(): void {
  const { breath, posture } = getBreathCue(cooldownElapsed)
  const shortcutLabel = currentConfig.cooldownShortcut || 'Alt+C'
  const lines: string[] = []
  const useBlackout = currentConfig.cooldownMode !== 'overlay_only'

  if (useBlackout) {
    // 全屏柔和暗夜底（#0D0D12 -> ASS BGR &H120D0D&），避免盯着暂停画面继续兴奋
    lines.push(
      '{\\an7\\pos(0,0)\\p1\\bord0\\shad0\\c&H120D0D&\\1a&H00&}m 0 0 l 1280 0 l 1280 720 l 0 720{\\p0}'
    )
    lines.push(
      `{\\an5\\pos(640,290)\\fnMicrosoft YaHei\\fs56\\bord0\\shad0\\c&HF5F0EC&\\b1}冷静倒计时   ${cooldownRemaining}s`
    )
    lines.push(
      `{\\an5\\pos(640,372)\\fnMicrosoft YaHei\\fs32\\bord0\\shad0\\c&HB18FFF&}${breath}`
    )
    lines.push(
      `{\\an5\\pos(640,426)\\fnMicrosoft YaHei\\fs22\\bord0\\shad0\\c&HCBD5E1&}${posture}`
    )
    lines.push(
      `{\\an5\\pos(640,492)\\fnMicrosoft YaHei\\fs18\\bord0\\shad0\\c&H948A84&}再按 ${shortcutLabel} 可提前恢复播放`
    )
  } else {
    // 保留画面模式：带描边的居中倒计时
    lines.push(
      `{\\an5\\pos(640,300)\\fnMicrosoft YaHei\\fs52\\bord3\\shad1\\3c&H000000&\\c&HF5F0EC&\\b1}冷静倒计时   ${cooldownRemaining}s`
    )
    lines.push(
      `{\\an5\\pos(640,376)\\fnMicrosoft YaHei\\fs30\\bord2\\shad1\\3c&H000000&\\c&HB18FFF&}${breath}`
    )
    lines.push(
      `{\\an5\\pos(640,426)\\fnMicrosoft YaHei\\fs20\\bord2\\shad1\\3c&H000000&\\c&HE2E8F0&}${posture}`
    )
    lines.push(
      `{\\an5\\pos(640,480)\\fnMicrosoft YaHei\\fs18\\bord2\\shad1\\3c&H000000&\\c&HD1D5DB&}再按 ${shortcutLabel} 可提前恢复播放`
    )
  }

  setOverlay(1, lines.join('\n'))
}

function pickNextIntervalSeconds(): number {
  if (currentConfig.intervalMode === 'fixed') {
    return currentConfig.intervalFixedSeconds
  }
  const min = currentConfig.intervalMinSeconds
  const max = Math.max(min, currentConfig.intervalMaxSeconds)
  return Math.floor(Math.random() * (max - min + 1)) + min
}

function resetIntervalCountdown(): void {
  intervalRemaining = currentConfig.intervalEnabled ? pickNextIntervalSeconds() : null
}

export function startCooldown(seconds?: number): boolean {
  if (!connected) return false
  if (inCooldown) return false

  const duration = Math.max(3, Math.round(seconds ?? currentConfig.cooldownSeconds))
  savedMuteBeforeCooldown = isMuted
  minimizedByCooldown = false
  inCooldown = true
  cooldownRemaining = duration
  cooldownElapsed = 0

  if (badgeClearTimer) {
    clearTimeout(badgeClearTimer)
    badgeClearTimer = null
  }
  clearOverlay(2)

  sendIpc({ command: ['set_property', 'pause', true] })
  sendIpc({ command: ['set_property', 'mute', true] })
  isPaused = true

  renderCooldownOverlay()

  if (currentConfig.cooldownMode === 'open_url') {
    const targetUrl = normalizeCooldownUrl(currentConfig.cooldownUrl)
    if (targetUrl) {
      minimizedByCooldown = true
      sendIpc({ command: ['set_property', 'window-minimized', true] })
      shell.openExternal(targetUrl).catch((err) => {
        console.error('[MPV节奏] 打开冷却网址失败:', targetUrl, err)
      })
    }
  }

  broadcastStatus()

  if (cooldownTimer) clearInterval(cooldownTimer)
  cooldownTimer = setInterval(() => {
    if (!connected || !inCooldown) {
      if (cooldownTimer) {
        clearInterval(cooldownTimer)
        cooldownTimer = null
      }
      return
    }
    cooldownRemaining -= 1
    cooldownElapsed += 1
    if (cooldownRemaining <= 0) {
      endCooldown(false)
    } else {
      renderCooldownOverlay()
      broadcastStatus()
    }
  }, 1000)

  return true
}

export function endCooldown(early = false): void {
  if (cooldownTimer) {
    clearInterval(cooldownTimer)
    cooldownTimer = null
  }
  const wasCooldown = inCooldown
  const wasMinimized = minimizedByCooldown
  inCooldown = false
  minimizedByCooldown = false
  cooldownRemaining = 0
  cooldownElapsed = 0

  if (wasCooldown && connected) {
    clearOverlay(1)
    if (wasMinimized) {
      sendIpc({ command: ['set_property', 'window-minimized', false] })
    }
    sendIpc({ command: ['set_property', 'mute', savedMuteBeforeCooldown] })
    sendIpc({ command: ['set_property', 'pause', false] })
    isPaused = false
    showCornerBadge(early ? '已提前恢复播放' : '冷却结束，继续播放', 1800)
  }

  resetIntervalCountdown()
  broadcastStatus()
}

export function toggleCooldown(): boolean {
  if (!connected) return false
  if (inCooldown) {
    endCooldown(true)
    return true
  }
  return startCooldown(currentConfig.cooldownSeconds)
}

function startHeartbeat(): void {
  if (heartbeatTimer) return
  heartbeatTimer = setInterval(() => {
    if (!connected || isPaused || inCooldown || eofReached) return

    activePlaySeconds += 1

    // 累计时长轻提示
    if (
      currentConfig.milestoneEnabled &&
      currentConfig.milestoneMinutes > 0 &&
      activePlaySeconds % (currentConfig.milestoneMinutes * 60) === 0
    ) {
      const mins = Math.floor(activePlaySeconds / 60)
      showCornerBadge(`已持续 ${mins} 分钟`, 3500)
    }

    // 间歇节拍自动控场
    if (currentConfig.intervalEnabled) {
      if (intervalRemaining === null) {
        intervalRemaining = pickNextIntervalSeconds()
      }
      intervalRemaining -= 1

      if (
        intervalRemaining > 0 &&
        currentConfig.intervalWarnSeconds > 0 &&
        intervalRemaining <= currentConfig.intervalWarnSeconds
      ) {
        showCornerBadge(`即将冷却  ${intervalRemaining}s`, 1500)
      } else if (intervalRemaining <= 0) {
        startCooldown(currentConfig.intervalCooldownSeconds)
        return
      }
    }

    if (activePlaySeconds % 5 === 0) {
      broadcastStatus()
    }
  }, 1000)
}

function stopHeartbeat(): void {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer)
    heartbeatTimer = null
  }
}

function handleIpcMessage(msg: any): void {
  if (!msg || typeof msg !== 'object') return

  if (msg.event === 'property-change') {
    if (msg.name === 'pause' && typeof msg.data === 'boolean') {
      const nextPaused = msg.data
      isPaused = nextPaused
      // 用户在冷却黑屏期间手动按空格恢复播放时，自动结束冷却避免黑屏盖住画面
      if (!nextPaused && inCooldown) {
        endCooldown(true)
        return
      }
      broadcastStatus()
    } else if (msg.name === 'mute' && typeof msg.data === 'boolean') {
      isMuted = msg.data
    } else if (msg.name === 'eof-reached' && typeof msg.data === 'boolean') {
      eofReached = msg.data
    }
  }
}

function cleanupSocket(): void {
  if (cooldownTimer) {
    clearInterval(cooldownTimer)
    cooldownTimer = null
  }
  if (badgeClearTimer) {
    clearTimeout(badgeClearTimer)
    badgeClearTimer = null
  }
  stopHeartbeat()

  if (ipcSocket) {
    try {
      ipcSocket.removeAllListeners()
      ipcSocket.destroy()
    } catch {}
    ipcSocket = null
  }
  ipcBuffer = ''
  connected = false
  isPaused = false
  isMuted = false
  eofReached = false
  inCooldown = false
  minimizedByCooldown = false
  cooldownRemaining = 0
  cooldownElapsed = 0
  activePlaySeconds = 0
  intervalRemaining = null
  broadcastStatus()
}

function connectToPipeWithRetry(pipePath: string, retries = 35, delayMs = 100): void {
  let attempt = 0

  const tryOnce = () => {
    attempt += 1
    const sock = net.createConnection(pipePath)
    let settled = false

    sock.once('connect', () => {
      settled = true
      ipcSocket = sock
      ipcBuffer = ''
      connected = true
      isPaused = false
      eofReached = false
      activePlaySeconds = 0
      resetIntervalCountdown()

      sendIpc({ command: ['observe_property', 1, 'pause'] })
      sendIpc({ command: ['observe_property', 2, 'mute'] })
      sendIpc({ command: ['observe_property', 3, 'eof-reached'] })

      startHeartbeat()
      broadcastStatus()
      console.log('[MPV节奏] 已连接 MPV IPC:', pipePath)

      if (currentConfig.intervalEnabled) {
        showCornerBadge('间歇节拍已开启', 2200)
      }
    })

    sock.on('data', (chunk) => {
      ipcBuffer += chunk.toString('utf8')
      let idx = ipcBuffer.indexOf('\n')
      while (idx !== -1) {
        const line = ipcBuffer.slice(0, idx).trim()
        ipcBuffer = ipcBuffer.slice(idx + 1)
        if (line) {
          try {
            handleIpcMessage(JSON.parse(line))
          } catch {}
        }
        idx = ipcBuffer.indexOf('\n')
      }
    })

    sock.once('error', () => {
      if (settled) return
      settled = true
      try {
        sock.destroy()
      } catch {}
      if (attempt < retries) {
        setTimeout(tryOnce, delayMs)
      } else {
        console.warn('[MPV节奏] 连接 MPV IPC 超时:', pipePath)
      }
    })

    sock.once('close', () => {
      if (ipcSocket === sock) {
        console.log('[MPV节奏] MPV 已关闭，断开 IPC')
        cleanupSocket()
      }
    })
  }

  setTimeout(tryOnce, 80)
}

export interface MpvPlayOptions {
  title?: string
  subtitleUrls?: string[]
  requireMpv?: boolean
}

export async function playWithMpvOrDefault(
  filePath: string,
  options?: MpvPlayOptions
): Promise<string> {
  if (!filePath) return '文件路径为空'

  const requireMpv = Boolean(options?.requireMpv)

  if (!currentConfig.enabled && !requireMpv) {
    return shell.openPath(filePath)
  }

  const mpvExe = resolveEffectiveMpvPath()
  if (!mpvExe || !existsSync(mpvExe)) {
    if (requireMpv) {
      return '加密视频需要通过 MPV 播放器播放，请先在「设置 → 播放控节奏」中配置有效的 mpv.exe 路径'
    }
    console.warn('[MPV节奏] 未找到 mpv.exe，回退系统默认播放器')
    return shell.openPath(filePath)
  }

  const subtitleUrls = (options?.subtitleUrls || []).filter(Boolean)

  // 若已有活跃 MPV 实例，直接无缝切片并重置本场节奏计时
  if (connected && ipcSocket && !ipcSocket.destroyed) {
    if (inCooldown) {
      endCooldown(true)
    }
    activePlaySeconds = 0
    eofReached = false
    resetIntervalCountdown()
    sendIpc({ command: ['loadfile', filePath, 'replace'] })
    if (options?.title) {
      sendIpc({ command: ['set_property', 'force-media-title', options.title] })
    }
    if (subtitleUrls.length > 0) {
      // 等 loadfile 初始化后挂载解密字幕流
      setTimeout(() => {
        subtitleUrls.forEach((url, idx) => {
          sendIpc({ command: ['sub-add', url, idx === 0 ? 'select' : 'auto'] })
        })
      }, 350)
    }
    sendIpc({ command: ['set_property', 'pause', false] })
    broadcastStatus()
    return ''
  }

  const pipePath =
    process.platform === 'win32'
      ? `\\\\.\\pipe\\candao-mpv-${process.pid}-${++pipeSeq}`
      : `/tmp/candao-mpv-${process.pid}-${++pipeSeq}.sock`

  const args: string[] = [`--input-ipc-server=${pipePath}`]
  if (options?.title) {
    args.push(`--force-media-title=${options.title}`)
  }
  for (const subUrl of subtitleUrls) {
    args.push(`--sub-file=${subUrl}`)
  }
  args.push('--', filePath)

  try {
    const child = spawn(mpvExe, args, {
      detached: true,
      stdio: 'ignore',
      windowsHide: false
    })
    child.unref()
    connectToPipeWithRetry(pipePath)
    return ''
  } catch (err: any) {
    if (requireMpv) {
      return `启动 MPV 播放加密视频失败: ${err?.message || err}`
    }
    console.error('[MPV节奏] 启动 MPV 失败，回退默认播放器:', err?.message || err)
    return shell.openPath(filePath)
  }
}

function handleCooldownShortcut(): void {
  const now = Date.now()
  if (now - lastShortcutTrigger < 350) return
  lastShortcutTrigger = now
  if (!currentConfig.enabled || !currentConfig.cooldownEnabled) return
  toggleCooldown()
}

function unregisterCooldownShortcut(): void {
  if (shortcutRegistered && currentConfig.cooldownShortcut) {
    try {
      globalShortcut.unregister(currentConfig.cooldownShortcut)
    } catch {}
  }
  shortcutRegistered = false
}

function registerCooldownShortcut(cfg: MpvPaceConfig): { ok: boolean; error?: string } {
  if (!cfg.enabled || !cfg.cooldownEnabled || !cfg.cooldownShortcut || shortcutSuspended) {
    shortcutRegistered = false
    return { ok: true }
  }
  try {
    const ok = globalShortcut.register(cfg.cooldownShortcut, handleCooldownShortcut)
    shortcutRegistered = ok
    if (!ok) {
      return { ok: false, error: `一键冷却快捷键 ${cfg.cooldownShortcut} 注册失败（可能与老板键或其他程序冲突）` }
    }
    return { ok: true }
  } catch (err: any) {
    shortcutRegistered = false
    return { ok: false, error: `无效的快捷键 ${cfg.cooldownShortcut}: ${err?.message || err}` }
  }
}

export function initMpvPace(onStatusChange?: () => void): void {
  statusChangeCallback = onStatusChange || null
  currentConfig = loadConfigFromDb()
  // 冷启动不阻塞主线程拉起 reg.exe/where.exe；首次播放或打开设置时再按需探测
  const res = registerCooldownShortcut(currentConfig)
  if (!res.ok) {
    console.warn('[MPV节奏]', res.error)
  }
}

export function saveMpvPaceConfig(patch: Partial<MpvPaceConfig>): {
  status: MpvPaceStatus
  error?: string
} {
  unregisterCooldownShortcut()
  const prevIntervalEnabled = currentConfig.intervalEnabled
  currentConfig = normalizeConfig({ ...currentConfig, ...patch })
  setSetting(SETTING_KEY, JSON.stringify(currentConfig))

  if (prevIntervalEnabled !== currentConfig.intervalEnabled) {
    resetIntervalCountdown()
    if (connected) {
      showCornerBadge(currentConfig.intervalEnabled ? '间歇节拍已开启' : '间歇节拍已关闭', 2000)
    }
  } else if (currentConfig.intervalEnabled && connected && intervalRemaining !== null) {
    // 配置修改后确保当前剩余时间不超过新区间上限
    const maxAllowed =
      currentConfig.intervalMode === 'fixed'
        ? currentConfig.intervalFixedSeconds
        : currentConfig.intervalMaxSeconds
    if (intervalRemaining > maxAllowed) {
      intervalRemaining = pickNextIntervalSeconds()
    }
  }

  const res = registerCooldownShortcut(currentConfig)
  broadcastStatus()
  return {
    status: getMpvPaceStatus(),
    error: res.error
  }
}

export function setMpvPaceShortcutSuspended(suspended: boolean): void {
  if (shortcutSuspended === suspended) return
  shortcutSuspended = suspended
  if (suspended) {
    unregisterCooldownShortcut()
  } else {
    registerCooldownShortcut(currentConfig)
  }
}

export function toggleIntervalModeFromTray(): boolean {
  const next = !currentConfig.intervalEnabled
  saveMpvPaceConfig({ intervalEnabled: next })
  return next
}

export function disposeMpvPace(): void {
  unregisterCooldownShortcut()
  cleanupSocket()
}
