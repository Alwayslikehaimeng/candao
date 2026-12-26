import type {
  Video,
  VideoFilters,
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
} from '../../shared/types'

interface ElectronAPI {
  listVideos: (filters: VideoFilters) => Promise<Video[]>
  getVideo: (id: number) => Promise<Video>
  createVideo: (data: any) => Promise<Video>
  updateVideo: (id: number, data: any) => Promise<Video>
  deleteVideo: (id: number, options?: DeleteVideoOptions) => Promise<void>
  randomVideo: () => Promise<Video | null>

  // 标签 & 分类统计
  listTagsWithCount: () => Promise<TagWithCount[]>
  getCategoryCounts: () => Promise<Record<string, number>>

  fetchAv: (code: string) => Promise<{ success: boolean; data?: CrawlResult; error?: string }>
  fetchFc2: (code: string) => Promise<{ success: boolean; data?: CrawlResult; error?: string }>
  fetchJavbus: (code: string) => Promise<{ success: boolean; data?: CrawlResult; error?: string }>
  fetchFromUrl: (url: string) => Promise<{ success: boolean; data?: CrawlResult; error?: string }>
  uploadImage: (videoId: number, filePath: string) => Promise<{ success: boolean; path?: string; error?: string }>
  deleteSampleImage: (videoId: number, localPath: string) => Promise<{ success: boolean; error?: string }>
  reCrawlAll: (videoIds?: number[]) => Promise<{ success: number; failed: number; skipped: number }>
  downloadImages: (videoId: number, coverUrl: string, sampleUrls: string[]) => Promise<{ success: boolean; data?: any; error?: string }>
  scanFolder: (folderPath: string) => Promise<ScanResult[]>
  parseCode: (filename: string) => Promise<string | null>
  play: (filePath: string) => Promise<void>
  randomPlay: (filters?: VideoFilters) => Promise<Video | null>
  probeVideo: (filePath: string) => Promise<{ success: boolean; data?: VideoInfo; error?: string }>
  getProxy: () => Promise<ProxyConfig>
  setProxy: (config: ProxyConfig) => Promise<void>
  getApiKey: () => Promise<string>
  setApiKey: (key: string) => Promise<void>
  getApiBase: () => Promise<string>
  setApiBase: (base: string) => Promise<void>
  getModel: () => Promise<string>
  setModel: (model: string) => Promise<void>
  testAiTranslation: (override?: {
    apiKey?: string
    apiBase?: string
    modelName?: string
    promptMode?: AiPromptMode
    useProxy?: boolean
  }) => Promise<AiTestResult>
  openFileDialog: (forImages?: boolean) => Promise<string | null>
  openFolderDialog: () => Promise<string | null>
  openExternal: (url: string) => Promise<void>
  getSetting: (key: string) => Promise<string | null>
  setSetting: (key: string, value: string) => Promise<void>
  openExecutableDialog: (filters?: { name: string; extensions: string[] }[]) => Promise<string | null>

  getWorkflowSnapshot: () => Promise<WorkflowSnapshot>
  enqueueWorkflow: (videoIds: number[], options?: EnqueueOptions) => Promise<EnqueueWorkflowResult>
  checkSubtitle: (filePath: string) => Promise<LocalSubtitleStatus>
  pauseWorkflow: () => Promise<WorkflowSnapshot>
  resumeWorkflow: () => Promise<WorkflowSnapshot>
  cancelWorkflowTask: (taskId: number) => Promise<WorkflowSnapshot>
  retryWorkflowTask: (taskId: number) => Promise<WorkflowSnapshot>
  clearFinishedWorkflowTasks: () => Promise<WorkflowSnapshot>
  clearWorkflowLogs: () => Promise<WorkflowSnapshot>
  onWorkflowUpdated: (callback: (snapshot: WorkflowSnapshot) => void) => () => void
  onWorkflowVideoUpdated: (callback: (videoId: number) => void) => () => void

