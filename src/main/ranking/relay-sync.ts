import { httpGetBuffer, httpGetJson } from '../utils/http'
import { createHash } from 'crypto'
import { gunzipSync } from 'zlib'
import { getRankingConfig, getPersistedRankingState, updatePersistedRankingState } from './ranking-config'
import {
  getRankingDbStats,
  mergeRelayPackage,
  needsMakerIdRelayBackfill,
  type RelayPackageData
} from '../database/ranking-db'

interface RelayManifest {
  generated_at: string
  format_version?: number
  snapshot_count?: number
  works_count?: number
  window_start_utc?: string
  window_end_utc?: string
  file: string
  size_bytes?: number
  sha256: string
  translations?: {
    titles?: number
    genres?: number
    actresses?: number
  }
}

export interface RelaySyncResult {
  success: boolean
  skipped?: boolean
  addedSnapshots?: number
  upsertedWorks?: number
  addedTranslations?: number
  removedBadTranslations?: number
  message: string
}

/** 从中转服务器拉取 manifest 并按需下载解压合并（强制直连，不走代理） */
export async function syncFromRelayServer(force = false): Promise<RelaySyncResult> {
  const cfg = getRankingConfig()
  const baseUrl = cfg.relayUrl.replace(/\/+$/, '')
  const token = cfg.relayToken
  const nowIso = new Date().toISOString()

  if (!baseUrl) {
    const msg = '未配置中转服务器地址'
    updatePersistedRankingState({ lastSyncAt: nowIso, lastSyncOk: false, lastSyncMessage: msg })
    return { success: false, message: msg }
  }

  const headers: Record<string, string> = {}
  if (token) headers['X-Sync-Token'] = token

  try {
    // 1. 拉取 manifest.json（直连，proxy: false）
    const manifestRes = await httpGetJson<RelayManifest>(`${baseUrl}/manifest.json`, {
      headers,
      timeoutMs: 15000,
      proxy: false
    })

    const manifest = manifestRes.data
    if (!manifest || !manifest.generated_at || !manifest.sha256 || !manifest.file) {
      throw new Error('manifest.json 响应格式异常')
    }

    const prevState = getPersistedRankingState()
    const stats = getRankingDbStats()
    const needMakerBackfill = needsMakerIdRelayBackfill()

    // 比对 generated_at 和 sha256，若未变化且本地已有数据且无需回填 maker_id 则跳过下载
    if (
      !force &&
      !needMakerBackfill &&
      stats.totalSnapshots > 0 &&
      prevState.lastManifestGeneratedAt === manifest.generated_at &&
      prevState.lastManifestSha256 === manifest.sha256
    ) {
      const msg = `已是最新（${manifest.generated_at}），无需重复下载`
      updatePersistedRankingState({
        lastSyncAt: nowIso,
        lastSyncOk: true,
        lastSyncMessage: msg
      })
      return { success: true, skipped: true, message: msg }
    }

    // 2. 下载 latest.json.gz
    const filePath = manifest.file.startsWith('/') ? manifest.file : `/${manifest.file}`
    const gzRes = await httpGetBuffer(`${baseUrl}${filePath}`, {
      headers,
      timeoutMs: 60000,
      proxy: false
    })

    const buf = gzRes.data

    // 3. 校验 sha256
    const actualSha = createHash('sha256').update(buf).digest('hex')
    if (actualSha.toLowerCase() !== manifest.sha256.toLowerCase()) {
      throw new Error(`数据包 SHA256 校验失败（期望 ${manifest.sha256.slice(0, 12)}，实际 ${actualSha.slice(0, 12)}）`)
    }

    // 4. 解压并解析 JSON
    const jsonText = gunzipSync(buf).toString('utf8')
    const pkg = JSON.parse(jsonText) as RelayPackageData
    if (!pkg || !Array.isArray(pkg.snapshots) || typeof pkg.works !== 'object') {
      throw new Error('数据包内容结构无效')
    }

    // 5. 合并入库
    const merged = mergeRelayPackage(pkg)
    const msg = `同步成功：新增 ${merged.addedSnapshots} 期（跳过 ${merged.skippedSnapshots} 期），更新 ${merged.upsertedWorks} 部作品，清理坏译文 ${merged.removedBadTranslations} 行`
    updatePersistedRankingState({
      lastSyncAt: nowIso,
      lastSyncOk: true,
      lastSyncMessage: msg,
      lastManifestGeneratedAt: manifest.generated_at,
      lastManifestSha256: manifest.sha256
    })

    console.log(`[榜单同步] ${msg}`)
    return {
      success: true,
      skipped: false,
      addedSnapshots: merged.addedSnapshots,
      upsertedWorks: merged.upsertedWorks,
      addedTranslations: merged.addedTranslations,
      removedBadTranslations: merged.removedBadTranslations,
      message: msg
    }
  } catch (err: any) {
    const status = err?.response?.status
    const detail = status === 404 ? 'HTTP 404（请检查令牌是否正确）' : err?.message || String(err)
    const msg = `同步失败：${detail}`
    console.warn(`[榜单同步] ${msg}`)
    updatePersistedRankingState({
      lastSyncAt: nowIso,
      lastSyncOk: false,
      lastSyncMessage: msg
    })
    return { success: false, message: msg }
  }
}
