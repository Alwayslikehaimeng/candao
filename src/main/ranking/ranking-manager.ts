import { BrowserWindow } from 'electron'
import {
  getRankingConfig,
  saveRankingConfig,
  getPersistedRankingState,
  updatePersistedRankingState
} from './ranking-config'
import {
  crawlFanzaRealtimeRanking,
  fetchMakerContentIds,
  type LocalCrawlResult
} from './fanza-ranking-crawler'
import { syncFromRelayServer, type RelaySyncResult } from './relay-sync'
import { rankingTranslator } from './ranking-translator'
import {
  getRankingDbStats,
  getLatestRealtimeSnapshot,
  getWorkIdsMissingMakerId,
  updateWorkMakerIds
} from '../database/ranking-db'
import type { RankingConfig, RankingSyncStatus, RealtimeRankingReport } from '../../shared/types'

const RELAY_SYNC_INTERVAL_MS = 6 * 60 * 60 * 1000 // 6 小时
const MANUAL_REFRESH_DEBOUNCE_MS = 30 * 1000 // 两次手动刷新小于 30 秒直接复用最新数据

/** 计算距离下一个「整 10 分钟后第 1 分钟」（:01/:11/:21/:31/:41/:51）的毫秒数 */
function msUntilNextCrawlSlot(now = new Date()): number {
  const next = new Date(now.getTime())
  next.setSeconds(5, 0) // 对齐到 :x1:05，避开接口整点刷新瞬间
  const currentMin = now.getMinutes()
  const baseTen = Math.floor(currentMin / 10) * 10
  let targetMin = baseTen + 1
  if (currentMin > targetMin || (currentMin === targetMin && now.getSeconds() >= 5)) {
    targetMin += 10
  }
  if (targetMin >= 60) {
    next.setHours(next.getHours() + 1)
    next.setMinutes(targetMin - 60)
  } else {
    next.setMinutes(targetMin)
  }
  const delay = next.getTime() - now.getTime()
  return Math.max(10_000, delay)
}

class RankingManager {
  private crawlTimer: NodeJS.Timeout | null = null
  private syncTimer: NodeJS.Timeout | null = null
  private syncing = false
  private crawling = false
  private backfillingMakerIds = false
  private missingMakerIdNullCache = new Set<string>()
  private activeCrawlPromise: Promise<LocalCrawlResult> | null = null
  private lastLiveCrawlAt = 0
  private lastLiveOk = false
  private lastLiveError: string | null = null
  private stopped = false

  private initDelayTimer: NodeJS.Timeout | null = null

  init(): void {
    this.stopped = false
    rankingTranslator.setOnTranslated(() => this.broadcastUpdate())

    const cfg = getRankingConfig()
    console.log('[榜单模块] 初始化:', {
      relaySyncEnabled: cfg.relaySyncEnabled,
      localCrawlEnabled: cfg.localCrawlEnabled,
      relayUrl: cfg.relayUrl
    })

    // 延后 5 秒启动首次后台同步与抓取，避免冷启动期间与首屏渲染抢占主线程与磁盘 I/O
    if ((cfg.relaySyncEnabled && cfg.relayUrl.trim()) || cfg.localCrawlEnabled) {
      this.initDelayTimer = setTimeout(() => {
        this.initDelayTimer = null
        if (this.stopped) return
        const latest = getRankingConfig()
        if (latest.relaySyncEnabled && latest.relayUrl.trim()) {
          this.triggerRelaySync(false).catch(() => {})
          this.scheduleRelaySync()
        }
        if (latest.localCrawlEnabled) {
          this.triggerLocalCrawl().catch(() => {})
          this.scheduleNextLocalCrawl()
        }
      }, 5000)
    }
  }

  shutdown(): void {
    this.stopped = true
    if (this.initDelayTimer) {
      clearTimeout(this.initDelayTimer)
      this.initDelayTimer = null
    }
    if (this.crawlTimer) {
      clearTimeout(this.crawlTimer)
      this.crawlTimer = null
    }
    if (this.syncTimer) {
      clearInterval(this.syncTimer)
      this.syncTimer = null
    }
    rankingTranslator.stop()
    console.log('[榜单模块] 已停止后台调度')
  }

