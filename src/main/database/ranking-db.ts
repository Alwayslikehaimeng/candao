import { getDb, getDbPath, saveDatabase } from './schema'
import { queryAll, queryOne } from './db-helpers'
import { TAG_DICT } from '../crawler/tag-dict'
import { basename, dirname, join } from 'path'
import { copyFileSync, mkdirSync } from 'fs'
import {
  analyzeTitleTranslation,
  containsJapaneseKana,
  isUsableTitleTranslation
} from '../ranking/title-translation-quality'
import type {
  RankingWorkView,
  DailyOverallEntry,
  DailyRiserEntry,
  DailyNewTop40Entry,
  DailyDroppedTop40Entry,
  DailyRankingReport,
  WeeklyRankingEntry,
  WeeklyRankingReport,
  RankingAvailablePeriods,
  RealtimeRankingItem,
  RealtimeRankingReport
} from '../../shared/types'

export interface RankingWorkRecord {
  id: string
  title: string
  actresses: string[]
  genres: string[]
  packageMedium: string
  packageLarge: string
  url: string
  exclusive: boolean
  releaseStatus: string
}

export interface RankingItemRecord {
  rank: number
  workId: string
  wishlist: number | null
  reviewAvg: number | null
  reviewTotal: number | null
  priceEffective: number | null
  priceRegular: number | null
  saleName: string | null
  saleEndAt: string | null
}

export interface RelayPackageData {
  generated_at: string
  source?: string
  format_version?: number
  works: Record<
    string,
    {
      title?: string
      actresses?: string[]
      genres?: string[]
      packageMedium?: string
      packageLarge?: string
      url?: string
      exclusive?: boolean
      releaseStatus?: string
    }
  >
  snapshots: {
    windowEndUtc: string
    fetchedAtUtc?: string
    items: [
      number,
      string,
      number | null,
      number | null,
      number | null,
      number | null,
      number | null,
      string | null,
      string | null
    ][]
  }[]
  translations?: {
    titles?: Record<string, string>
    genres?: Record<string, string>
    actresses?: Record<string, string>
  }
}

export type TranslationKind = 'title' | 'genre' | 'actress'

export interface MissingTranslations {
  titles: string[]
  genres: string[]
  actresses: string[]
}

const BJ_OFFSET_MS = 8 * 60 * 60 * 1000

/** 归一化番号用于比对：去连字符/下划线/空格、转小写、数字部分去前导零 */
export function normalizeVideoCode(raw: string): string {
  const cleaned = (raw || '').toLowerCase().replace(/[\s\-_]+/g, '')
  return cleaned.replace(/([a-z]+)0+(\d+)/g, '$1$2')
}

/** 将 FANZA content id（如 snos00313）美化为可读番号（如 SNOS-313） */
export function formatDisplayCode(id: string): string {
  const m = (id || '').trim().match(/^([a-zA-Z]+)(\d+)([a-zA-Z]*)$/)
  if (!m) return (id || '').toUpperCase()
  const prefix = m[1].toUpperCase()
  const numInt = parseInt(m[2], 10)
  const numStr = Number.isFinite(numInt) ? String(numInt).padStart(3, '0') : m[2]
  const suffix = m[3] ? m[3].toUpperCase() : ''
  return `${prefix}-${numStr}${suffix}`
}

/** 将 UTC ISO 时间转为北京时间 Date（用 UTC getter 读取北京年月日时分） */
function toBjShiftedDate(utcIso: string): Date {
  return new Date(Date.parse(utcIso) + BJ_OFFSET_MS)
}

