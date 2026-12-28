import { app, shell, screen, BrowserWindow, Tray, Menu, Notification, nativeImage } from 'electron'
import { join } from 'path'
import { existsSync } from 'fs'
import { registerIpcHandlers } from './ipc/handlers'
import { initDatabase, flushDatabase, getSetting, setSetting } from './database/schema'
import { workflowManager } from './workflow/workflow-manager'
import { getWorkflowGeneralConfig } from './workflow/workflow-config'
import { initBossKey, disposeBossKey, notifyMainWindowShown } from './utils/boss-key'
import {
  initMpvPace,
  disposeMpvPace,
  getMpvPaceStatus,
  toggleIntervalModeFromTray
} from './utils/mpv-pace'
import { shutdownManagedOllama } from './utils/ollama-manager'
import { rankingManager } from './ranking/ranking-manager'
import { initVault, shutdownVault } from './vault/vault-manager'

let mainWindow: BrowserWindow | null = null
let tray: Tray | null = null
let isQuitting = false
let trayTipShown = false

const gotTheLock = app.requestSingleInstanceLock()
if (!gotTheLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    showMainWindow()
  })
}

function resolveTrayIconPath(): string {
  const candidates = [
    join(__dirname, '../../build/icon.ico'),
    join(process.resourcesPath || '', 'build/icon.ico'),
    join(process.resourcesPath || '', 'icon.ico')
  ]
  for (const p of candidates) {
    if (p && existsSync(p)) return p
  }
  return candidates[0]
}

function resolveNotificationIconPath(): string {
  const candidates = app.isPackaged
    ? [
        join(process.resourcesPath || '', 'build/icon.png'),
        join(process.resourcesPath || '', 'icon.png'),
        join(__dirname, '../../build/icon.png')
      ]
    : [
        join(__dirname, '../../build/icon.png'),
        join(process.resourcesPath || '', 'build/icon.png'),
        join(process.resourcesPath || '', 'icon.png')
      ]
  for (const p of candidates) {
    if (p && existsSync(p)) return p
  }
  return resolveTrayIconPath()
}

function showTrayMinimizeNotice(hasBusyWorkflow: boolean): void {
  const title = hasBusyWorkflow ? '喰导正在后台生成字幕' : '喰导已最小化到系统托盘'
  const body = hasBusyWorkflow
    ? '喰译后台字幕任务仍在运行，已最小化到右下角系统托盘。右键托盘可暂停释放显卡或彻底退出。'
    : 'FANZA 榜单定时抓取与同步将在后台继续运行。双击托盘图标可恢复界面，右键可彻底退出。'
  const iconPath = resolveNotificationIconPath()

  if (Notification.isSupported()) {
    const icon = existsSync(iconPath)
      ? iconPath.toLowerCase().endsWith('.png')
        ? iconPath
        : nativeImage.createFromPath(iconPath)
      : undefined
    const notification = new Notification({
      title,
      body,
      icon
    })
    notification.on('click', () => showMainWindow())
    notification.show()
    return
  }

  tray?.displayBalloon({
    title,
    content: body,
    iconType: 'custom',
    largeIcon: true,
    icon: existsSync(iconPath) ? nativeImage.createFromPath(iconPath) : undefined
  })
}

function showMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow()
    return
  }
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
  mainWindow.webContents.invalidate()
  notifyMainWindowShown()
}

function updateTrayMenu(): void {
  if (!tray) return
  const paused = workflowManager.isPaused()
  const hasTasks = workflowManager.hasActiveTasks() || paused
  const paceStatus = getMpvPaceStatus()
  const items: Electron.MenuItemConstructorOptions[] = [
    { label: '打开主界面', click: () => showMainWindow() },
    { type: 'separator' },
    {
      label: 'MPV 间歇节拍',
      type: 'checkbox',
      checked: paceStatus.config.intervalEnabled,
      click: () => {
        toggleIntervalModeFromTray()
        updateTrayMenu()
      }
    }
  ]

  if (hasTasks) {
    items.push({
      label: paused ? '恢复字幕队列' : '暂停字幕队列',
      click: () => {
        if (workflowManager.isPaused()) workflowManager.resumeQueue()
        else workflowManager.pauseQueue()
        updateTrayMenu()
      }
    })
  }

  items.push(
    { type: 'separator' },
    {
      label: '退出',
      click: () => {
        isQuitting = true
        rankingManager.shutdown()
        workflowManager.shutdown()
        app.quit()
      }
    }
  )

  tray.setContextMenu(Menu.buildFromTemplate(items))
}

function createTray(): void {
  if (tray) return
  const iconPath = resolveTrayIconPath()
  const icon = existsSync(iconPath) ? nativeImage.createFromPath(iconPath) : nativeImage.createEmpty()
  tray = new Tray(icon)
  tray.setToolTip('喰导 CanDao')
  tray.on('double-click', () => showMainWindow())
  tray.on('right-click', () => {
    updateTrayMenu()
    tray?.popUpContextMenu()
  })
  updateTrayMenu()
}

const MIN_WIN_WIDTH = 900
const MIN_WIN_HEIGHT = 560
const WINDOW_SIZE_SETTING_KEY = 'window_size'

