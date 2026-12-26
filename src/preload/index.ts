import { contextBridge, ipcRenderer } from 'electron'
import type {
  VideoFilters,
  Video,
  ScanResult,
  CrawlResult,
  VideoInfo,
  ProxyConfig,
  TagWithCount,
  WorkflowSnapshot,
  EnqueueOptions,
  EnqueueWorkflowResult,
  LocalSubtitleStatus,
  WorkflowGeneralConfig,
  YiMuConfig,
  YiMuCapabilities,
  BossKeyConfig,
  MpvPaceConfig,
  MpvPaceStatus,
  PreviewSpriteInfo,
  PreviewBatchProgress,
  PlayHistoryItem,
  AiPromptMode,
  AiTestResult,
  RankingConfig,
  RankingSyncStatus,
  RankingAvailablePeriods,
  DailyRankingReport,
  WeeklyRankingReport,
  RealtimeRankingReport,
  VaultConfig,
  VaultStats,
  VaultBatchProgress,
  VaultOperationResult,
  VaultRecoverResult,
  DeleteVideoOptions
} from '../shared/types'

const api = {
  // 视频 CRUD
  listVideos: (filters: VideoFilters): Promise<Video[]> => ipcRenderer.invoke('video:list', filters),
  getVideo: (id: number): Promise<Video> => ipcRenderer.invoke('video:get', id),
  createVideo: (data: any): Promise<Video> => ipcRenderer.invoke('video:create', data),
  updateVideo: (id: number, data: any): Promise<Video> => ipcRenderer.invoke('video:update', id, data),
  deleteVideo: (id: number, options?: DeleteVideoOptions): Promise<void> =>
    ipcRenderer.invoke('video:delete', id, options),
  randomVideo: (): Promise<Video | null> => ipcRenderer.invoke('video:random'),

  // 标签 & 分类统计
  listTagsWithCount: (): Promise<TagWithCount[]> => ipcRenderer.invoke('tag:listWithCount'),
  getCategoryCounts: (): Promise<Record<string, number>> => ipcRenderer.invoke('video:categoryCounts'),

  // 爬虫
  fetchAv: (code: string): Promise<{ success: boolean; data?: CrawlResult; error?: string }> =>
    ipcRenderer.invoke('crawler:fetchAv', code),
  fetchFc2: (code: string): Promise<{ success: boolean; data?: CrawlResult; error?: string }> =>
    ipcRenderer.invoke('crawler:fetchFc2', code),
  fetchJavbus: (code: string): Promise<{ success: boolean; data?: CrawlResult; error?: string }> =>
    ipcRenderer.invoke('crawler:fetchJavbus', code),
  fetchFromUrl: (url: string): Promise<{ success: boolean; data?: CrawlResult; error?: string }> =>
    ipcRenderer.invoke('crawler:fetchFromUrl', url),
  uploadImage: (videoId: number, filePath: string): Promise<{ success: boolean; path?: string; error?: string }> =>
    ipcRenderer.invoke('crawler:uploadImage', videoId, filePath),
  deleteSampleImage: (videoId: number, localPath: string): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('crawler:deleteSampleImage', videoId, localPath),
  reCrawlAll: (videoIds?: number[]): Promise<{ success: number; failed: number; skipped: number }> =>
    ipcRenderer.invoke('crawler:reCrawlAll', videoIds),
  downloadImages: (
    videoId: number,
    coverUrl: string,
    sampleUrls: string[]
  ): Promise<{ success: boolean; data?: any; error?: string }> =>
    ipcRenderer.invoke('crawler:downloadImages', videoId, coverUrl, sampleUrls),

  // 文件扫描
  scanFolder: (folderPath: string): Promise<ScanResult[]> =>
    ipcRenderer.invoke('scanner:scanFolder', folderPath),
  parseCode: (filename: string): Promise<string | null> =>
    ipcRenderer.invoke('scanner:parseCode', filename),

  // 播放
  play: (filePath: string): Promise<void> => ipcRenderer.invoke('player:play', filePath),
  randomPlay: (filters?: VideoFilters): Promise<Video | null> => ipcRenderer.invoke('player:randomPlay', filters),

  // 视频信息
  probeVideo: (filePath: string): Promise<{ success: boolean; data?: VideoInfo; error?: string }> =>
    ipcRenderer.invoke('ffprobe:probe', filePath),

  // 设置
  getProxy: (): Promise<ProxyConfig> => ipcRenderer.invoke('settings:getProxy'),
  setProxy: (config: ProxyConfig): Promise<void> => ipcRenderer.invoke('settings:setProxy', config),
  getApiKey: (): Promise<string> => ipcRenderer.invoke('settings:getApiKey'),
  setApiKey: (key: string): Promise<void> => ipcRenderer.invoke('settings:setApiKey', key),
  getApiBase: (): Promise<string> => ipcRenderer.invoke('settings:getApiBase'),
  setApiBase: (base: string): Promise<void> => ipcRenderer.invoke('settings:setApiBase', base),
  getModel: (): Promise<string> => ipcRenderer.invoke('settings:getModel'),
  setModel: (model: string): Promise<void> => ipcRenderer.invoke('settings:setModel', model),
  testAiTranslation: (override?: {
    apiKey?: string
    apiBase?: string
    modelName?: string
    promptMode?: AiPromptMode
    useProxy?: boolean
  }): Promise<AiTestResult> => ipcRenderer.invoke('settings:testAiTranslation', override),

  // 文件对话框
  openFileDialog: (forImages?: boolean): Promise<string | null> => ipcRenderer.invoke('dialog:openFile', { forImages }),
  openFolderDialog: (): Promise<string | null> => ipcRenderer.invoke('dialog:openFolder'),

  // 外部链接
  openExternal: (url: string): Promise<void> => ipcRenderer.invoke('shell:openExternal', url),

  // 通用设置
  getSetting: (key: string): Promise<string | null> => ipcRenderer.invoke('settings:get', key),
  setSetting: (key: string, value: string): Promise<void> => ipcRenderer.invoke('settings:set', key, value),

  // 可执行文件选择器
  openExecutableDialog: (filters?: { name: string; extensions: string[] }[]): Promise<string | null> =>
    ipcRenderer.invoke('dialog:openExecutable', filters),

  // 喰译后台字幕队列
  getWorkflowSnapshot: (): Promise<WorkflowSnapshot> => ipcRenderer.invoke('workflow:getSnapshot'),
  enqueueWorkflow: (videoIds: number[], options?: EnqueueOptions): Promise<EnqueueWorkflowResult> =>
    ipcRenderer.invoke('workflow:enqueue', videoIds, options),
  checkSubtitle: (filePath: string): Promise<LocalSubtitleStatus> =>
    ipcRenderer.invoke('workflow:checkSubtitle', filePath),
  pauseWorkflow: (): Promise<WorkflowSnapshot> => ipcRenderer.invoke('workflow:pause'),
  resumeWorkflow: (): Promise<WorkflowSnapshot> => ipcRenderer.invoke('workflow:resume'),
  cancelWorkflowTask: (taskId: number): Promise<WorkflowSnapshot> => ipcRenderer.invoke('workflow:cancel', taskId),
  retryWorkflowTask: (taskId: number): Promise<WorkflowSnapshot> => ipcRenderer.invoke('workflow:retry', taskId),
  clearFinishedWorkflowTasks: (): Promise<WorkflowSnapshot> => ipcRenderer.invoke('workflow:clearFinished'),
  clearWorkflowLogs: (): Promise<WorkflowSnapshot> => ipcRenderer.invoke('workflow:clearLogs'),
  onWorkflowUpdated: (callback: (snapshot: WorkflowSnapshot) => void): (() => void) => {
    const listener = (_: Electron.IpcRendererEvent, snapshot: WorkflowSnapshot) => callback(snapshot)
    ipcRenderer.on('workflow:updated', listener)
    return () => ipcRenderer.removeListener('workflow:updated', listener)
  },
  onWorkflowVideoUpdated: (callback: (videoId: number) => void): (() => void) => {
    const listener = (_: Electron.IpcRendererEvent, videoId: number) => callback(videoId)
    ipcRenderer.on('workflow:videoUpdated', listener)
    return () => ipcRenderer.removeListener('workflow:videoUpdated', listener)
  },

  // 工作流独立配置
  getWorkflowGeneralConfig: (): Promise<WorkflowGeneralConfig> => ipcRenderer.invoke('workflow:getGeneralConfig'),
  saveWorkflowGeneralConfig: (patch: Partial<WorkflowGeneralConfig>): Promise<WorkflowGeneralConfig> =>
    ipcRenderer.invoke('workflow:saveGeneralConfig', patch),
  getYiMuConfig: (): Promise<YiMuConfig> => ipcRenderer.invoke('workflow:getYiMuConfig'),
  saveYiMuConfig: (patch: Partial<YiMuConfig>): Promise<YiMuConfig> =>
    ipcRenderer.invoke('workflow:saveYiMuConfig', patch),
  probeYiMu: (dirOverride?: string, pythonOverride?: string): Promise<YiMuCapabilities> =>
    ipcRenderer.invoke('workflow:probeYiMu', dirOverride, pythonOverride),

  // 全局老板键
  getBossKeyConfig: (): Promise<{ config: BossKeyConfig; registered: boolean }> =>
    ipcRenderer.invoke('bossKey:getConfig'),
  saveBossKeyConfig: (
    patch: Partial<BossKeyConfig>
  ): Promise<{ config: BossKeyConfig; registered: boolean; error?: string }> =>
    ipcRenderer.invoke('bossKey:saveConfig', patch),
  setBossKeySuspended: (suspended: boolean): Promise<void> =>
    ipcRenderer.invoke('bossKey:setSuspended', suspended),

  // MPV 延时控节奏
  getMpvPaceStatus: (): Promise<MpvPaceStatus> =>
    ipcRenderer.invoke('mpvPace:getStatus'),
  saveMpvPaceConfig: (
    patch: Partial<MpvPaceConfig>
  ): Promise<{ status: MpvPaceStatus; error?: string }> =>
    ipcRenderer.invoke('mpvPace:saveConfig', patch),
  detectMpvPath: (): Promise<string> =>
    ipcRenderer.invoke('mpvPace:detectMpv'),
  toggleMpvCooldown: (): Promise<boolean> =>
    ipcRenderer.invoke('mpvPace:toggleCooldown'),
  setMpvPaceShortcutSuspended: (suspended: boolean): Promise<void> =>
    ipcRenderer.invoke('mpvPace:setShortcutSuspended', suspended),
  onMpvPaceStatusChanged: (callback: (status: MpvPaceStatus) => void): (() => void) => {
    const listener = (_: Electron.IpcRendererEvent, status: MpvPaceStatus) => callback(status)
    ipcRenderer.on('mpvPace:statusChanged', listener)
    return () => ipcRenderer.removeListener('mpvPace:statusChanged', listener)
  },

  // 卡片悬停雪碧图预览
  getPreviewSprite: (videoId: number): Promise<PreviewSpriteInfo> =>
    ipcRenderer.invoke('preview:getSprite', videoId),
  ensurePreviewSprite: (videoId: number): Promise<PreviewSpriteInfo> =>
    ipcRenderer.invoke('preview:ensureSprite', videoId),
  startBatchPreview: (): Promise<PreviewBatchProgress> =>
    ipcRenderer.invoke('preview:generateAll'),
  stopBatchPreview: (): Promise<PreviewBatchProgress> =>
    ipcRenderer.invoke('preview:stopBatch'),
  getPreviewBatchProgress: (): Promise<PreviewBatchProgress> =>
    ipcRenderer.invoke('preview:getBatchProgress'),
  getPreviewCacheStats: (): Promise<{ count: number; totalBytes: number }> =>
    ipcRenderer.invoke('preview:getCacheStats'),
  clearPreviewCache: (): Promise<{ deleted: number; freedBytes: number }> =>
    ipcRenderer.invoke('preview:clearCache'),
  onPreviewBatchProgress: (callback: (progress: PreviewBatchProgress) => void): (() => void) => {
    const listener = (_: Electron.IpcRendererEvent, progress: PreviewBatchProgress) => callback(progress)
    ipcRenderer.on('preview:batchProgress', listener)
    return () => ipcRenderer.removeListener('preview:batchProgress', listener)
  },

  // 观看记录
  listPlayHistory: (limit?: number): Promise<PlayHistoryItem[]> =>
    ipcRenderer.invoke('history:list', limit),
  listTopPlayedVideos: (limit?: number): Promise<PlayHistoryItem[]> =>
    ipcRenderer.invoke('history:topPlayed', limit),
  deletePlayHistoryItem: (historyId: number): Promise<void> =>
    ipcRenderer.invoke('history:deleteItem', historyId),
  clearPlayHistory: (): Promise<void> =>
    ipcRenderer.invoke('history:clear'),

  // 窗口标题栏主题色同步
  setTitleBarTheme: (isDark: boolean): Promise<void> =>
    ipcRenderer.invoke('window:setTitleBarTheme', isDark),

  // FANZA 榜单模块
  getRankingStatus: (): Promise<RankingSyncStatus> =>
    ipcRenderer.invoke('ranking:getStatus'),
  saveRankingConfig: (patch: Partial<RankingConfig>): Promise<RankingSyncStatus> =>
    ipcRenderer.invoke('ranking:saveConfig', patch),
  syncRankingNow: (
    force?: boolean
  ): Promise<{ result: { success: boolean; skipped?: boolean; message: string }; status: RankingSyncStatus }> =>
    ipcRenderer.invoke('ranking:syncNow', force),
  crawlRankingNow: (): Promise<{
    result: { success: boolean; skipped?: boolean; message: string }
    status: RankingSyncStatus
  }> => ipcRenderer.invoke('ranking:crawlNow'),
  getRankingPeriods: (): Promise<RankingAvailablePeriods> =>
    ipcRenderer.invoke('ranking:getAvailablePeriods'),
  getDailyRanking: (dateStr: string): Promise<DailyRankingReport> =>
    ipcRenderer.invoke('ranking:getDaily', dateStr),
  getWeeklyRanking: (weekKey: string): Promise<WeeklyRankingReport> =>
    ipcRenderer.invoke('ranking:getWeekly', weekKey),
  getRealtimeRanking: (options?: { skipCrawl?: boolean }): Promise<RealtimeRankingReport> =>
    ipcRenderer.invoke('ranking:getRealtime', options),
  onRankingUpdated: (callback: (status: RankingSyncStatus) => void): (() => void) => {
    const listener = (_: Electron.IpcRendererEvent, status: RankingSyncStatus) => callback(status)
    ipcRenderer.on('ranking:updated', listener)
    return () => ipcRenderer.removeListener('ranking:updated', listener)
  },

  // 媒体保险库（伪装加密与防删）
  getVaultConfig: (): Promise<VaultConfig> => ipcRenderer.invoke('vault:getConfig'),
  saveVaultConfig: (patch: Partial<VaultConfig>): Promise<VaultConfig> =>
    ipcRenderer.invoke('vault:saveConfig', patch),
  getVaultStats: (): Promise<VaultStats> => ipcRenderer.invoke('vault:getStats'),
  getVaultBatchProgress: (): Promise<VaultBatchProgress> =>
    ipcRenderer.invoke('vault:getBatchProgress'),
  encryptVideo: (videoId: number): Promise<VaultOperationResult> =>
    ipcRenderer.invoke('vault:encryptVideo', videoId),
  decryptVideo: (videoId: number, targetDir?: string): Promise<VaultOperationResult> =>
    ipcRenderer.invoke('vault:decryptVideo', videoId, targetDir),
  encryptAllVideos: (): Promise<VaultBatchProgress> => ipcRenderer.invoke('vault:encryptAll'),
  decryptAllVideos: (targetDir?: string): Promise<VaultBatchProgress> =>
    ipcRenderer.invoke('vault:decryptAll', targetDir),
  recoverVaultFromDir: (vaultRootDir: string, outputDir: string): Promise<VaultRecoverResult> =>
    ipcRenderer.invoke('vault:recoverFromDir', vaultRootDir, outputDir),
  onVaultBatchProgress: (callback: (progress: VaultBatchProgress) => void): (() => void) => {
    const listener = (_: Electron.IpcRendererEvent, progress: VaultBatchProgress) => callback(progress)
    ipcRenderer.on('vault:batchProgress', listener)
    return () => ipcRenderer.removeListener('vault:batchProgress', listener)
  }
}

contextBridge.exposeInMainWorld('api', api)