function formatYmd(d: Date): string {
  const y = d.getUTCFullYear()
  const m = String(d.getUTCMonth() + 1).padStart(2, '0')
  const day = String(d.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function formatBjDateTime(utcIso: string): string {
  const d = toBjShiftedDate(utcIso)
  const ymd = formatYmd(d)
  const hh = String(d.getUTCHours()).padStart(2, '0')
  const mm = String(d.getUTCMinutes()).padStart(2, '0')
  return `${ymd} ${hh}:${mm}`
}

/** 根据 21:00 日报口径，计算某个 windowEndUtc 归属的日报日期（YYYY-MM-DD） */
function getDailyReportDate(windowEndUtc: string): string {
  const bj = toBjShiftedDate(windowEndUtc)
  const h = bj.getUTCHours()
  const m = bj.getUTCMinutes()
  const s = bj.getUTCSeconds()
  if (h > 21 || (h === 21 && (m > 0 || s > 0))) {
    const nextDay = new Date(bj.getTime() + 24 * 60 * 60 * 1000)
    return formatYmd(nextDay)
  }
  return formatYmd(bj)
}

/** 计算选定日报日期 YYYY-MM-DD 对应的 UTC 窗口范围 (rangeStartUtc, rangeEndUtc] */
function getDailyUtcBounds(dateStr: string): { startUtc: string; endUtc: string; label: string } {
  const [y, m, d] = dateStr.split('-').map(Number)
  const endMs = Date.UTC(y, m - 1, d, 21, 0, 0) - BJ_OFFSET_MS // D 21:00 BJ = D 13:00 UTC
  const startMs = endMs - 24 * 60 * 60 * 1000 // (D-1) 21:00 BJ = (D-1) 13:00 UTC
  const startUtc = new Date(startMs).toISOString().replace('.000Z', 'Z')
  const endUtc = new Date(endMs).toISOString().replace('.000Z', 'Z')
  const prevDate = formatYmd(new Date(Date.UTC(y, m - 1, d) - 24 * 60 * 60 * 1000))
  return {
    startUtc,
    endUtc,
    label: `${prevDate} 21:00 ~ ${dateStr} 21:00（北京时间）`
  }
}

/** 计算某 UTC 时间所在自然周（北京时间周一）的 YYYY-MM-DD */
function getBjMondayYmd(utcIso: string): string {
  const bj = toBjShiftedDate(utcIso)
  const day = bj.getUTCDay() // 0=周日, 1=周一...
  const diffToMon = day === 0 ? 6 : day - 1
  const monday = new Date(Date.UTC(bj.getUTCFullYear(), bj.getUTCMonth(), bj.getUTCDate() - diffToMon))
  return formatYmd(monday)
}

/** 判断本地是否已存在该窗口快照 */
export function hasRankingSnapshot(windowEndUtc: string): boolean {
  const row = queryOne('SELECT 1 AS ok FROM ranking_snapshots WHERE window_end_utc = ?', [windowEndUtc])
  return !!row
}

/** 获取本地榜单统计摘要 */
export function getRankingDbStats(): {
  totalSnapshots: number
  localSnapshots: number
  relaySnapshots: number
  windowStartUtc: string | null
  windowEndUtc: string | null
} {
  const row = queryOne(`
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN source = 'local' THEN 1 ELSE 0 END) AS local_cnt,
      SUM(CASE WHEN source = 'relay' THEN 1 ELSE 0 END) AS relay_cnt,
      MIN(window_end_utc) AS min_w,
      MAX(window_end_utc) AS max_w
    FROM ranking_snapshots
  `)
  return {
    totalSnapshots: Number(row?.total || 0),
    localSnapshots: Number(row?.local_cnt || 0),
    relaySnapshots: Number(row?.relay_cnt || 0),
    windowStartUtc: row?.min_w || null,
    windowEndUtc: row?.max_w || null
  }
}

/** 保存本地抓取的一期快照（按 windowEndUtc 去重） */
export function saveLocalRankingSnapshot(
  windowEndUtc: string,
  fetchedAtUtc: string,
  works: RankingWorkRecord[],
  items: RankingItemRecord[]
): { skipped: boolean; itemCount: number } {
  if (hasRankingSnapshot(windowEndUtc)) {
    return { skipped: true, itemCount: 0 }
  }

  const db = getDb()
  db.run('BEGIN TRANSACTION')
  try {
    db.run(
      'INSERT OR IGNORE INTO ranking_snapshots (window_end_utc, fetched_at_utc, source) VALUES (?, ?, ?)',
      [windowEndUtc, fetchedAtUtc, 'local']
    )

    const workStmt = db.prepare(`
      INSERT OR REPLACE INTO ranking_works
      (id, title, actresses, genres, package_medium, package_large, url, exclusive, release_status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    try {
      for (const w of works) {
        workStmt.run([
          w.id,
          w.title,
          JSON.stringify(w.actresses || []),
          JSON.stringify(w.genres || []),
          w.packageMedium || '',
          w.packageLarge || '',
          w.url || `https://video.dmm.co.jp/av/content/?id=${w.id}`,
          w.exclusive ? 1 : 0,
          w.releaseStatus || ''
        ])
      }
    } finally {
      workStmt.free()
    }

    const itemStmt = db.prepare(`
      INSERT OR REPLACE INTO ranking_items
      (window_end_utc, rank, work_id, wishlist, review_avg, review_total, price_effective, price_regular, sale_name, sale_end_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    try {
      for (const it of items) {
        itemStmt.run([
          windowEndUtc,
          it.rank,
          it.workId,
          it.wishlist,
          it.reviewAvg,
          it.reviewTotal,
          it.priceEffective,
          it.priceRegular,
          it.saleName,
          it.saleEndAt
        ])
      }
    } finally {
      itemStmt.free()
    }

    db.run('COMMIT')
    saveDatabase()
    return { skipped: false, itemCount: items.length }
  } catch (err) {
    try {
      db.run('ROLLBACK')
    } catch {}
    throw err
  }
}

interface TitleCleanupRow {
  source_text: string
  zh_text: string
  reasons: string[]
}

interface TitleCleanupPlan {
  rows: TitleCleanupRow[]
  markCleanupDone: boolean
}

const TITLE_CLEANUP_META_KEY = 'ranking_title_cleanup_v1'

function planTitleTranslationCleanup(pkg: RelayPackageData): TitleCleanupPlan {
  const relayTitles = pkg.translations?.titles
  const hasRelayTitles = !!relayTitles && Object.keys(relayTitles).length > 0
  const cleanupDone = !!queryOne('SELECT 1 AS ok FROM settings WHERE key = ?', [TITLE_CLEANUP_META_KEY])

  const worksById = new Map<string, string>()
  for (const row of queryAll('SELECT id, title FROM ranking_works')) {
    if (row.id && row.title) worksById.set(String(row.id), String(row.title))
  }
  for (const [id, work] of Object.entries(pkg.works || {})) {
    if (id && work?.title) worksById.set(id, work.title)
  }

  // 日文原题 -> 该作品 id 在中转词典中的译文
  const relayIdTranslationsByOriginal = new Map<string, string>()
  if (relayTitles) {
    for (const [id, title] of worksById) {
      const relayZh = relayTitles[id]
      if (title && containsJapaneseKana(title) && typeof relayZh === 'string' && relayZh.trim()) {
        relayIdTranslationsByOriginal.set(title, relayZh)
      }
    }
  }

  const rows: TitleCleanupRow[] = []
  for (const row of queryAll(
    "SELECT source_text, zh_text FROM ranking_translations WHERE kind = 'title'"
  )) {
    const sourceText = String(row.source_text || '')
    const zhText = String(row.zh_text || '')
    const reasons: string[] = []
    const analysis = analyzeTitleTranslation(zhText)
    if (analysis.reason) reasons.push(analysis.reason)
    if (!cleanupDone && containsJapaneseKana(sourceText) && relayIdTranslationsByOriginal.has(sourceText)) {
      reasons.push('relay-id-translation-available')
    }
    if (reasons.length > 0) rows.push({ source_text: sourceText, zh_text: zhText, reasons })
  }

  return { rows, markCleanupDone: !cleanupDone && hasRelayTitles }
}

function backupDatabaseBeforeTitleCleanup(): string | null {
  const dbPath = getDbPath()
  if (!dbPath) return null
  saveDatabase(true)
  const backupDir = join(dirname(dbPath), 'backups')
  mkdirSync(backupDir, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const backupPath = join(backupDir, `${basename(dbPath)}.before-title-cleanup-${stamp}.bak`)
  copyFileSync(dbPath, backupPath)
  return backupPath
}

/** 合并中转数据包（快照按 windowEndUtc 跳过已存在，works upsert，translations 仅补缺不覆盖） */
export function mergeRelayPackage(pkg: RelayPackageData): {
  addedSnapshots: number
  skippedSnapshots: number
  upsertedWorks: number
  addedTranslations: number
  removedBadTranslations: number
} {
  const db = getDb()
  const cleanup = planTitleTranslationCleanup(pkg)

  if (cleanup.rows.length > 0) {
    console.log(`[榜单翻译] 清理前坏译文明细（${cleanup.rows.length} 行）:`, JSON.stringify(cleanup.rows))
    try {
      const backupPath = backupDatabaseBeforeTitleCleanup()
      if (backupPath) console.log(`[榜单翻译] 清理前数据库备份: ${backupPath}`)
    } catch (err: any) {
      console.warn('[榜单翻译] 清理前数据库备份失败，已保留日志明细:', err?.message || err)
    }
  }

  // 预先取出本地已有窗口集合
  const existingRows = queryAll('SELECT window_end_utc FROM ranking_snapshots')
  const existingWindows = new Set<string>(existingRows.map((r) => String(r.window_end_utc)))

  let addedSnapshots = 0
  let skippedSnapshots = 0
  let upsertedWorks = 0
  let addedTranslations = 0

  db.run('BEGIN TRANSACTION')
  try {
    // 先清理标题坏译文，释放 (title, 日文原题) 主键，避免 INSERT OR IGNORE 留下旧译文
    if (cleanup.rows.length > 0) {
      const deleteStmt = db.prepare("DELETE FROM ranking_translations WHERE kind = 'title' AND source_text = ?")
      try {
        for (const row of cleanup.rows) deleteStmt.run([row.source_text])
      } finally {
        deleteStmt.free()
      }
    }
    if (cleanup.markCleanupDone) {
      db.run('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', [TITLE_CLEANUP_META_KEY, '1'])
    }

    // 1. works upsert
    const workStmt = db.prepare(`
      INSERT OR REPLACE INTO ranking_works
      (id, title, actresses, genres, package_medium, package_large, url, exclusive, release_status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    try {
      for (const [id, w] of Object.entries(pkg.works || {})) {
        if (!id || !w) continue
        workStmt.run([
          id,
          w.title || '',
          JSON.stringify(Array.isArray(w.actresses) ? w.actresses : []),
          JSON.stringify(Array.isArray(w.genres) ? w.genres : []),
          w.packageMedium || '',
          w.packageLarge || '',
          w.url || `https://video.dmm.co.jp/av/content/?id=${id}`,
          w.exclusive ? 1 : 0,
          w.releaseStatus || ''
        ])
        upsertedWorks++
      }
    } finally {
      workStmt.free()
    }

    // 2. snapshots + items（跳过已存在窗口）
    const snapStmt = db.prepare(
      'INSERT OR IGNORE INTO ranking_snapshots (window_end_utc, fetched_at_utc, source) VALUES (?, ?, ?)'
    )
    const itemStmt = db.prepare(`
      INSERT OR IGNORE INTO ranking_items
      (window_end_utc, rank, work_id, wishlist, review_avg, review_total, price_effective, price_regular, sale_name, sale_end_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    try {
      for (const snap of pkg.snapshots || []) {
        const wEnd = snap?.windowEndUtc
        if (!wEnd) continue
        if (existingWindows.has(wEnd)) {
          skippedSnapshots++
          continue
        }
        snapStmt.run([wEnd, snap.fetchedAtUtc || pkg.generated_at || '', 'relay'])
        for (const arr of snap.items || []) {
          if (!Array.isArray(arr) || arr.length < 2) continue
          itemStmt.run([
            wEnd,
            arr[0] ?? null,
            arr[1] ?? '',
            arr[2] ?? null,
            arr[3] ?? null,
            arr[4] ?? null,
            arr[5] ?? null,
            arr[6] ?? null,
            arr[7] ?? null,
            arr[8] ?? null
          ])
        }
        existingWindows.add(wEnd)
        addedSnapshots++
      }
    } finally {
      snapStmt.free()
      itemStmt.free()
    }

    // 3. translations（不覆盖本地已有译文）
    if (pkg.translations) {
      const transStmt = db.prepare(
        'INSERT OR IGNORE INTO ranking_translations (kind, source_text, zh_text) VALUES (?, ?, ?)'
      )
      try {
        const groups: [TranslationKind, Record<string, string> | undefined][] = [
          ['title', pkg.translations.titles],
          ['genre', pkg.translations.genres],
          ['actress', pkg.translations.actresses]
        ]
        for (const [kind, dict] of groups) {
          if (!dict) continue
          for (const [src, zh] of Object.entries(dict)) {
            if (!src || !zh) continue
            transStmt.run([kind, src, zh])
            if (db.getRowsModified() > 0) addedTranslations++
          }
        }
      } finally {
        transStmt.free()
      }
    }

    db.run('COMMIT')
    saveDatabase()
    console.log(`[榜单翻译] 清理坏译文完成，删除 ${cleanup.rows.length} 行`)
  } catch (err) {
    try {
      db.run('ROLLBACK')
    } catch {}
    throw err
  }

  return {
    addedSnapshots,
    skippedSnapshots,
    upsertedWorks,
    addedTranslations,
    removedBadTranslations: cleanup.rows.length
  }
}

/** 批量写入翻译补全结果（不覆盖已有记录） */
export function saveRankingTranslations(
  entries: { kind: TranslationKind; sourceText: string; zhText: string }[]
): number {
  if (entries.length === 0) return 0
  const db = getDb()
  let written = 0
  db.run('BEGIN TRANSACTION')
  try {
    const stmt = db.prepare(
      'INSERT OR IGNORE INTO ranking_translations (kind, source_text, zh_text) VALUES (?, ?, ?)'
    )
    try {
      for (const e of entries) {
        const zhText = String(e.zhText || '').trim()
        if (!e.sourceText || !zhText) continue
        if (e.kind === 'title' && !isUsableTitleTranslation(zhText)) {
          console.warn(
            '[榜单翻译] 丢弃不合格的本地标题译文:',
            JSON.stringify({ sourceText: e.sourceText, zhText })
          )
          continue
        }
        stmt.run([e.kind, e.sourceText, zhText])
        if (db.getRowsModified() > 0) written++
      }
    } finally {
      stmt.free()
    }
    db.run('COMMIT')
    saveDatabase()
  } catch (err) {
    try {
      db.run('ROLLBACK')
    } catch {}
    throw err
  }
  return written
}

/** 读取指定类型的翻译映射表 */
function loadTranslationsMap(): {
  title: Map<string, string>
  genre: Map<string, string>
  actress: Map<string, string>
} {
  const rows = queryAll('SELECT kind, source_text, zh_text FROM ranking_translations')
  const title = new Map<string, string>()
  const genre = new Map<string, string>()
  const actress = new Map<string, string>()
  for (const r of rows) {
    if (r.kind === 'title') {
      const zhText = String(r.zh_text || '')
      if (isUsableTitleTranslation(zhText)) title.set(String(r.source_text), zhText.trim())
    }
    else if (r.kind === 'genre') genre.set(r.source_text, r.zh_text)
    else if (r.kind === 'actress') actress.set(r.source_text, r.zh_text)
  }
  return { title, genre, actress }
}

/** 构建本地媒体库 videos 表的归一化番号 -> video.id 映射 */
function loadLibraryCodeMap(): Map<string, number> {
  const rows = queryAll('SELECT id, code, video_dmm_id, product_code FROM videos')
  const map = new Map<string, number>()
  for (const r of rows) {
    const id = Number(r.id)
    if (r.code) map.set(normalizeVideoCode(String(r.code)), id)
    if (r.video_dmm_id) map.set(normalizeVideoCode(String(r.video_dmm_id)), id)
    if (r.product_code) map.set(normalizeVideoCode(String(r.product_code)), id)
  }
  return map
}

function parseJsonArray(raw: any): string[] {
  if (!raw) return []
  try {
    const arr = JSON.parse(String(raw))
    return Array.isArray(arr) ? arr.map(String).filter(Boolean) : []
  } catch {
    return []
  }
}

/** 批量加载作品视图，并收集未命中译文的条目 */
function loadWorkViews(
  workIds: string[],
  transMap: ReturnType<typeof loadTranslationsMap>,
  libMap: Map<string, number>
): { views: Map<string, RankingWorkView>; missing: MissingTranslations } {
  const views = new Map<string, RankingWorkView>()
  const missingTitles = new Set<string>()
  const missingGenres = new Set<string>()
  const missingActresses = new Set<string>()

  const uniqueIds = Array.from(new Set(workIds.filter(Boolean)))
  if (uniqueIds.length === 0) {
    return { views, missing: { titles: [], genres: [], actresses: [] } }
  }

  // 分批 IN 查询避免参数上限
  const CHUNK = 400
  for (let i = 0; i < uniqueIds.length; i += CHUNK) {
    const chunk = uniqueIds.slice(i, i + CHUNK)
    const placeholders = chunk.map(() => '?').join(',')
    const rows = queryAll(`SELECT * FROM ranking_works WHERE id IN (${placeholders})`, chunk)
    for (const r of rows) {
      const id = String(r.id)
      const title = String(r.title || '')
      const actresses = parseJsonArray(r.actresses)
      const genres = parseJsonArray(r.genres)

      // 标题优先按作品 id 查，其次按日文原题查；不合格译文已由 loadTranslationsMap 过滤掉
      const titleZh = title ? transMap.title.get(id) || transMap.title.get(title) || null : null
      if (title && !titleZh) missingTitles.add(title)

      const actressesZh = actresses.map((a) => {
        const zh = transMap.actress.get(a)
        if (!zh) missingActresses.add(a)
        return zh || a
      })

      const genresZh = genres.map((g) => {
        const zh = transMap.genre.get(g)
        if (zh) return zh
        // 先尝试项目现有标签词典
        const dictHit = TAG_DICT[g]
        if (dictHit) return dictHit
        missingGenres.add(g)
        return g
      })

      const norm = normalizeVideoCode(id)
      const libraryVideoId = libMap.get(norm) ?? null

      views.set(id, {
        id,
        displayCode: formatDisplayCode(id),
        title,
        titleZh,
        actresses,
        actressesZh,
        genres,
        genresZh,
        packageMedium: String(r.package_medium || ''),
        packageLarge: String(r.package_large || ''),
        url: String(r.url || `https://video.dmm.co.jp/av/content/?id=${id}`),
        exclusive: !!r.exclusive,
        releaseStatus: String(r.release_status || ''),
        libraryVideoId
      })
    }
  }

  return {
    views,
    missing: {
      titles: Array.from(missingTitles),
      genres: Array.from(missingGenres),
      actresses: Array.from(missingActresses)
    }
  }
}

