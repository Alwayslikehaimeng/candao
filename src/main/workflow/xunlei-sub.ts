import { httpGetBuffer } from '../utils/http'
import { existsSync, mkdtempSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'fs'
import { basename, dirname, extname, join } from 'path'
import { tmpdir } from 'os'
import {
  attachAndEncryptSubtitle,
  computeVaultVideoXunleiCid,
  ensureVaultStreamStarted,
  getVaultRecord,
  issueVaultStreamForVideo
} from '../vault/vault-manager'
import { resolveEffectiveProxy } from '../utils/proxy'
import { computeXunleiCid, probeExactVideoDuration } from './video-probe'
import {
  cleanNameForSearch,
  evaluateAndCleanSubtitle,
  extractExactCode,
  prefilterCandidate,
  type XunleiRawItem
} from './subtitle-filter'
import {
  findAlassExecutable,
  syncSubtitleWithAlass,
  type SyncSubtitleFn
} from './subtitle-sync'

const XUNLEI_API = 'https://api-shoulei-ssl.xunlei.com/oracle/subtitle'
const MAX_DOWNLOAD_CANDIDATES = 8
const EARLY_STOP_PASS_COUNT = 3
const MAX_SYNC_ATTEMPTS = 2
const MAX_SYNC_DIFF_SEC = 180
const MAX_SUBTITLE_BYTES = 5 * 1024 * 1024
const API_TIMEOUT_MS = 8000
const DOWNLOAD_TIMEOUT_MS = 10000
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'

export type HttpGetFn = (url: string, timeoutMs: number, signal?: AbortSignal) => Promise<Buffer>

export type XunleiPrecheckResult =
  | {
      hit: true
      outputPath: string
      matchType: 'cid' | 'name'
      durDiffSec: number | null
      syncShiftSec?: number | null
      cueCount: number
      removedAdCount: number
      convertedTraditional: boolean
      summary: string
    }
  | {
      hit: false
      reason: string
    }

function getTargetSrtPath(videoFilePath: string): string {
  const dir = dirname(videoFilePath)
  const stem = basename(videoFilePath, extname(videoFilePath))
  return join(dir, `${stem}.srt`)
}

function isAbortError(err: any, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true
  return err?.code === 'ERR_CANCELED' || err?.name === 'AbortError' || err?.name === 'CanceledError'
}

/**
 * 迅雷国内直连优先；仅在直连网络异常且未中止时，单次回退至系统/用户代理。
 */
export async function httpGetWithDirectFallback(
  url: string,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<Buffer> {
  const baseOpts = {
    timeoutMs,
    maxBytes: MAX_SUBTITLE_BYTES,
    signal,
    headers: {
      'User-Agent': UA,
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
      Accept: '*/*'
    }
  }

  try {
    const resp = await httpGetBuffer(url, { ...baseOpts, proxy: false })
    return resp.data
  } catch (directErr: any) {
    if (isAbortError(directErr, signal)) throw directErr
    const proxy = await resolveEffectiveProxy()
    if (!proxy) throw directErr
    const resp = await httpGetBuffer(url, { ...baseOpts, proxy })
    return resp.data
  }
}

function parseXunleiResponse(raw: Buffer, matchType: 'cid' | 'name'): XunleiRawItem[] {
  const data = JSON.parse(raw.toString('utf-8'))
  const list = Array.isArray(data?.data) ? data.data : []
  const items: XunleiRawItem[] = []
  for (const it of list) {
    const url = typeof it?.url === 'string' ? it.url.trim() : ''
    if (!url || (!url.startsWith('http://') && !url.startsWith('https://'))) continue
    let ext = String(it?.ext || 'srt').toLowerCase()
    if (ext === 'ssa') ext = 'ass'
    if (ext !== 'srt' && ext !== 'ass') continue
    const rawDur = Number(it?.duration || 0)
    const langs = Array.isArray(it?.languages) ? it.languages.map(String) : []
    items.push({
      cid: String(it?.cid || url),
      url,
      ext: ext as 'srt' | 'ass',
      name: String(it?.name || '').trim(),
      durationSec: rawDur > 0 ? rawDur / 1000 : null,
      languages: langs,
      matchType
    })
  }
  return items
}

export async function runXunleiSubtitlePrecheck(
  video: { id?: number; code: string; file_path: string; is_encrypted?: boolean; original_filename?: string | null },
  options?: {
    signal?: AbortSignal
    onLog?: (line: string) => void
    httpGet?: HttpGetFn
    syncSubtitle?: SyncSubtitleFn
    extraFfprobeDirs?: string[]
  }
): Promise<XunleiPrecheckResult> {
  const signal = options?.signal
  const onLog = options?.onLog
  const httpGet: HttpGetFn = options?.httpGet || httpGetWithDirectFallback
  const syncEnabled = Boolean(options?.syncSubtitle || findAlassExecutable(options?.extraFfprobeDirs))
  const syncSubtitle: SyncSubtitleFn = options?.syncSubtitle || syncSubtitleWithAlass

  if (!existsSync(video.file_path)) {
    return { hit: false, reason: '视频文件不存在' }
  }
  if (signal?.aborted) {
    return { hit: false, reason: '已取消' }
  }

  const vaultRec = video.id ? getVaultRecord(video.id) : null
  const filename = vaultRec ? vaultRec.original_filename : basename(video.file_path)
  const parsedCode = extractExactCode(video.code) || extractExactCode(filename)
  const queryName = parsedCode ? parsedCode.raw : cleanNameForSearch(video.code || filename)

  // 并行计算 60KB 抽样 CID 与物理精确浮点时长（加密视频自动内存解密采样并通过本地流探测）
  if (vaultRec && video.id) {
    await ensureVaultStreamStarted().catch(() => {})
  }
  const probeTarget =
    vaultRec && video.id
      ? issueVaultStreamForVideo(video.id)?.videoUrl || video.file_path
      : video.file_path
  const [cid, videoDurationSec] = await Promise.all([
    vaultRec && video.id ? Promise.resolve(computeVaultVideoXunleiCid(video.id)) : computeXunleiCid(video.file_path),
    probeExactVideoDuration(probeTarget, options?.extraFfprobeDirs)
  ])

  if (signal?.aborted) {
    return { hit: false, reason: '已取消' }
  }

  onLog?.(
    `[迅雷预检] ${video.code || filename} 开始双路检索 (CID=${cid ? cid.slice(0, 8) + '...' : '无'}, 真实时长=${videoDurationSec ? videoDurationSec.toFixed(2) + 's' : '未知'})`
  )

  const queries: Promise<XunleiRawItem[]>[] = []
  if (cid) {
    const cidUrl = `${XUNLEI_API}?gcid=&cid=${encodeURIComponent(cid)}&name=`
    queries.push(
      httpGet(cidUrl, API_TIMEOUT_MS, signal).then((buf) => parseXunleiResponse(buf, 'cid'))
    )
  }
  if (queryName) {
    const nameUrl = `${XUNLEI_API}?gcid=&cid=&name=${encodeURIComponent(queryName)}`
    queries.push(
      httpGet(nameUrl, API_TIMEOUT_MS, signal).then((buf) => parseXunleiResponse(buf, 'name'))
    )
  }

  if (queries.length === 0) {
    return { hit: false, reason: '无法提取有效查询关键词与文件特征码' }
  }

  const settled = await Promise.allSettled(queries)
  if (signal?.aborted) {
    return { hit: false, reason: '已取消' }
  }

  // 合并去重：同一字幕优先保留 matchType = 'cid'，同时记录网络失败原因
  const mergedMap = new Map<string, XunleiRawItem>()
  const networkErrors: string[] = []
  for (const s of settled) {
    if (s.status !== 'fulfilled') {
      networkErrors.push(s.reason?.message || String(s.reason))
      continue
    }
    for (const item of s.value) {
      const key = item.cid || item.url
      const prev = mergedMap.get(key)
      if (!prev || (prev.matchType === 'name' && item.matchType === 'cid')) {
        mergedMap.set(key, item)
      }
    }
  }

  const allItems = Array.from(mergedMap.values())
  if (allItems.length === 0) {
    if (networkErrors.length === settled.length && networkErrors.length > 0) {
      return { hit: false, reason: `迅雷接口请求失败 (${networkErrors[0]})` }
    }
    return { hit: false, reason: '迅雷字幕库未检索到任何候选' }
  }

  // 第 1~2A 层初筛并分为两档：精确匹配优先，声学对轴候选兜底
  const exactCandidates: XunleiRawItem[] = []
  const syncCandidates: XunleiRawItem[] = []
  let lastRejectReason = ''
  for (const item of allItems) {
    const pf = prefilterCandidate(
      item,
      video.code,
      filename,
      videoDurationSec,
      syncEnabled ? { allowSyncDiffSec: MAX_SYNC_DIFF_SEC } : undefined
    )
    if (pf.ok) {
      if (pf.needsSync) syncCandidates.push(item)
      else exactCandidates.push(item)
    } else {
      lastRejectReason = pf.reason
    }
  }

  if (exactCandidates.length === 0 && syncCandidates.length === 0) {
    return {
      hit: false,
      reason: `检索到 ${allItems.length} 条但均未通过身份/时长初筛（如：${lastRejectReason}）`
    }
  }

  const sortByClosest = (a: XunleiRawItem, b: XunleiRawItem) => {
    if (a.matchType !== b.matchType) return a.matchType === 'cid' ? -1 : 1
    const da = videoDurationSec && a.durationSec ? Math.abs(videoDurationSec - a.durationSec) : 999
    const db = videoDurationSec && b.durationSec ? Math.abs(videoDurationSec - b.durationSec) : 999
    return da - db
  }
  exactCandidates.sort(sortByClosest)
  syncCandidates.sort(sortByClosest)

  type PassedCandidate = {
    item: XunleiRawItem
    score: number
    srtContent: string
    cueCount: number
    removedAdCount: number
    convertedTraditional: boolean
    durDiffSec: number | null
    syncShiftSec?: number | null
  }

  const evaluateBatch = async (
    candidates: XunleiRawItem[],
    allowSyncDiffSec?: number
  ): Promise<{ passed: PassedCandidate[]; aborted: boolean }> => {
    const passed: PassedCandidate[] = []
    for (const cand of candidates.slice(0, MAX_DOWNLOAD_CANDIDATES)) {
      if (signal?.aborted) return { passed: [], aborted: true }
      try {
        const rawBuf = await httpGet(cand.url, DOWNLOAD_TIMEOUT_MS, signal)
        if (signal?.aborted) return { passed: [], aborted: true }
        const ev = evaluateAndCleanSubtitle(
          rawBuf,
          cand,
          videoDurationSec,
          allowSyncDiffSec ? { allowSyncDiffSec } : undefined
        )
        if (ev.ok) {
          passed.push({ item: cand, ...ev })
          if (passed.length >= EARLY_STOP_PASS_COUNT) break
        } else {
          lastRejectReason = ev.reason
        }
      } catch (err: any) {
        if (isAbortError(err, signal)) return { passed: [], aborted: true }
        lastRejectReason = `下载失败: ${err?.message || err}`
      }
    }
    return { passed, aborted: false }
  }

  // 第一阶段：尝试精确时长/同源 CID 候选（零对轴开销）
  let winner: PassedCandidate | null = null
  if (exactCandidates.length > 0) {
    const exactRes = await evaluateBatch(exactCandidates)
    if (exactRes.aborted || signal?.aborted) {
      return { hit: false, reason: '已取消' }
    }
    if (exactRes.passed.length > 0) {
      exactRes.passed.sort((a, b) => b.score - a.score)
      winner = exactRes.passed[0]
    }
  }

  // 第二阶段：精确候选未命中时，对时长差 <= 180s（或 duration=0）的优质中文候选执行 alass 声学自动对轴
  if (!winner && syncEnabled && syncCandidates.length > 0) {
    onLog?.(
      `[迅雷预检] ${video.code || filename} 无精确时长匹配，发现 ${syncCandidates.length} 条可对轴候选，开始质检与 alass 声学自动对轴...`
    )
    const syncBatch = await evaluateBatch(syncCandidates, MAX_SYNC_DIFF_SEC)
    if (syncBatch.aborted || signal?.aborted) {
      return { hit: false, reason: '已取消' }
    }
    syncBatch.passed.sort((a, b) => b.score - a.score)

    for (const cand of syncBatch.passed.slice(0, MAX_SYNC_ATTEMPTS)) {
      if (signal?.aborted) {
        return { hit: false, reason: '已取消' }
      }
      const syncRes = await syncSubtitle({
        referenceTarget: probeTarget,
        srtContent: cand.srtContent,
        videoDurationSec,
        maxShiftSec: MAX_SYNC_DIFF_SEC,
        signal,
        extraToolDirs: options?.extraFfprobeDirs,
        onLog
      })
      if (signal?.aborted) {
        return { hit: false, reason: '已取消' }
      }
      if (syncRes.ok) {
        winner = {
          ...cand,
          srtContent: syncRes.syncedSrt,
          syncShiftSec: syncRes.shiftSec
        }
        onLog?.(
          `[迅雷对轴] ${video.code || filename} 声学对齐成功，整体偏移 ${syncRes.shiftSec >= 0 ? '+' : ''}${syncRes.shiftSec.toFixed(2)}s`
        )
        break
      } else {
        lastRejectReason = syncRes.reason
        onLog?.(`[迅雷对轴] ${video.code || filename} 候选对齐未通过: ${syncRes.reason}`)
      }
    }
  }

  if (signal?.aborted) {
    return { hit: false, reason: '已取消' }
  }

  if (!winner) {
    const totalPrefiltered = exactCandidates.length + syncCandidates.length
    return {
      hit: false,
      reason: `初筛 ${totalPrefiltered} 条均未通过质检或声学对轴（如：${lastRejectReason}）`
    }
  }

  const buildSummaryTags = (encrypted: boolean): string[] => {
    const tags: string[] = []
    if (winner!.syncShiftSec !== undefined && winner!.syncShiftSec !== null) {
      const sign = winner!.syncShiftSec >= 0 ? '+' : ''
      tags.push(`alass自动对轴 ${sign}${winner!.syncShiftSec.toFixed(1)}s`)
    } else {
      tags.push(winner!.item.matchType === 'cid' ? '同源CID' : '精确时长')
      tags.push(winner!.durDiffSec !== null ? `误差${winner!.durDiffSec.toFixed(2)}s` : '轴核验通过')
    }
    tags.push(`${winner!.cueCount}条`)
    if (encrypted) tags.push('已加密入库')
    if (winner!.removedAdCount > 0) tags.push(`去广告${winner!.removedAdCount}条`)
    if (winner!.convertedTraditional) tags.push('已转简')
    return tags
  }

  // 已加密视频：写入独立临时目录（C-INV-2 防并发同名冲突），再加密伪装并登记进保险库
  if (vaultRec && video.id) {
    const stem = basename(vaultRec.original_filename, extname(vaultRec.original_filename))
    const subTempDir = mkdtempSync(join(tmpdir(), 'candao-sub-'))
    const tmpSubPath = join(subTempDir, `${stem}.srt`)
    try {
      writeFileSync(tmpSubPath, winner.srtContent, 'utf-8')
      if (signal?.aborted) {
        return { hit: false, reason: '已取消' }
      }
      const attached = attachAndEncryptSubtitle(video.id, tmpSubPath)
      if (!attached) {
        return { hit: false, reason: '加密字幕入库失败' }
      }
      const summary = `迅雷秒配 (${buildSummaryTags(true).join(' · ')})`
      onLog?.(`[迅雷预检] ${video.code} 命中并已加密关联字幕: ${summary}`)
      return {
        hit: true,
        outputPath: vaultRec.original_filename,
        matchType: winner.item.matchType,
        durDiffSec: winner.durDiffSec,
        syncShiftSec: winner.syncShiftSec ?? null,
        cueCount: winner.cueCount,
        removedAdCount: winner.removedAdCount,
        convertedTraditional: winner.convertedTraditional,
        summary
      }
    } catch (err: any) {
      return { hit: false, reason: `写入加密字幕失败: ${err?.message || err}` }
    } finally {
      try { rmSync(subTempDir, { recursive: true, force: true }) } catch {}
    }
  }

  const outputPath = getTargetSrtPath(video.file_path)
  const tempPath = `${outputPath}.xunlei.tmp`

  try {
    writeFileSync(tempPath, winner.srtContent, 'utf-8')
    if (signal?.aborted) {
      try {
        unlinkSync(tempPath)
      } catch {}
      return { hit: false, reason: '已取消' }
    }
    // 落盘前二次确认外部未抢先写入非空 .srt
    if (existsSync(outputPath) && statSync(outputPath).size > 0) {
      try {
        unlinkSync(tempPath)
      } catch {}
      return { hit: false, reason: '目标路径已存在非空本地字幕，放弃覆盖' }
    }
    renameSync(tempPath, outputPath)
  } catch (err: any) {
    try {
      if (existsSync(tempPath)) unlinkSync(tempPath)
    } catch {}
    return { hit: false, reason: `字幕写入磁盘失败: ${err?.message || err}` }
  }

  const summary = `迅雷秒配 (${buildSummaryTags(false).join(' · ')})`
  onLog?.(`[迅雷预检] ${video.code || filename} 命中！${summary}`)

  return {
    hit: true,
    outputPath,
    matchType: winner.item.matchType,
    durDiffSec: winner.durDiffSec,
    syncShiftSec: winner.syncShiftSec ?? null,
    cueCount: winner.cueCount,
    removedAdCount: winner.removedAdCount,
    convertedTraditional: winner.convertedTraditional,
    summary
  }
}