  isBackgroundEnabled(): boolean {
    const cfg = getRankingConfig()
    return cfg.localCrawlEnabled || cfg.relaySyncEnabled
  }

  private scheduleNextLocalCrawl(): void {
    if (this.crawlTimer) {
      clearTimeout(this.crawlTimer)
      this.crawlTimer = null
    }
    if (this.stopped) return
    const cfg = getRankingConfig()
    if (!cfg.localCrawlEnabled) return

    const delayMs = msUntilNextCrawlSlot()
    console.log(`[榜单模块] 下次自动抓取计划在 ${Math.round(delayMs / 1000)} 秒后`)
    this.crawlTimer = setTimeout(async () => {
      this.crawlTimer = null
      if (this.stopped) return
      const latestCfg = getRankingConfig()
      if (!latestCfg.localCrawlEnabled) return
      await this.triggerLocalCrawl().catch(() => {})
      this.scheduleNextLocalCrawl()
    }, delayMs)
  }

  private scheduleRelaySync(): void {
    if (this.syncTimer) {
      clearInterval(this.syncTimer)
      this.syncTimer = null
    }
    if (this.stopped) return
    const cfg = getRankingConfig()
    if (!cfg.relaySyncEnabled) return

    this.syncTimer = setInterval(() => {
      if (this.stopped) return
      const latestCfg = getRankingConfig()
      if (!latestCfg.relaySyncEnabled) return
      this.triggerRelaySync(false).catch(() => {})
    }, RELAY_SYNC_INTERVAL_MS)
  }

  updateConfig(patch: Partial<RankingConfig>): RankingSyncStatus {
    const prev = getRankingConfig()
    const next = saveRankingConfig(patch)

    // 根据开关变化动态启停定时器
    if (next.localCrawlEnabled) {
      if (!prev.localCrawlEnabled || !this.crawlTimer) {
        this.scheduleNextLocalCrawl()
      }
    } else if (this.crawlTimer) {
      clearTimeout(this.crawlTimer)
      this.crawlTimer = null
    }

    if (next.relaySyncEnabled) {
      if (!prev.relaySyncEnabled || !this.syncTimer) {
        this.scheduleRelaySync()
      }
    } else if (this.syncTimer) {
      clearInterval(this.syncTimer)
      this.syncTimer = null
    }

    this.broadcastUpdate()
    return this.getStatus()
  }

  async triggerRelaySync(force = false): Promise<RelaySyncResult> {
    if (this.syncing) {
      return { success: false, message: '中转同步正在进行中，请稍候' }
    }
    this.syncing = true
    this.broadcastUpdate()
    try {
      const res = await syncFromRelayServer(force)
      if (res.success) {
        this.scheduleMakerIdBackfill()
      }
      return res
    } finally {
      this.syncing = false
      this.broadcastUpdate()
    }
  }

  async triggerLocalCrawl(): Promise<LocalCrawlResult> {
    if (this.activeCrawlPromise) {
      return this.activeCrawlPromise
    }
    this.crawling = true
    this.broadcastUpdate()
    const nowIso = new Date().toISOString()

    const run = (async (): Promise<LocalCrawlResult> => {
      try {
        const res = await crawlFanzaRealtimeRanking()
        updatePersistedRankingState({
          lastCrawlAt: nowIso,
          lastCrawlOk: res.success,
          lastCrawlMessage: res.message
        })
        if (res.success) {
          this.lastLiveOk = true
          this.lastLiveError = null
          this.lastLiveCrawlAt = Date.now()
          if (!res.skipped) {
            console.log(`[FANZA榜单] ${res.message}`)
          }
          this.scheduleMakerIdBackfill(res.workIds)
        } else {
          this.lastLiveOk = false
          this.lastLiveError = res.message
          console.warn(`[FANZA榜单] ${res.message}`)
        }
        return res
      } catch (err: any) {
        const msg = `抓取异常：${err?.message || err}`
        this.lastLiveOk = false
        this.lastLiveError = msg
        console.warn(`[FANZA榜单] ${msg}`)
        updatePersistedRankingState({
          lastCrawlAt: nowIso,
          lastCrawlOk: false,
          lastCrawlMessage: msg
        })
        return { success: false, message: msg }
      } finally {
        this.crawling = false
        this.activeCrawlPromise = null
        this.broadcastUpdate()
      }
    })()

    this.activeCrawlPromise = run
    return run
  }