function makeFallbackWorkView(id: string, libMap: Map<string, number>): RankingWorkView {
  return {
    id,
    displayCode: formatDisplayCode(id),
    title: id,
    titleZh: null,
    actresses: [],
    actressesZh: [],
    genres: [],
    genresZh: [],
    packageMedium: '',
    packageLarge: '',
    url: `https://video.dmm.co.jp/av/content/?id=${id}`,
    exclusive: false,
    releaseStatus: '',
    libraryVideoId: libMap.get(normalizeVideoCode(id)) ?? null
  }
}

/** 获取可选的日报日期列表和周榜可选周列表 */
export function getRankingAvailablePeriods(): RankingAvailablePeriods {
  const rows = queryAll('SELECT window_end_utc FROM ranking_snapshots ORDER BY window_end_utc ASC')
  const dateMap = new Map<string, number>()
  const weekMap = new Map<string, number>()

  for (const r of rows) {
    const w = String(r.window_end_utc)
    const d = getDailyReportDate(w)
    dateMap.set(d, (dateMap.get(d) || 0) + 1)

    const mon = getBjMondayYmd(w)
    weekMap.set(mon, (weekMap.get(mon) || 0) + 1)
  }

  const dates = Array.from(dateMap.entries())
    .map(([date, snapshotCount]) => ({ date, snapshotCount }))
    .sort((a, b) => b.date.localeCompare(a.date))

  const weeks: { key: string; label: string; snapshotCount: number }[] = []
  if (rows.length > 0) {
    const latestUtc = String(rows[rows.length - 1].window_end_utc)
    const startMs = Date.parse(latestUtc) - 7 * 24 * 60 * 60 * 1000
    const recent7Count = rows.filter((r) => Date.parse(String(r.window_end_utc)) > startMs).length
    weeks.push({ key: 'recent7', label: '最近 7 天', snapshotCount: recent7Count })
  }

  const sortedWeeks = Array.from(weekMap.entries())
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([mon, cnt]) => {
      const [y, m, d] = mon.split('-').map(Number)
      const sun = formatYmd(new Date(Date.UTC(y, m - 1, d + 6)))
      return { key: mon, label: `${mon} ~ ${sun}`, snapshotCount: cnt }
    })

  weeks.push(...sortedWeeks)
  return { dates, weeks }
}