  getWorkflowGeneralConfig: () => Promise<WorkflowGeneralConfig>
  saveWorkflowGeneralConfig: (patch: Partial<WorkflowGeneralConfig>) => Promise<WorkflowGeneralConfig>
  getYiMuConfig: () => Promise<YiMuConfig>
  saveYiMuConfig: (patch: Partial<YiMuConfig>) => Promise<YiMuConfig>
  probeYiMu: (dirOverride?: string, pythonOverride?: string) => Promise<YiMuCapabilities>

  getBossKeyConfig: () => Promise<{ config: BossKeyConfig; registered: boolean }>
  saveBossKeyConfig: (
    patch: Partial<BossKeyConfig>
  ) => Promise<{ config: BossKeyConfig; registered: boolean; error?: string }>
  setBossKeySuspended: (suspended: boolean) => Promise<void>

  getMpvPaceStatus: () => Promise<MpvPaceStatus>
  saveMpvPaceConfig: (
    patch: Partial<MpvPaceConfig>
  ) => Promise<{ status: MpvPaceStatus; error?: string }>
  detectMpvPath: () => Promise<string>
  toggleMpvCooldown: () => Promise<boolean>
  setMpvPaceShortcutSuspended: (suspended: boolean) => Promise<void>
  onMpvPaceStatusChanged: (callback: (status: MpvPaceStatus) => void) => () => void

  getPreviewSprite: (videoId: number) => Promise<PreviewSpriteInfo>
  ensurePreviewSprite: (videoId: number) => Promise<PreviewSpriteInfo>
  startBatchPreview: () => Promise<PreviewBatchProgress>
  stopBatchPreview: () => Promise<PreviewBatchProgress>
  getPreviewBatchProgress: () => Promise<PreviewBatchProgress>
  getPreviewCacheStats: () => Promise<{ count: number; totalBytes: number }>
  clearPreviewCache: () => Promise<{ deleted: number; freedBytes: number }>
  onPreviewBatchProgress: (callback: (progress: PreviewBatchProgress) => void) => () => void

  listPlayHistory: (limit?: number) => Promise<PlayHistoryItem[]>
  listTopPlayedVideos: (limit?: number) => Promise<PlayHistoryItem[]>
  deletePlayHistoryItem: (historyId: number) => Promise<void>
  clearPlayHistory: () => Promise<void>

  setTitleBarTheme: (isDark: boolean) => Promise<void>

  getRankingStatus: () => Promise<RankingSyncStatus>
  saveRankingConfig: (patch: Partial<RankingConfig>) => Promise<RankingSyncStatus>
  syncRankingNow: (
    force?: boolean
  ) => Promise<{ result: { success: boolean; skipped?: boolean; message: string }; status: RankingSyncStatus }>
  crawlRankingNow: () => Promise<{
    result: { success: boolean; skipped?: boolean; message: string }
    status: RankingSyncStatus
  }>
  getRankingPeriods: () => Promise<RankingAvailablePeriods>
  getDailyRanking: (dateStr: string) => Promise<DailyRankingReport>
  getWeeklyRanking: (weekKey: string) => Promise<WeeklyRankingReport>
  getRealtimeRanking: (options?: { skipCrawl?: boolean }) => Promise<RealtimeRankingReport>
  onRankingUpdated: (callback: (status: RankingSyncStatus) => void) => () => void

  getVaultConfig: () => Promise<VaultConfig>
  saveVaultConfig: (patch: Partial<VaultConfig>) => Promise<VaultConfig>
  getVaultStats: () => Promise<VaultStats>
  getVaultBatchProgress: () => Promise<VaultBatchProgress>
  encryptVideo: (videoId: number) => Promise<VaultOperationResult>
  decryptVideo: (videoId: number, targetDir?: string) => Promise<VaultOperationResult>
  encryptAllVideos: () => Promise<VaultBatchProgress>
  decryptAllVideos: (targetDir?: string) => Promise<VaultBatchProgress>
  recoverVaultFromDir: (vaultRootDir: string, outputDir: string) => Promise<VaultRecoverResult>
  onVaultBatchProgress: (callback: (progress: VaultBatchProgress) => void) => () => void
}

declare global {
  interface Window {
    api: ElectronAPI
  }
}
