import { ipcMain, shell, dialog, BrowserWindow } from 'electron'
import type { OpenDialogOptions } from 'electron'
import { scanFolder, parseCode } from '../scanner/scanner'
import { probeVideo } from '../ffprobe/probe'
import { getSetting, getSettingsBatch, setSetting } from '../database/schema'
import {
  setApiKey,
  setApiBase,
  getApiKey,
  getApiBase,
  setModel,
  getModel,
  setPromptMode,
  setAiUseProxy,
  testAiTranslation,
  DEFAULT_AI_BASE,
  DEFAULT_AI_MODEL
} from '../utils/ai-translate'
import type { AiPromptMode } from '../../shared/types'
import { detectSystemProxy, getProxyConfig, setProxyConfig } from '../utils/proxy'
import { nextRandomVideo } from './video-handlers'
import { getVideo, recordVideoPlayByPath, recordVideoPlayById } from '../database/video'
import { ensureVaultStreamStarted, getVaultRecordByPath, issueVaultStreamForVideo } from '../vault/vault-manager'
import { getBossKeyStatus, saveBossKeyConfig, setBossKeySuspended } from '../utils/boss-key'
import {
  playWithMpvOrDefault,
  getMpvPaceStatus,
  saveMpvPaceConfig,
  detectMpvPath,
  toggleCooldown,
  setMpvPaceShortcutSuspended
} from '../utils/mpv-pace'
import {
  getPreviewSpriteInfo,
  ensurePreviewSprite,
  startBatchPreviewGeneration,
  stopBatchPreviewGeneration,
  getPreviewBatchProgress,
  getPreviewCacheStats,
  clearPreviewCache
} from '../utils/preview-generator'
import type { VideoFilters, ProxyConfig, BossKeyConfig, MpvPaceConfig } from '../../shared/types'