/** 根据期间轨迹生成稳定可解释的走势词 */
function computeTrendLabel(params: {
  firstRank: number
  bestRank: number
  worstRank: number
  latestRank: number | null
  firstSnapIdx: number
  totalSnaps: number
  reEntered: boolean
}): string {
  const { firstRank, bestRank, worstRank, latestRank, firstSnapIdx, totalSnaps, reEntered } = params

  if (totalSnaps <= 1) return '单期记录'
  if (firstSnapIdx === totalSnaps - 1) return '新进榜'

  if (latestRank === null) {
    if (bestRank <= 15 || firstRank - bestRank >= 10) return '冲高后掉出'
    return '已掉出'
  }

  if (reEntered) return '掉出后回榜'

  if (bestRank <= 10 && latestRank <= 12 && worstRank - bestRank <= 8) {
    return '高位稳定'
  }

  if (latestRank <= bestRank + 2 && firstRank - latestRank >= 5) {
    return '持续上升'
  }

  if (bestRank < firstRank && latestRank - bestRank >= 5) {
    return '冲高后回落'
  }

  if (latestRank - firstRank >= 5 && bestRank >= firstRank - 2) {
    return '持续下滑'
  }

  if (Math.abs(latestRank - firstRank) <= 4 && worstRank - bestRank <= 8) {
    return '平稳波动'
  }

  return latestRank < firstRank ? '稳步上升' : '震荡回落'
}

