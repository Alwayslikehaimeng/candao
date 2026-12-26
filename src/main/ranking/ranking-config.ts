import { getSetting, setSetting } from '../database/schema'
import type { RankingConfig } from '../../shared/types'

const CONFIG_KEY = 'ranking_config'
const STATE_KEY = 'ranking_sync_state'

export const DEFAULT_RANKING_CONFIG: RankingConfig = {
  relayUrl: 'http://116.205.114.200:8787',
  relayToken: 'pCZxrparwPZwuvtzm4TUVBA-2dwXNURqs5CxisBaOcA',
  relaySyncEnabled: true,
  localCrawlEnabled: true
}

export interface PersistedRankingState {
  lastSyncAt: string | null
  lastSyncOk: boolean | null
  lastSyncMessage: string | null
  lastManifestGeneratedAt: string | null
  lastManifestSha256: string | null
  lastCrawlAt: string | null
  lastCrawlOk: boolean | null
  lastCrawlMessage: string | null
}

const DEFAULT_STATE: PersistedRankingState = {
  lastSyncAt: null,
  lastSyncOk: null,
  lastSyncMessage: null,
  lastManifestGeneratedAt: null,
  lastManifestSha256: null,
  lastCrawlAt: null,
  lastCrawlOk: null,
  lastCrawlMessage: null
}

export function getRankingConfig(): RankingConfig {
  const raw = getSetting(CONFIG_KEY)
  if (!raw) return { ...DEFAULT_RANKING_CONFIG }
  try {
    const parsed = JSON.parse(raw)
    return {
      relayUrl: typeof parsed.relayUrl === 'string' && parsed.relayUrl.trim()
        ? parsed.relayUrl.trim().replace(/\/+$/, '')
        : DEFAULT_RANKING_CONFIG.relayUrl,
      relayToken: typeof parsed.relayToken === 'string'
        ? parsed.relayToken.trim()
        : DEFAULT_RANKING_CONFIG.relayToken,
      relaySyncEnabled: typeof parsed.relaySyncEnabled === 'boolean'
        ? parsed.relaySyncEnabled
        : DEFAULT_RANKING_CONFIG.relaySyncEnabled,
      localCrawlEnabled: typeof parsed.localCrawlEnabled === 'boolean'
        ? parsed.localCrawlEnabled
        : DEFAULT_RANKING_CONFIG.localCrawlEnabled
    }
  } catch {
    return { ...DEFAULT_RANKING_CONFIG }
  }
}

export function saveRankingConfig(patch: Partial<RankingConfig>): RankingConfig {
  const current = getRankingConfig()
  const next: RankingConfig = {
    ...current,
    ...patch
  }
  next.relayUrl = (next.relayUrl || DEFAULT_RANKING_CONFIG.relayUrl).trim().replace(/\/+$/, '')
  next.relayToken = (next.relayToken ?? '').trim()
  setSetting(CONFIG_KEY, JSON.stringify(next))
  return next
}

export function getPersistedRankingState(): PersistedRankingState {
  const raw = getSetting(STATE_KEY)
  if (!raw) return { ...DEFAULT_STATE }
  try {
    return { ...DEFAULT_STATE, ...JSON.parse(raw) }
  } catch {
    return { ...DEFAULT_STATE }
  }
}

export function updatePersistedRankingState(patch: Partial<PersistedRankingState>): PersistedRankingState {
  const next: PersistedRankingState = {
    ...getPersistedRankingState(),
    ...patch
  }
  setSetting(STATE_KEY, JSON.stringify(next))
  return next
}