export function registerSystemHandlers(): void {
  // 启动时从数据库加载代理设置，无则自动检测系统代理
  const savedProxy = getSetting('proxy_config')
  if (savedProxy) {
    try {
      const parsed: ProxyConfig = JSON.parse(savedProxy)
      setProxyConfig(parsed)
      console.log('[设置] 已加载代理:', parsed.enabled ? `${parsed.host}:${parsed.port}` : '关闭')
    } catch {}
  } else {
    detectSystemProxy().then(detected => {
      if (detected) {
        const autoProxy: ProxyConfig = { enabled: true, ...detected }
        setProxyConfig(autoProxy)
        setSetting('proxy_config', JSON.stringify(autoProxy))
        console.log('[设置] 自动检测到代理:', detected.host, detected.port)
      }
    }).catch(() => {})
  }

  // AI 翻译设置（默认指向本地 Ollama + Sakura-14B Qwen3 v2）
  const savedKey = getSetting('api_key') || ''
  const savedBase = getSetting('api_base') || DEFAULT_AI_BASE
  let savedModel = getSetting('model_name') || DEFAULT_AI_MODEL
  // 自动迁移已移除的旧版 Qwen2.5-v1.0 模型名至 Qwen3-v2.0beta1
  if (/sakura-14b-qwen2\.5-v1\.0/i.test(savedModel)) {
    savedModel = DEFAULT_AI_MODEL
    setSetting('model_name', savedModel)
  }
  const savedPromptMode = (getSetting('ai_prompt_mode') || 'auto') as AiPromptMode
  const savedAiUseProxy = getSetting('ai_use_proxy') === 'true'
  setApiKey(savedKey)
  setApiBase(savedBase)
  setModel(savedModel)
  setPromptMode(savedPromptMode)
  setAiUseProxy(savedAiUseProxy)
  console.log('[设置] AI翻译:', { base: savedBase, model: savedModel, mode: savedPromptMode, hasKey: !!savedKey, useProxy: savedAiUseProxy })

  // 文件扫描
  ipcMain.handle('scanner:scanFolder', (_, folderPath: string) => {
    return scanFolder(folderPath)
  })

  ipcMain.handle('scanner:parseCode', (_, filename: string) => {
    return parseCode(filename)
  })

  // 播放（自动透明支持保险库加密视频的本地流式解密 + 自动挂载解密字幕）
  ipcMain.handle('player:play', async (_, filePath: string) => {
    if (!filePath) return
    const vaultRec = getVaultRecordByPath(filePath)
    if (vaultRec) {
      await ensureVaultStreamStarted().catch(() => {})
      const session = issueVaultStreamForVideo(vaultRec.video_id)
      if (!session) {
        const msg = `加密视频文件不存在或流服务未就绪: ${filePath}`
        console.error('[播放]', msg)
        throw new Error(msg)
      }
      const video = getVideo(vaultRec.video_id)
      const mediaTitle = video ? `${video.code} ${video.title || ''}`.trim() : session.originalFilename
      const err = await playWithMpvOrDefault(session.videoUrl, {
        title: mediaTitle,
        subtitleUrls: session.subtitleUrls,
        requireMpv: true
      })
      if (err) {
        console.error('[播放] 加密视频打开失败:', filePath, err)
        throw new Error(err)
      } else {
        recordVideoPlayById(vaultRec.video_id)
      }
      return
    }

    const err = await playWithMpvOrDefault(filePath)
    if (err) {
      console.error('[播放] 打开失败:', filePath, err)
      throw new Error(err)
    } else {
      recordVideoPlayByPath(filePath)
    }
  })

  ipcMain.handle('player:randomPlay', async (_, filters?: VideoFilters) => {
    const video = nextRandomVideo(filters || {})
    if (video?.file_path) {
      const vaultRec = getVaultRecordByPath(video.file_path)
      if (vaultRec) {
        await ensureVaultStreamStarted().catch(() => {})
        const session = issueVaultStreamForVideo(video.id)
        if (session) {
          const mediaTitle = `${video.code} ${video.title || ''}`.trim()
          const err = await playWithMpvOrDefault(session.videoUrl, {
            title: mediaTitle,
            subtitleUrls: session.subtitleUrls,
            requireMpv: true
          })
          if (err) {
            console.error('[随机播放] 加密视频打开失败:', video.file_path, err)
          } else {
            recordVideoPlayById(video.id)
          }
        }
      } else {
        const err = await playWithMpvOrDefault(video.file_path)
        if (err) {
          console.error('[随机播放] 打开失败:', video.file_path, err)
        } else {
          recordVideoPlayById(video.id)
        }
      }
    }
    return video
  })

  // 视频信息提取（加密视频自动通过本地解密流探测）
  ipcMain.handle('ffprobe:probe', async (_, filePath: string) => {
    try {
      const vaultRec = getVaultRecordByPath(filePath)
      if (vaultRec) await ensureVaultStreamStarted().catch(() => {})
      const target = vaultRec ? issueVaultStreamForVideo(vaultRec.video_id)?.videoUrl || filePath : filePath
      const info = await probeVideo(target)
      return { success: true, data: info }
    } catch (error: any) {
      return { success: false, error: error.message }
    }
  })

  // 代理设置
  ipcMain.handle('settings:getProxy', () => {
    return getProxyConfig()
  })

  ipcMain.handle('settings:setProxy', (_, config: ProxyConfig) => {
    setProxyConfig(config)
    setSetting('proxy_config', JSON.stringify(config))
  })

  // AI 设置
  ipcMain.handle('settings:getApiKey', () => {
    return getApiKey()
  })

  ipcMain.handle('settings:setApiKey', (_, key: string) => {
    setApiKey(key)
    setSetting('api_key', key)
  })

  ipcMain.handle('settings:getApiBase', () => {
    return getSetting('api_base') || getApiBase()
  })

  ipcMain.handle('settings:setApiBase', (_, base: string) => {
    setApiBase(base)
    setSetting('api_base', base)
  })

  ipcMain.handle('settings:getModel', () => {
    return getSetting('model_name') || getModel()
  })

  ipcMain.handle('settings:setModel', (_, model: string) => {
    setModel(model)
    setSetting('model_name', model)
  })

  ipcMain.handle(
    'settings:testAiTranslation',
    (
      _,
      override?: {
        apiKey?: string
        apiBase?: string
        modelName?: string
        promptMode?: AiPromptMode
        useProxy?: boolean
      }
    ) => {
      return testAiTranslation(override)
    }
  )

  // 文件对话框（安全处理 win 为 null 的情况）
  ipcMain.handle('dialog:openFile', async (_, options?: { forImages?: boolean }) => {
    const win = BrowserWindow.getFocusedWindow()
    const filters = options?.forImages
      ? [
          { name: '图片文件', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif'] },
          { name: '视频文件', extensions: ['mp4', 'mkv', 'avi', 'wmv', 'flv', 'mov', 'm4v'] },
          { name: '所有文件', extensions: ['*'] }
        ]
      : [
          { name: '视频文件', extensions: ['mp4', 'mkv', 'avi', 'wmv', 'flv', 'mov', 'm4v', 'ts', 'rmvb', 'rm'] },
          { name: '所有文件', extensions: ['*'] }
        ]
    const dialogOptions: OpenDialogOptions = {
      properties: ['openFile'],
      filters
    }
    const result = win
      ? await dialog.showOpenDialog(win, dialogOptions)
      : await dialog.showOpenDialog(dialogOptions)
    if (result.canceled || result.filePaths.length === 0) return null
    return result.filePaths[0]
  })

  ipcMain.handle('dialog:openFolder', async () => {
    const win = BrowserWindow.getFocusedWindow()
    const dialogOptions: OpenDialogOptions = { properties: ['openDirectory'] }
    const result = win
      ? await dialog.showOpenDialog(win, dialogOptions)
      : await dialog.showOpenDialog(dialogOptions)
    if (result.canceled || result.filePaths.length === 0) return null
    return result.filePaths[0]
  })

  // 外部链接（仅允许 http / https）
  ipcMain.handle('shell:openExternal', (_, url: string) => {
    if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
      shell.openExternal(url)
    }
  })

  // 全局老板键
  ipcMain.handle('bossKey:getConfig', () => {
    return getBossKeyStatus()
  })

  ipcMain.handle('bossKey:saveConfig', (_, patch: Partial<BossKeyConfig>) => {
    return saveBossKeyConfig(patch)
  })

  ipcMain.handle('bossKey:setSuspended', (_, suspended: boolean) => {
    setBossKeySuspended(suspended)
  })

  // MPV 延时控节奏
  ipcMain.handle('mpvPace:getStatus', () => {
    return getMpvPaceStatus()
  })

  ipcMain.handle('mpvPace:saveConfig', (_, patch: Partial<MpvPaceConfig>) => {
    return saveMpvPaceConfig(patch)
  })

  ipcMain.handle('mpvPace:detectMpv', () => {
    return detectMpvPath(true)
  })

  ipcMain.handle('mpvPace:toggleCooldown', () => {
    return toggleCooldown()
  })

  ipcMain.handle('mpvPace:setShortcutSuspended', (_, suspended: boolean) => {
    setMpvPaceShortcutSuspended(suspended)
  })

  // 卡片悬停雪碧图预览
  ipcMain.handle('preview:getSprite', (_, videoId: number) => {
    return getPreviewSpriteInfo(videoId)
  })

  ipcMain.handle('preview:ensureSprite', (_, videoId: number) => {
    return ensurePreviewSprite(videoId)
  })

  ipcMain.handle('preview:generateAll', () => {
    return startBatchPreviewGeneration()
  })

  ipcMain.handle('preview:stopBatch', () => {
    return stopBatchPreviewGeneration()
  })

  ipcMain.handle('preview:getBatchProgress', () => {
    return getPreviewBatchProgress()
  })

  ipcMain.handle('preview:getCacheStats', () => {
    return getPreviewCacheStats()
  })

  ipcMain.handle('preview:clearCache', () => {
    return clearPreviewCache()
  })

  // 动态同步 Windows 原生标题栏按钮颜色（适配浅色/深色/壁纸）
  ipcMain.handle('window:setTitleBarTheme', (event, isDark: boolean) => {
    if (process.platform !== 'win32') return
    const win = BrowserWindow.fromWebContents(event.sender)
    if (win && !win.isDestroyed()) {
      win.setTitleBarOverlay({
        color: '#00000000',
        symbolColor: isDark ? '#f3f4f6' : '#374151',
        height: 36
      })
    }
  })

  // 通用设置（含批量读取，消除前端启动期串行 IPC 瀑布）
  ipcMain.handle('settings:get', (_, key: string) => {
    return getSetting(key)
  })

  ipcMain.handle('settings:getBatch', (_, keys: string[]) => {
    return getSettingsBatch(Array.isArray(keys) ? keys : [])
  })

  ipcMain.handle('settings:set', (_, key: string, value: string) => {
    setSetting(key, value)
    if (key === 'ai_prompt_mode') {
      setPromptMode(value as AiPromptMode)
    } else if (key === 'ai_use_proxy') {
      setAiUseProxy(value === 'true')
    }
  })
}