/** 计算日榜四节数据 */
export function getDailyRankingReport(dateStr: string): {
  report: DailyRankingReport
  missing: MissingTranslations
} {
  const bounds = getDailyUtcBounds(dateStr)
  const snapRows = queryAll(
    `SELECT window_end_utc FROM ranking_snapshots
     WHERE window_end_utc > ? AND window_end_utc <= ?
     ORDER BY window_end_utc ASC`,
    [bounds.startUtc, bounds.endUtc]
  )
  const windows = snapRows.map((r) => String(r.window_end_utc))
  const totalSnaps = windows.length

  if (totalSnaps === 0) {
    return {
      report: {
        date: dateStr,
        rangeStartUtc: bounds.startUtc,
        rangeEndUtc: bounds.endUtc,
        rangeLabel: bounds.label,
        snapshotCount: 0,
        firstSnapshotUtc: null,
        lastSnapshotUtc: null,
        overall: [],
        topRisers: [],
        newTop40: [],
        droppedTop40: []
      },
      missing: { titles: [], genres: [], actresses: [] }
    }
  }

  const windowIndexMap = new Map<string, number>()
  windows.forEach((w, idx) => windowIndexMap.set(w, idx))

  const itemRows = queryAll(
    `SELECT window_end_utc, rank, work_id, wishlist, review_avg, review_total,
            price_effective, price_regular, sale_name, sale_end_at
     FROM ranking_items
     WHERE window_end_utc > ? AND window_end_utc <= ?
     ORDER BY window_end_utc ASC, rank ASC`,
    [bounds.startUtc, bounds.endUtc]
  )

  interface WorkAgg {
    workId: string
    firstSnapIdx: number
    lastSnapIdx: number
    firstRank: number
    bestRank: number
    worstRank: number
    latestRank: number | null
    prevSnapRank: number | null // 倒数第二期的名次
    firstWindowRank: number | null // 窗口第 0 期的名次
    firstTop40Idx: number | null
    firstTop40Rank: number | null
    top40Count: number
    firstWishlist: number | null
    lastWishlist: number | null
    reviewAvg: number | null
    reviewTotal: number | null
    priceEffective: number | null
    priceRegular: number | null
    saleName: string | null
    saleEndAt: string | null
    everOutAfterAppear: boolean
    reEntered: boolean
  }

  const aggMap = new Map<string, WorkAgg>()
  const lastIdx = totalSnaps - 1
  const prevIdx = totalSnaps >= 2 ? totalSnaps - 2 : -1

  for (const r of itemRows) {
    const w = String(r.window_end_utc)
    const idx = windowIndexMap.get(w)
    if (idx === undefined) continue
    const workId = String(r.work_id)
    const rank = Number(r.rank)
    const wishlist = r.wishlist !== null && r.wishlist !== undefined ? Number(r.wishlist) : null

    let agg = aggMap.get(workId)
    if (!agg) {
      agg = {
        workId,
        firstSnapIdx: idx,
        lastSnapIdx: idx,
        firstRank: rank,
        bestRank: rank,
        worstRank: rank,
        latestRank: idx === lastIdx ? rank : null,
        prevSnapRank: idx === prevIdx ? rank : null,
        firstWindowRank: idx === 0 ? rank : null,
        firstTop40Idx: rank <= 40 ? idx : null,
        firstTop40Rank: rank <= 40 ? rank : null,
        top40Count: rank <= 40 ? 1 : 0,
        firstWishlist: wishlist,
        lastWishlist: wishlist,
        reviewAvg: r.review_avg ?? null,
        reviewTotal: r.review_total ?? null,
        priceEffective: r.price_effective ?? null,
        priceRegular: r.price_regular ?? null,
        saleName: r.sale_name ?? null,
        saleEndAt: r.sale_end_at ?? null,
        everOutAfterAppear: false,
        reEntered: false
      }
      aggMap.set(workId, agg)
    } else {
      if (idx > agg.lastSnapIdx + 1) {
        agg.everOutAfterAppear = true
        agg.reEntered = true
      }
      agg.lastSnapIdx = idx
      if (rank < agg.bestRank) agg.bestRank = rank
      if (rank > agg.worstRank) agg.worstRank = rank
      if (idx === lastIdx) agg.latestRank = rank
      if (idx === prevIdx) agg.prevSnapRank = rank
      if (rank <= 40) {
        agg.top40Count++
        if (agg.firstTop40Idx === null) {
          agg.firstTop40Idx = idx
          agg.firstTop40Rank = rank
        }
      }
      if (wishlist !== null) {
        if (agg.firstWishlist === null) agg.firstWishlist = wishlist
        agg.lastWishlist = wishlist
      }
      if (r.review_avg !== null && r.review_avg !== undefined) agg.reviewAvg = Number(r.review_avg)
      if (r.review_total !== null && r.review_total !== undefined) agg.reviewTotal = Number(r.review_total)
      if (r.price_effective !== null && r.price_effective !== undefined) agg.priceEffective = Number(r.price_effective)
      if (r.price_regular !== null && r.price_regular !== undefined) agg.priceRegular = Number(r.price_regular)
      agg.saleName = r.sale_name ?? null
      agg.saleEndAt = r.sale_end_at ?? null
    }
  }

  // 收集四节涉及的全部 workId
  const allAggs = Array.from(aggMap.values())
  const overallAggs = allAggs.filter((a) => a.bestRank <= 40)
  const riserCandidates = allAggs
    .map((a) => {
      const startRank = a.firstWindowRank ?? 101
      const rise = startRank - a.bestRank
      return { agg: a, startRank, rise }
    })
    .filter((x) => x.rise > 0)
    .sort((a, b) => b.rise - a.rise || a.agg.bestRank - b.agg.bestRank)
    .slice(0, 10)

  const newTop40Aggs = allAggs
    .filter((a) => a.firstTop40Idx !== null && a.firstTop40Idx > 0 && (a.firstWindowRank === null || a.firstWindowRank > 40))
    .sort((a, b) => (a.firstTop40Idx! - b.firstTop40Idx!) || (a.firstTop40Rank! - b.firstTop40Rank!))

  const droppedTop40Aggs =
    totalSnaps >= 2
      ? allAggs
          .filter((a) => a.prevSnapRank !== null && a.prevSnapRank <= 40 && (a.latestRank === null || a.latestRank > 40))
          .sort((a, b) => (a.prevSnapRank! - b.prevSnapRank!))
      : []

  const neededIds = new Set<string>()
  overallAggs.forEach((a) => neededIds.add(a.workId))
  riserCandidates.forEach((x) => neededIds.add(x.agg.workId))
  newTop40Aggs.forEach((a) => neededIds.add(a.workId))
  droppedTop40Aggs.forEach((a) => neededIds.add(a.workId))

  const transMap = loadTranslationsMap()
  const libMap = loadLibraryCodeMap()
  const { views, missing } = loadWorkViews(Array.from(neededIds), transMap, libMap)
  const getWork = (id: string) => views.get(id) || makeFallbackWorkView(id, libMap)

  const getWishlistStats = (a: WorkAgg) => {
    const latest = a.lastWishlist ?? 0
    const delta = a.lastWishlist !== null && a.firstWishlist !== null ? a.lastWishlist - a.firstWishlist : 0
    return { latest, delta }
  }

  // 1. 总榜
  const overall: DailyOverallEntry[] = overallAggs
    .map((a) => {
      const { latest, delta } = getWishlistStats(a)
      const trendLabel = computeTrendLabel({
        firstRank: a.firstRank,
        bestRank: a.bestRank,
        worstRank: a.worstRank,
        latestRank: a.latestRank,
        firstSnapIdx: a.firstSnapIdx,
        totalSnaps,
        reEntered: a.reEntered
      })
      const latestText = a.latestRank === null ? '出' : String(a.latestRank)
      const rankNotation = `${a.bestRank}（${a.firstRank}→${a.bestRank}→${latestText}，${trendLabel}）`
      return {
        work: getWork(a.workId),
        bestRank: a.bestRank,
        firstRank: a.firstRank,
        latestRank: a.latestRank,
        trendLabel,
        rankNotation,
        wishlistLatest: latest,
        wishlistDelta: delta,
        reviewAvg: a.reviewAvg,
        reviewTotal: a.reviewTotal,
        priceEffective: a.priceEffective,
        priceRegular: a.priceRegular,
        saleName: a.saleName,
        saleEndAt: a.saleEndAt,
        top40Count: a.top40Count
      }
    })
    .sort((a, b) => a.bestRank - b.bestRank || b.wishlistDelta - a.wishlistDelta || b.wishlistLatest - a.wishlistLatest)

  // 2. 涨幅最大 TOP10
  const topRisers: DailyRiserEntry[] = riserCandidates.map(({ agg, rise }) => {
    const { latest, delta } = getWishlistStats(agg)
    return {
      work: getWork(agg.workId),
      firstRank: agg.firstWindowRank,
      bestRank: agg.bestRank,
      rise,
      latestRank: agg.latestRank,
      wishlistLatest: latest,
      wishlistDelta: delta
    }
  })

  // 3. 期间新进前40
  const newTop40: DailyNewTop40Entry[] = newTop40Aggs.map((a) => {
    const { latest, delta } = getWishlistStats(a)
    return {
      work: getWork(a.workId),
      firstTop40AtUtc: windows[a.firstTop40Idx!],
      firstTop40Rank: a.firstTop40Rank!,
      bestRank: a.bestRank,
      latestRank: a.latestRank,
      wishlistLatest: latest,
      wishlistDelta: delta
    }
  })

  // 4. 掉出前40
  const droppedTop40: DailyDroppedTop40Entry[] = droppedTop40Aggs.map((a) => {
    const { latest, delta } = getWishlistStats(a)
    return {
      work: getWork(a.workId),
      prevRank: a.prevSnapRank!,
      latestRank: a.latestRank,
      bestRank: a.bestRank,
      wishlistLatest: latest,
      wishlistDelta: delta
    }
  })

  return {
    report: {
      date: dateStr,
      rangeStartUtc: bounds.startUtc,
      rangeEndUtc: bounds.endUtc,
      rangeLabel: bounds.label,
      snapshotCount: totalSnaps,
      firstSnapshotUtc: windows[0],
      lastSnapshotUtc: windows[totalSnaps - 1],
      overall,
      topRisers,
      newTop40,
      droppedTop40
    },
    missing
  }
}