  /**
   * 实时榜单页专用：优先实时抓取一期（复用 triggerLocalCrawl，结果同步入库），
   * 30 秒内已成功抓过则直接复用最新数据；抓取失败时降级返回本地最新快照并标注原因。
   */
  async getRealtimeReport(options?: { skipCrawl?: boolean }): Promise<RealtimeRankingReport> {
    const skipCrawl = Boolean(options?.skipCrawl)
    let isLive = this.lastLiveOk
    let fallbackError: string | null = this.lastLiveError

    if (!skipCrawl) {
      const withinDebounce = this.lastLiveOk && Date.now() - this.lastLiveCrawlAt < MANUAL_REFRESH_DEBOUNCE_MS
      if (!withinDebounce) {
        const crawlRes = await this.triggerLocalCrawl()
        isLive = crawlRes.success
        fallbackError = crawlRes.success ? null : crawlRes.message
      } else {
        isLive = true
        fallbackError = null
      }
    }

    const { report, missing } = getLatestRealtimeSnapshot({ isLive, fallbackError })
    rankingTranslator.enqueueMissing(missing)
    return report
  }

  /** 异步补齐缺少 maker_id 的作品メーカー品番（不阻塞榜单渲染与抓取返回） */
  scheduleMakerIdBackfill(targetIds?: string[]): void {
    if (this.stopped || this.backfillingMakerIds) return
    this.backfillingMakerIds = true
    ;(async () => {
      try {
        const missingIds = getWorkIdsMissingMakerId(targetIds, 200).filter(
          (id) => !this.missingMakerIdNullCache.has(id)
        )
        if (missingIds.length === 0) return

        const fetched = await fetchMakerContentIds(missingIds)
        const updates: { id: string; makerId: string }[] = []
        for (const [id, makerId] of fetched.entries()) {
          if (makerId) {
            updates.push({ id, makerId })
          } else {
            this.missingMakerIdNullCache.add(id)
          }
        }
        if (updates.length > 0) {
          const count = updateWorkMakerIds(updates)
          if (count > 0) {
            console.log(`[FANZA榜单] 已异步补齐 ${count} 部作品的メーカー品番`)
            this.broadcastUpdate()
          }
        }
      } catch (err: any) {
        console.warn('[FANZA榜单] 异步补齐メーカー品番异常:', err?.message || err)
      } finally {
        this.backfillingMakerIds = false
      }
    })()
  }

  getStatus(): RankingSyncStatus {
    const config = getRankingConfig()
    const state = getPersistedRankingState()
    const stats = getRankingDbStats()
    return {
      config,
      syncing: this.syncing,
      crawling: this.crawling,
      lastSyncAt: state.lastSyncAt,
      lastSyncOk: state.lastSyncOk,
      lastSyncMessage: state.lastSyncMessage,
      lastManifestGeneratedAt: state.lastManifestGeneratedAt,
      lastManifestSha256: state.lastManifestSha256,
      lastCrawlAt: state.lastCrawlAt,
      lastCrawlOk: state.lastCrawlOk,
      lastCrawlMessage: state.lastCrawlMessage,
      totalSnapshots: stats.totalSnapshots,
      localSnapshots: stats.localSnapshots,
      relaySnapshots: stats.relaySnapshots,
      windowStartUtc: stats.windowStartUtc,
      windowEndUtc: stats.windowEndUtc
    }
  }

  broadcastUpdate(): void {
    const status = this.getStatus()
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send('ranking:updated', status)
      }
    }
  }
}

export const rankingManager = new RankingManager()