function resolveInitialWindowSize(): { width: number; height: number } {
  const workArea = screen.getPrimaryDisplay().workAreaSize
  const maxW = Math.max(MIN_WIN_WIDTH, workArea.width - 60)
  const maxH = Math.max(MIN_WIN_HEIGHT, workArea.height - 60)
  const defaultW = Math.max(MIN_WIN_WIDTH, Math.min(1100, Math.round(workArea.width * 0.65)))
  const defaultH = Math.max(MIN_WIN_HEIGHT, Math.min(680, Math.round(workArea.height * 0.72)))

  const raw = getSetting(WINDOW_SIZE_SETTING_KEY)
  if (raw) {
    try {
      const parsed = JSON.parse(raw)
      if (Number.isFinite(parsed?.width) && Number.isFinite(parsed?.height)) {
        return {
          width: Math.max(MIN_WIN_WIDTH, Math.min(maxW, Math.round(parsed.width))),
          height: Math.max(MIN_WIN_HEIGHT, Math.min(maxH, Math.round(parsed.height)))
        }
      }
    } catch {}
  }
  return { width: defaultW, height: defaultH }
}

function createWindow(): void {
  const iconPath = resolveTrayIconPath()
  const initialSize = resolveInitialWindowSize()
  mainWindow = new BrowserWindow({
    width: initialSize.width,
    height: initialSize.height,
    minWidth: MIN_WIN_WIDTH,
    minHeight: MIN_WIN_HEIGHT,
    center: true,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#1A1A2E',
    icon: iconPath,
    titleBarStyle: 'hidden',
    titleBarOverlay:
      process.platform === 'win32'
        ? { color: '#00000000', symbolColor: '#f3f4f6', height: 36 }
        : undefined,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      webSecurity: !!app.isPackaged
    }
  })

  mainWindow.removeMenu()
  mainWindow.setMenuBarVisibility(false)

  let initialShown = false
  const ensureInitialShow = () => {
    if (initialShown || !mainWindow || mainWindow.isDestroyed()) return
    initialShown = true
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    mainWindow.focus()
    mainWindow.webContents.invalidate()
  }

  mainWindow.once('ready-to-show', ensureInitialShow)
  mainWindow.webContents.once('did-finish-load', ensureInitialShow)
  setTimeout(ensureInitialShow, 1500)

  mainWindow.on('show', () => {
    notifyMainWindowShown()
  })

  let resizeSaveTimer: NodeJS.Timeout | null = null
  mainWindow.on('resize', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return
    if (mainWindow.isMaximized() || mainWindow.isMinimized() || mainWindow.isFullScreen()) return
    if (resizeSaveTimer) clearTimeout(resizeSaveTimer)
    resizeSaveTimer = setTimeout(() => {
      if (!mainWindow || mainWindow.isDestroyed()) return
      if (mainWindow.isMaximized() || mainWindow.isMinimized() || mainWindow.isFullScreen()) return
      const [width, height] = mainWindow.getSize()
      setSetting(WINDOW_SIZE_SETTING_KEY, JSON.stringify({ width, height }), false)
    }, 300)
  })

  mainWindow.on('close', (e) => {
    if (isQuitting) return
    const cfg = getWorkflowGeneralConfig()
    const hasBusyWorkflow = cfg.close_to_tray_when_busy && workflowManager.hasActiveTasks()
    const hasRankingBg = rankingManager.isBackgroundEnabled()
    if (hasBusyWorkflow || hasRankingBg) {
      e.preventDefault()
      mainWindow?.hide()
      createTray()
      updateTrayMenu()
      if (!trayTipShown && process.platform === 'win32') {
        trayTipShown = true
        showTrayMinimizeNotice(hasBusyWorkflow)
      }
    }
  })

  mainWindow.webContents.setWindowOpenHandler((details) => {
    if (/^https?:\/\//i.test(details.url)) {
      shell.openExternal(details.url)
    }
    return { action: 'deny' }
  })

  const isDev = !app.isPackaged
  if (isDev && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

app.whenReady().then(async () => {
  if (!gotTheLock) return
  if (process.platform === 'win32') {
    app.setAppUserModelId(app.isPackaged ? 'com.candao.app' : '喰导 CanDao')
  }

  // 1. 极速关键路径：仅初始化数据库（PRAGMA user_version 快路径 <10ms）+ 注册 IPC，立即建窗
  await initDatabase()
  registerIpcHandlers()
  createWindow()

  // 2. 非首屏后台子系统延后至窗口创建后初始化，零阻塞首帧
  setImmediate(async () => {
    await initVault().catch((err) => console.error('[Vault] 后台初始化失败:', err))
    createTray()
    initBossKey({
      getMainWindow: () => mainWindow,
      showMainWindow,
      ensureTray: () => {
        createTray()
        updateTrayMenu()
      }
    })
    initMpvPace(() => updateTrayMenu())
    workflowManager.init()
    rankingManager.init()
  })

  app.on('activate', function () {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('will-quit', () => {
  disposeBossKey()
  disposeMpvPace()
  shutdownVault()
  shutdownManagedOllama()
  flushDatabase()
})

app.on('before-quit', () => {
  isQuitting = true
  rankingManager.shutdown()
  workflowManager.shutdown()
  flushDatabase()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})