/** 计算周榜 TOP30 数据 */
export function getWeeklyRankingReport(weekKey: string): {
  report: WeeklyRankingReport
  missing: MissingTranslations
} {
  let startUtc = ''
  let endUtc = ''
  let rangeLabel = ''

  if (weekKey === 'recent7' || !weekKey) {
    const latestRow = queryOne('SELECT MAX(window_end_utc) AS max_w FROM ranking_snapshots')
    if (!latestRow?.max_w) {
      return {
        report: {
          weekKey: 'recent7',
          rangeStartUtc: '',
          rangeEndUtc: '',
          rangeLabel: '暂无数据',
          snapshotCount: 0,
          items: []
        },
        missing: { titles: [], genres: [], actresses: [] }
      }
    }
    endUtc = String(latestRow.max_w)
    const startMs = Date.parse(endUtc) - 7 * 24 * 60 * 60 * 1000
    startUtc = new Date(startMs).toISOString().replace('.000Z', 'Z')
    rangeLabel = `${formatBjDateTime(startUtc)} ~ ${formatBjDateTime(endUtc)}（最近 7 天，北京时间）`
  } else {
    // 自然周：weekKey 为周一 YYYY-MM-DD（北京时间 00:00 ~ 周日 24:00）
    const [y, m, d] = weekKey.split('-').map(Number)
    const startMs = Date.UTC(y, m - 1, d, 0, 0, 0) - BJ_OFFSET_MS
    const endMs = startMs + 7 * 24 * 60 * 60 * 1000
    startUtc = new Date(startMs).toISOString().replace('.000Z', 'Z')
    endUtc = new Date(endMs).toISOString().replace('.000Z', 'Z')
    const sun = formatYmd(new Date(Date.UTC(y, m - 1, d + 6)))
    rangeLabel = `${weekKey} 00:00 ~ ${sun} 24:00（北京时间）`
  }

  const snapCountRow = queryOne(
    `SELECT COUNT(*) AS cnt FROM ranking_snapshots
     WHERE window_end_utc > ? AND window_end_utc <= ?`,
    [startUtc, endUtc]
  )
  const snapshotCount = Number(snapCountRow?.cnt || 0)

  if (snapshotCount === 0) {
    return {
      report: {
        weekKey: weekKey || 'recent7',
        rangeStartUtc: startUtc,
        rangeEndUtc: endUtc,
        rangeLabel,
        snapshotCount: 0,
        items: []
      },
      missing: { titles: [], genres: [], actresses: [] }
    }
  }

  // 只统计进入过前40的作品积分，同时取整周内该作品的首尾收藏数
  const itemRows = queryAll(
    `SELECT window_end_utc, rank, work_id, wishlist, review_avg, review_total,
            price_effective, price_regular, sale_name
     FROM ranking_items
     WHERE window_end_utc > ? AND window_end_utc <= ?
     ORDER BY window_end_utc ASC`,
    [startUtc, endUtc]
  )

  interface WeekAgg {
    workId: string
    score: number
    bestRank: number
    top10Count: number
    top40Count: number
    firstWishlist: number | null
    lastWishlist: number | null
    reviewAvg: number | null
    reviewTotal: number | null
    priceEffective: number | null
    priceRegular: number | null
    saleName: string | null
  }

  const aggMap = new Map<string, WeekAgg>()
  for (const r of itemRows) {
    const workId = String(r.work_id)
    const rank = Number(r.rank)
    const wishlist = r.wishlist !== null && r.wishlist !== undefined ? Number(r.wishlist) : null

    let agg = aggMap.get(workId)
    if (!agg) {
      agg = {
        workId,
        score: rank <= 40 ? 41 - rank : 0,
        bestRank: rank,
        top10Count: rank <= 10 ? 1 : 0,
        top40Count: rank <= 40 ? 1 : 0,
        firstWishlist: wishlist,
        lastWishlist: wishlist,
        reviewAvg: r.review_avg ?? null,
        reviewTotal: r.review_total ?? null,
        priceEffective: r.price_effective ?? null,
        priceRegular: r.price_regular ?? null,
        saleName: r.sale_name ?? null
      }
      aggMap.set(workId, agg)
    } else {
      if (rank <= 40) {
        agg.score += 41 - rank
        agg.top40Count++
      }
      if (rank <= 10) agg.top10Count++
      if (rank < agg.bestRank) agg.bestRank = rank
      if (wishlist !== null) {
        if (agg.firstWishlist === null) agg.firstWishlist = wishlist
        agg.lastWishlist = wishlist
      }
      if (r.review_avg !== null && r.review_avg !== undefined) agg.reviewAvg = Number(r.review_avg)
      if (r.review_total !== null && r.review_total !== undefined) agg.reviewTotal = Number(r.review_total)
      if (r.price_effective !== null && r.price_effective !== undefined) agg.priceEffective = Number(r.price_effective)
      if (r.price_regular !== null && r.price_regular !== undefined) agg.priceRegular = Number(r.price_regular)
      agg.saleName = r.sale_name ?? null
    }
  }

  const ranked = Array.from(aggMap.values())
    .filter((a) => a.score > 0)
    .map((a) => ({
      ...a,
      wishlistLatest: a.lastWishlist ?? 0,
      wishlistDelta: a.lastWishlist !== null && a.firstWishlist !== null ? a.lastWishlist - a.firstWishlist : 0
    }))
    .sort((a, b) => b.score - a.score || a.bestRank - b.bestRank || b.wishlistDelta - a.wishlistDelta)
    .slice(0, 30)

  const transMap = loadTranslationsMap()
  const libMap = loadLibraryCodeMap()
  const { views, missing } = loadWorkViews(
    ranked.map((r) => r.workId),
    transMap,
    libMap
  )

  const items: WeeklyRankingEntry[] = ranked.map((r, idx) => ({
    weekRank: idx + 1,
    work: views.get(r.workId) || makeFallbackWorkView(r.workId, libMap),
    score: r.score,
    bestRank: r.bestRank,
    top10Count: r.top10Count,
    top40Count: r.top40Count,
    wishlistLatest: r.wishlistLatest,
    wishlistDelta: r.wishlistDelta,
    reviewAvg: r.reviewAvg,
    reviewTotal: r.reviewTotal,
    priceEffective: r.priceEffective,
    priceRegular: r.priceRegular,
    saleName: r.saleName
  }))

  return {
    report: {
      weekKey: weekKey || 'recent7',
      rangeStartUtc: startUtc,
      rangeEndUtc: endUtc,
      rangeLabel,
      snapshotCount,
      items
    },
    missing
  }
}

