import { globalShortcut, BrowserWindow } from 'electron'
import { execFile } from 'child_process'
import { getSetting, setSetting } from '../database/schema'
import type { BossKeyConfig } from '../../shared/types'

const SETTING_KEY = 'boss_key_config'

export const DEFAULT_BOSS_KEY_CONFIG: BossKeyConfig = {
  enabled: true,
  shortcut: 'Alt+Q',
  muteSystem: true,
  minimizeForeground: true
}

let currentConfig: BossKeyConfig = { ...DEFAULT_BOSS_KEY_CONFIG }
let isRegistered = false
let registeredShortcut: string | null = null
let hiddenByBossKey = false
let lastTriggerTime = 0
let actionRunning = false
let hooks: {
  getMainWindow: () => BrowserWindow | null
  showMainWindow: () => void
  ensureTray: () => void
} | null = null

export function getBossKeyConfig(): BossKeyConfig {
  const raw = getSetting(SETTING_KEY)
  if (!raw) return { ...DEFAULT_BOSS_KEY_CONFIG }
  try {
    const parsed = JSON.parse(raw)
    return {
      enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : DEFAULT_BOSS_KEY_CONFIG.enabled,
      shortcut: typeof parsed.shortcut === 'string' && parsed.shortcut.trim()
        ? parsed.shortcut.trim()
        : DEFAULT_BOSS_KEY_CONFIG.shortcut,
      muteSystem: typeof parsed.muteSystem === 'boolean' ? parsed.muteSystem : DEFAULT_BOSS_KEY_CONFIG.muteSystem,
      minimizeForeground: typeof parsed.minimizeForeground === 'boolean'
        ? parsed.minimizeForeground
        : DEFAULT_BOSS_KEY_CONFIG.minimizeForeground
    }
  } catch {
    return { ...DEFAULT_BOSS_KEY_CONFIG }
  }
}

export function getBossKeyStatus(): { config: BossKeyConfig; registered: boolean } {
  return { config: { ...currentConfig }, registered: isRegistered }
}

function runWindowsBossActions(muteSystem: boolean, minimizeForeground: boolean): void {
  if (process.platform !== 'win32') return
  if (!muteSystem && !minimizeForeground) return
  if (actionRunning) return
  actionRunning = true

  const selfPid = process.pid

  // 单次 PowerShell 调用同时完成：绝对静音（COM IAudioEndpointVolume::SetMute(true)）+ 最小化非喰导前台窗口
  const csCode = `
using System;
using System.Text;
using System.Runtime.InteropServices;

public static class CanDaoBoss {
  [DllImport("user32.dll")]
  private static extern IntPtr GetForegroundWindow();

  [DllImport("user32.dll")]
  private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

  [DllImport("user32.dll")]
  private static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  private static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);

  public static void MinimizeForeground(uint excludePid) {
    IntPtr hwnd = GetForegroundWindow();
    if (hwnd == IntPtr.Zero) return;
    uint pid;
    GetWindowThreadProcessId(hwnd, out pid);
    if (pid == excludePid) return;
    var sb = new StringBuilder(256);
    GetClassName(hwnd, sb, sb.Capacity);
    string cls = sb.ToString();
    if (cls == "Progman" || cls == "WorkerW" || cls == "Shell_TrayWnd" || cls == "Shell_SecondaryTrayWnd") return;
    ShowWindow(hwnd, 6);
  }

  [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
  private class MMDeviceEnumerator {}

  [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  private interface IMMDeviceEnumerator {
    int NotImpl1();
    [PreserveSig]
    int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice ppDevice);
  }

  [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  private interface IMMDevice {
    [PreserveSig]
    int Activate(ref Guid iid, int dwClsCtx, IntPtr pActivationParams, [MarshalAs(UnmanagedType.IUnknown)] out object ppInterface);
  }

  [ComImport, Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  private interface IAudioEndpointVolume {
    int RegisterControlChangeNotify(IntPtr pNotify);
    int UnregisterControlChangeNotify(IntPtr pNotify);
    int GetChannelCount(out uint pnChannelCount);
    int SetMasterVolumeLevel(float fLevelDB, ref Guid pguidEventContext);
    int SetMasterVolumeLevelScalar(float fLevel, ref Guid pguidEventContext);
    int GetMasterVolumeLevel(out float pfLevelDB);
    int GetMasterVolumeLevelScalar(out float pfLevel);
    int SetChannelVolumeLevel(uint nChannel, float fLevelDB, ref Guid pguidEventContext);
    int SetChannelVolumeLevelScalar(uint nChannel, float fLevel, ref Guid pguidEventContext);
    int GetChannelVolumeLevel(uint nChannel, out float pfLevelDB);
    int GetChannelVolumeLevelScalar(uint nChannel, out float pfLevel);
    [PreserveSig]
    int SetMute([MarshalAs(UnmanagedType.Bool)] bool bMute, ref Guid pguidEventContext);
  }

  public static void MuteSystem() {
    try {
      var enumerator = (IMMDeviceEnumerator)(new MMDeviceEnumerator());
      IMMDevice device;
      if (enumerator.GetDefaultAudioEndpoint(0, 1, out device) != 0 || device == null) return;
      Guid iid = typeof(IAudioEndpointVolume).GUID;
      object obj;
      if (device.Activate(ref iid, 23, IntPtr.Zero, out obj) != 0 || obj == null) return;
      var vol = (IAudioEndpointVolume)obj;
      Guid ctx = Guid.Empty;
      vol.SetMute(true, ref ctx);
    } catch {}
  }
}
`
  const actions: string[] = []
  if (minimizeForeground) actions.push(`[CanDaoBoss]::MinimizeForeground(${selfPid})`)
  if (muteSystem) actions.push('[CanDaoBoss]::MuteSystem()')

  const psScript = `Add-Type -TypeDefinition @'\n${csCode}\n'@; ${actions.join('; ')}`
  const encoded = Buffer.from(psScript, 'utf16le').toString('base64')

  execFile(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded],
    { windowsHide: true, timeout: 8000 },
    (err) => {
      actionRunning = false
      if (err) {
        console.error('[老板键] 执行系统动作失败:', err.message)
      }
    }
  )
}

