// 视频分类
export type VideoCategory = 'av' | 'fc2' | 'other'

// 视频基础信息
export interface Video {
  id: number
  code: string
  category: VideoCategory
  title: string
  cover_path: string | null
  file_path: string
  duration: number | null
  resolution: string | null
  release_date: string | null
  maker: string | null
  director: string | null
  rating: number | null
  ratingCount: number | null
  description: string | null
  fanza_url: string | null
  series: string | null
  label: string | null
  video_type: string | null
  product_code: string | null
  source: string | null
  video_dmm_id: string | null
  file_size: number | null
  frame_rate: number | null
  play_count?: number | null
  last_played_at?: string | null
  created_at: string
  updated_at: string
  actors?: Actor[]
  tags?: Tag[]
  sample_images?: SampleImage[]
  is_encrypted?: boolean
  original_filename?: string | null
  vault_subtitle_count?: number
}

export interface Actor {
  id: number
  name: string
}

export interface Tag {
  id: number
  name: string
}

export interface TagWithCount {
  id: number
  name: string
  count: number
}

export interface SampleImage {
  id: number
  video_id: number
  url: string | null
  local_path: string | null
  sort_order: number
}

// 爬虫结果
export interface CrawlResult {
  title: string
  cover_url: string
  sample_image_urls: string[]
  release_date: string | null
  duration: number | null
  actors: string[]
  director: string | null
  maker: string | null
  series?: string | null
  label?: string | null
  video_type?: string | null
  product_code?: string | null
  tags: string[]
  rating: number | null
  ratingCount?: number | null
  description: string | null
  fanza_url?: string
  source?: 'FANZA' | 'FC2' | 'Caribbeancom' | 'video.dmm'
  translation_warning?: string
}

export type AiPromptMode = 'auto' | 'sakura' | 'general'

export interface AiTestResult {
  success: boolean
  mode: 'sakura' | 'general'
  translated?: string
  latencyMs: number
  error?: string
}

// 文件扫描结果
export interface ScanResult {
  file_path: string
  file_name: string
  code: string | null
  category: VideoCategory | null
}

// 视频技术信息（ffprobe）
export interface VideoInfo {
  duration: number
  resolution: string
  codec: string
  bitrate: number
  frame_rate: number
  file_size: number
}

// 代理配置
export interface ProxyConfig {
  enabled: boolean
  protocol: 'http' | 'socks5'
  host: string
  port: number
}

// 筛选条件
export interface VideoFilters {
  keyword?: string
  category?: VideoCategory
  actor?: string
  tag?: string
  minRating?: number
  maxRating?: number
  startDate?: string
  endDate?: string
  sortBy?: 'created_at' | 'release_date' | 'rating' | 'title' | 'duration' | 'series' | 'play_count' | 'last_played_at'
  sortOrder?: 'asc' | 'desc'
}

// 快捷番号查重 / 全库搜索结果
export type QuickSearchMatchType = 'exact_code' | 'prefix_code' | 'partial_code' | 'meta'

export interface QuickSearchItem {
  id: number
  code: string
  category: VideoCategory
  title: string
  cover_path: string | null
  duration: number | null
  release_date: string | null
  rating: number | null
  is_encrypted: boolean
  actors: string[]
  matchType: QuickSearchMatchType
}

export interface QuickSearchResponse {
  query: string
  parsedCode: string | null
  hasExactMatch: boolean
  totalMatches: number
  items: QuickSearchItem[]
}

// ==================== 喰译字幕后台队列类型 ====================

export type WorkflowOverallStatus = 'queued' | 'running' | 'paused' | 'done' | 'failed' | 'cancelled'
export type WorkflowStepStatus = 'pending' | 'running' | 'done' | 'failed'
export type WorkflowOnlineStatus = 'pending' | 'running' | 'hit' | 'missed' | 'skipped'
export type WorkflowSubtitleSource = 'xunlei' | 'yimu' | null
export type WorkflowStage =
  | 'searching'
  | 'transcribing'
  | 'merging'
  | 'analyzing'
  | 'translating'
  | 'checking'
  | 'fixing'
  | null

export interface WorkflowTask {
  id: number
  video_id: number
  video_code: string
  video_title: string
  file_path: string
  cover_path: string | null
  subtitle_status: WorkflowStepStatus
  online_status: WorkflowOnlineStatus
  subtitle_source: WorkflowSubtitleSource
  overall_status: WorkflowOverallStatus
  current_stage: WorkflowStage
  progress: number
  status_message: string | null
  error_message: string | null
  created_at: string
  updated_at: string
}

export interface WorkflowSnapshot {
  paused: boolean
  activeTaskId: number | null
  tasks: WorkflowTask[]
  logs: string[]
}

export interface EnqueueOptions {
  forceYiMu?: boolean
}

export interface EnqueueWorkflowResult {
  snapshot: WorkflowSnapshot
  enqueuedCount: number
  skippedExistingCount: number
}