/** 获取本地最新一期快照，并与紧挨着的上一期对比名次变化与收藏数变化 */
export function getLatestRealtimeSnapshot(options: {
  isLive: boolean
  fallbackError: string | null
}): {
  report: RealtimeRankingReport
  missing: MissingTranslations
} {
  const snaps = queryAll(
    'SELECT window_end_utc, fetched_at_utc, source FROM ranking_snapshots ORDER BY window_end_utc DESC LIMIT 2'
  )
  const nowIso = new Date().toISOString()

  if (snaps.length === 0) {
    return {
      report: {
        windowEndUtc: null,
        windowEndBjLabel: '',
        fetchedAtUtc: null,
        prevWindowEndUtc: null,
        snapshotSource: null,
        isLive: options.isLive,
        fallbackError: options.fallbackError,
        refreshedAtIso: nowIso,
        items: []
      },
      missing: { titles: [], genres: [], actresses: [] }
    }
  }

  const latest = snaps[0]
  const prev = snaps.length > 1 ? snaps[1] : null
  const latestWindow = String(latest.window_end_utc)
  const prevWindow = prev ? String(prev.window_end_utc) : null

  const latestRows = queryAll(
    `SELECT rank, work_id, wishlist, review_avg, review_total,
            price_effective, price_regular, sale_name, sale_end_at
     FROM ranking_items
     WHERE window_end_utc = ?
     ORDER BY rank ASC
     LIMIT 100`,
    [latestWindow]
  )

  const prevMap = new Map<string, { rank: number; wishlist: number | null }>()
  if (prevWindow) {
    const prevRows = queryAll(
      `SELECT rank, work_id, wishlist FROM ranking_items WHERE window_end_utc = ?`,
      [prevWindow]
    )
    for (const r of prevRows) {
      prevMap.set(String(r.work_id), {
        rank: Number(r.rank),
        wishlist: r.wishlist !== null && r.wishlist !== undefined ? Number(r.wishlist) : null
      })
    }
  }

  const transMap = loadTranslationsMap()
  const libMap = loadLibraryCodeMap()
  const { views, missing } = loadWorkViews(
    latestRows.map((r) => String(r.work_id)),
    transMap,
    libMap
  )

  const items: RealtimeRankingItem[] = latestRows.map((r) => {
    const workId = String(r.work_id)
    const rank = Number(r.rank)
    const wishlist = r.wishlist !== null && r.wishlist !== undefined ? Number(r.wishlist) : 0
    const prevInfo = prevWindow ? prevMap.get(workId) : undefined

    let diffStatus: RealtimeRankingItem['diffStatus'] = 'none'
    let prevRank: number | null = null
    let rankDelta: number | null = null
    let wishlistDelta: number | null = null

    if (prevWindow) {
      if (!prevInfo) {
        diffStatus = 'new'
      } else {
        prevRank = prevInfo.rank
        rankDelta = prevInfo.rank - rank
        if (rankDelta > 0) diffStatus = 'up'
        else if (rankDelta < 0) diffStatus = 'down'
        else diffStatus = 'same'

        if (prevInfo.wishlist !== null && r.wishlist !== null && r.wishlist !== undefined) {
          wishlistDelta = wishlist - prevInfo.wishlist
        }
      }
    }

    return {
      rank,
      work: views.get(workId) || makeFallbackWorkView(workId, libMap),
      prevRank,
      rankDelta,
      diffStatus,
      wishlist,
      wishlistDelta,
      reviewAvg: r.review_avg !== null && r.review_avg !== undefined ? Number(r.review_avg) : null,
      reviewTotal: r.review_total !== null && r.review_total !== undefined ? Number(r.review_total) : null,
      priceEffective: r.price_effective !== null && r.price_effective !== undefined ? Number(r.price_effective) : null,
      priceRegular: r.price_regular !== null && r.price_regular !== undefined ? Number(r.price_regular) : null,
      saleName: r.sale_name ? String(r.sale_name) : null,
      saleEndAt: r.sale_end_at ? String(r.sale_end_at) : null
    }
  })

  const rawSource = String(latest.source || '')
  const snapshotSource: 'local' | 'relay' | null =
    rawSource === 'local' ? 'local' : rawSource === 'relay' ? 'relay' : null

  return {
    report: {
      windowEndUtc: latestWindow,
      windowEndBjLabel: formatBjDateTime(latestWindow),
      fetchedAtUtc: latest.fetched_at_utc ? String(latest.fetched_at_utc) : null,
      prevWindowEndUtc: prevWindow,
      snapshotSource,
      isLive: options.isLive,
      fallbackError: options.fallbackError,
      refreshedAtIso: nowIso,
      items
    },
    missing
  }
}