export function notifyMainWindowShown(): void {
  hiddenByBossKey = false
}

function handleBossKeyTriggered(): void {
  if (!hooks) return
  const now = Date.now()
  if (now - lastTriggerTime < 400) return
  lastTriggerTime = now

  const win = hooks.getMainWindow()
  const isWinVisible = !!(win && !win.isDestroyed() && win.isVisible() && !win.isMinimized())

  // 若主窗口已经隐藏且上次就是老板键藏的，则恢复显示（绝不自动取消静音）
  if (!isWinVisible && hiddenByBossKey) {
    hiddenByBossKey = false
    hooks.showMainWindow()
    return
  }

  // 先判断喰导自身是否在前台：若自己在前台则不需要最小化其他窗口，避免误伤或延迟冲突
  const wasFocused = !!(win && !win.isDestroyed() && win.isFocused())

  // 紧急隐藏
  hiddenByBossKey = true
  if (win && !win.isDestroyed()) {
    if (win.isFullScreen()) win.setFullScreen(false)
    if (win.isVisible()) win.hide()
  }
  hooks.ensureTray()

  const shouldMinimizeOther = currentConfig.minimizeForeground && !wasFocused
  runWindowsBossActions(currentConfig.muteSystem, shouldMinimizeOther)
}

function unregisterOwnShortcut(): void {
  if (registeredShortcut) {
    try {
      globalShortcut.unregister(registeredShortcut)
    } catch {}
    registeredShortcut = null
  }
  isRegistered = false
}

export function applyBossKeyConfig(config: BossKeyConfig): { registered: boolean; error?: string } {
  unregisterOwnShortcut()
  currentConfig = { ...config }

  const accelerator = config.shortcut.trim()
  if (!config.enabled || !accelerator) {
    return { registered: false }
  }

  try {
    const ok = globalShortcut.register(accelerator, handleBossKeyTriggered)
    isRegistered = ok
    if (!ok) {
      return { registered: false, error: `快捷键「${config.shortcut}」可能已被其他程序占用` }
    }
    registeredShortcut = accelerator
    console.log('[老板键] 已注册全局快捷键:', accelerator)
    return { registered: true }
  } catch (err: any) {
    return { registered: false, error: `快捷键格式无效: ${err?.message || config.shortcut}` }
  }
}

export function initBossKey(appHooks: {
  getMainWindow: () => BrowserWindow | null
  showMainWindow: () => void
  ensureTray: () => void
}): void {
  hooks = appHooks
  const cfg = getBossKeyConfig()
  const res = applyBossKeyConfig(cfg)
  if (res.error) {
    console.warn('[老板键] 初始化警告:', res.error)
  }
}

export function saveBossKeyConfig(patch: Partial<BossKeyConfig>): {
  config: BossKeyConfig
  registered: boolean
  error?: string
} {
  const next: BossKeyConfig = {
    ...currentConfig,
    ...patch
  }
  setSetting(SETTING_KEY, JSON.stringify(next))
  const res = applyBossKeyConfig(next)
  return { config: { ...next }, registered: res.registered, error: res.error }
}

export function disposeBossKey(): void {
  unregisterOwnShortcut()
}

export function setBossKeySuspended(suspended: boolean): void {
  if (suspended) {
    unregisterOwnShortcut()
  } else {
    applyBossKeyConfig(currentConfig)
  }
}