export interface LocalSubtitleStatus {
  exists: boolean
  path: string
  size: number
}

export interface WorkflowGeneralConfig {
  yimu_dir: string
  yimu_python_path: string
  default_check_subtitle: boolean
  close_to_tray_when_busy: boolean
  enable_xunlei_precheck: boolean
}

export type WhisperJavPreset = 'ensemble_max' | 'anime_single' | 'fidelity_single'

export interface YiMuConfig {
  analysis_api_key: string
  analysis_base_url: string
  analysis_model: string
  analysis_extra_headers: string
  analysis_extra_body: string
  translation_api_key: string
  translation_base_url: string
  translation_model: string
  translation_extra_headers: string
  translation_extra_body: string
  source_language: string
  target_language: string
  batch_size: number
  parallel_batches: number
  context_window: number
  enable_content_analysis: boolean
  sakura_mode: 'auto' | 'on' | 'off'
  ollama_auto_manage: boolean
  ollama_idle_timeout: number
  ollama_exe: string
  whisper_model: string
  whisper_device: string
  whisper_engine: 'whisperjav' | 'auto' | 'cli' | 'py'
  whisperjav_exe?: string
  whisperjav_preset?: WhisperJavPreset
  whisperjav_use_cache?: boolean
  whisperjav_cache_dir?: string
  whisperjav_temp_dir?: string
  whisper_language: string
  whisper_vad_filter: boolean
  whisper_vad_threshold: number
  whisper_min_silence_ms: number
  whisper_word_timestamps: boolean
  whisper_beam_size: number
  whisper_ff_mdx_kim2: boolean
  whisper_condition_on_prev: boolean
  whisper_prompt: string
  whisper_cli_exe: string
  whisper_cli_model_dir: string
  default_prompt: string
  translation_prompt: string
  custom_glossary: string
  // 流水线扩展项（同步写入 YiMu/config.json）
  merge_enabled: boolean
  merge_max_chars: number
  enable_auto_asr_correction: boolean
  export_mode: 'zh_only' | 'target_on_top' | 'source_on_top'
  min_chinese_chars: number
  min_duration: number
  dedup_min_overlap: number
  [key: string]: any
}

export interface YiMuCapabilities {
  whisperjav_available?: boolean
  whisperjav_exe?: string
  cli_available: boolean
  cli_exe: string
  cli_model_dir: string
  cli_models: string[]
  ffmpeg_available: boolean
  python_available: boolean
  cuda_available: boolean
  ollama_models: { name: string; size?: string }[]
  error?: string
}

// 全局老板键配置
export interface BossKeyConfig {
  enabled: boolean
  shortcut: string
  muteSystem: boolean
  minimizeForeground: boolean
}

// 悬停预览雪碧图
export interface PreviewSpriteInfo {
  exists: boolean
  path: string | null
  frames: number
  duration: number
}

export interface PreviewBatchProgress {
  running: boolean
  total: number
  done: number
  failed: number
  currentCode: string
}

// 观看记录条目
export interface PlayHistoryItem {
  history_id: number
  video_id: number
  played_at: string
  code: string
  category: VideoCategory
  title: string
  cover_path: string | null
  file_path: string
  duration: number | null
  rating: number | null
  play_count: number
}

// MPV 延时控节奏配置
export type MpvCooldownMode = 'blackout' | 'open_url' | 'overlay_only'

export interface MpvPaceConfig {
  enabled: boolean
  mpvPath: string
  cooldownEnabled: boolean
  cooldownShortcut: string
  cooldownSeconds: number
  cooldownBlackout: boolean
  cooldownMode: MpvCooldownMode
  cooldownUrl: string
  intervalEnabled: boolean
  intervalMode: 'fixed' | 'random'
  intervalFixedSeconds: number
  intervalMinSeconds: number
  intervalMaxSeconds: number
  intervalWarnSeconds: number
  intervalCooldownSeconds: number
  milestoneEnabled: boolean
  milestoneMinutes: number
}

export interface MpvPaceStatus {
  config: MpvPaceConfig
  detectedMpvPath: string
  shortcutRegistered: boolean
  connected: boolean
  isPaused: boolean
  inCooldown: boolean
  cooldownRemaining: number
  activePlaySeconds: number
  nextIntervalIn: number | null
}

// ==================== FANZA 榜单模块类型 ====================

export interface RankingConfig {
  relayUrl: string
  relayToken: string
  relaySyncEnabled: boolean
  localCrawlEnabled: boolean
}

export interface RankingSyncStatus {
  config: RankingConfig
  syncing: boolean
  crawling: boolean
  lastSyncAt: string | null
  lastSyncOk: boolean | null
  lastSyncMessage: string | null
  lastManifestGeneratedAt: string | null
  lastManifestSha256: string | null
  lastCrawlAt: string | null
  lastCrawlOk: boolean | null
  lastCrawlMessage: string | null
  totalSnapshots: number
  localSnapshots: number
  relaySnapshots: number
  windowStartUtc: string | null
  windowEndUtc: string | null
}

export interface RankingWorkView {
  id: string
  makerId: string | null
  displayCode: string
  title: string
  titleZh: string | null
  actresses: string[]
  actressesZh: string[]
  genres: string[]
  genresZh: string[]
  packageMedium: string
  packageLarge: string
  url: string
  exclusive: boolean
  releaseStatus: string
  libraryVideoId: number | null
}

export interface DailyOverallEntry {
  work: RankingWorkView
  bestRank: number
  firstRank: number
  latestRank: number | null
  trendLabel: string
  rankNotation: string
  wishlistLatest: number
  wishlistDelta: number
  reviewAvg: number | null
  reviewTotal: number | null
  priceEffective: number | null
  priceRegular: number | null
  saleName: string | null
  saleEndAt: string | null
  top40Count: number
}

export interface DailyRiserEntry {
  work: RankingWorkView
  firstRank: number | null // null 表示窗口首期未进前100（按101计）
  bestRank: number
  rise: number
  latestRank: number | null
  wishlistLatest: number
  wishlistDelta: number
}

export interface DailyNewTop40Entry {
  work: RankingWorkView
  firstTop40AtUtc: string
  firstTop40Rank: number
  bestRank: number
  latestRank: number | null
  wishlistLatest: number
  wishlistDelta: number
}

export interface DailyDroppedTop40Entry {
  work: RankingWorkView
  prevRank: number
  latestRank: number | null
  bestRank: number
  wishlistLatest: number
  wishlistDelta: number
}

export interface DailyRankingReport {
  date: string
  rangeStartUtc: string
  rangeEndUtc: string
  rangeLabel: string
  snapshotCount: number
  firstSnapshotUtc: string | null
  lastSnapshotUtc: string | null
  overall: DailyOverallEntry[]
  topRisers: DailyRiserEntry[]
  newTop40: DailyNewTop40Entry[]
  droppedTop40: DailyDroppedTop40Entry[]
}

export interface WeeklyRankingEntry {
  weekRank: number
  work: RankingWorkView
  score: number
  bestRank: number
  top10Count: number
  top40Count: number
  wishlistLatest: number
  wishlistDelta: number
  reviewAvg: number | null
  reviewTotal: number | null
  priceEffective: number | null
  priceRegular: number | null
  saleName: string | null
}

export interface WeeklyRankingReport {
  weekKey: string // 'recent7' 或 'YYYY-MM-DD'（周一日期）
  rangeStartUtc: string
  rangeEndUtc: string
  rangeLabel: string
  snapshotCount: number
  items: WeeklyRankingEntry[]
}

export interface RankingAvailablePeriods {
  dates: { date: string; snapshotCount: number }[]
  weeks: { key: string; label: string; snapshotCount: number }[]
}

export interface RealtimeRankingItem {
  rank: number
  work: RankingWorkView
  prevRank: number | null
  rankDelta: number | null // prevRank - rank：正数上升，负数下降，0 不变
  diffStatus: 'up' | 'down' | 'same' | 'new' | 'none'
  wishlist: number
  wishlistDelta: number | null
  reviewAvg: number | null
  reviewTotal: number | null
  priceEffective: number | null
  priceRegular: number | null
  saleName: string | null
  saleEndAt: string | null
}

export interface RealtimeRankingReport {
  windowEndUtc: string | null
  windowEndBjLabel: string
  fetchedAtUtc: string | null
  prevWindowEndUtc: string | null
  snapshotSource: 'local' | 'relay' | null
  isLive: boolean
  fallbackError: string | null
  refreshedAtIso: string
  items: RealtimeRankingItem[]
}

// ==================== 媒体保险库类型 ====================

export interface VaultConfig {
  enabled: boolean
  autoEncryptOnAdd: boolean
  vaultRootDir: string
  aclProtectEnabled: boolean
}

export interface VaultStats {
  totalVideos: number
  encryptedVideos: number
  plainVideos: number
  encryptedSubtitles: number
  ntfsSupported: boolean
  streamPort: number | null
}

export interface VaultBatchProgress {
  running: boolean
  action: 'encrypt' | 'decrypt' | null
  total: number
  done: number
  failed: number
  currentCode: string
  errors: string[]
}

export type DeleteVideoMode = 'db_only' | 'delete_files' | 'decrypt_restore'

export interface DeleteVideoOptions {
  mode?: DeleteVideoMode
  restoreDir?: string
}

export interface VaultOperationResult {
  success: boolean
  message?: string
  error?: string
  restoredPath?: string
  subtitleCount?: number
}

export interface VaultRecoverResult {
  success: boolean
  recoveredVideos: number
  recoveredSubtitles: number
  failed: number
  errors: string[]
}
