import { saveDatabase } from './schema'
import { queryAll, queryOne, runSql, inTransaction, escapeLike } from './db-helpers'
import { existsSync, unlinkSync } from 'fs'
import { join } from 'path'
import { app } from 'electron'
import { runQuickVideoSearch, type SearchableVideoRecord } from '../utils/video-search'
import type {
  Video,
  VideoCategory,
  VideoFilters,
  Actor,
  Tag,
  TagWithCount,
  SampleImage,
  PlayHistoryItem,
  QuickSearchResponse
} from '../../shared/types'

const ALLOWED_SORT_COLUMNS = new Set([
  'created_at', 'release_date', 'rating', 'title', 'duration', 'series', 'play_count', 'last_played_at'
])
const ALLOWED_UPDATE_COLUMNS = new Set([
  'code', 'category', 'title', 'cover_path', 'file_path', 'duration', 'resolution',
  'release_date', 'maker', 'director', 'rating', 'ratingCount', 'description',
  'fanza_url', 'series', 'label', 'video_type', 'product_code', 'source',
  'video_dmm_id', 'file_size', 'frame_rate'
])

function getLastInsertRowId(): number {
  const result = queryOne<{ id: number }>('SELECT last_insert_rowid() as id')
  return result ? result.id : 0
}

function buildListSql(filters: VideoFilters = {}): { sql: string; params: any[] } {
  const needActorJoin = Boolean(filters.keyword || filters.actor)
  const needTagJoin = Boolean(filters.keyword || filters.tag)

  let sql = `SELECT ${needActorJoin || needTagJoin ? 'DISTINCT ' : ''}v.* FROM videos v`
  if (needActorJoin) {
    sql += ` LEFT JOIN video_actors va ON v.id = va.video_id LEFT JOIN actors a ON va.actor_id = a.id`
  }
  if (needTagJoin) {
    sql += ` LEFT JOIN video_tags vt ON v.id = vt.video_id LEFT JOIN tags t ON vt.tag_id = t.id`
  }

  const conditions: string[] = []
  const params: any[] = []

  if (filters.keyword) {
    conditions.push(`(v.code LIKE ? ESCAPE '\\' OR v.title LIKE ? ESCAPE '\\' OR a.name LIKE ? ESCAPE '\\' OR t.name LIKE ? ESCAPE '\\')`)
    const kw = `%${escapeLike(filters.keyword)}%`
    params.push(kw, kw, kw, kw)
  }
  if (filters.category) {
    conditions.push(`v.category = ?`)
    params.push(filters.category)
  }
  if (filters.actor) {
    conditions.push(`a.name LIKE ? ESCAPE '\\'`)
    params.push(`%${escapeLike(filters.actor)}%`)
  }
  if (filters.tag) {
    conditions.push(`t.name LIKE ? ESCAPE '\\'`)
    params.push(`%${escapeLike(filters.tag)}%`)
  }
  if (filters.minRating !== undefined) {
    conditions.push(`v.rating >= ?`)
    params.push(filters.minRating)
  }
  if (filters.maxRating !== undefined) {
    conditions.push(`v.rating <= ?`)
    params.push(filters.maxRating)
  }
  if (filters.startDate) {
    conditions.push(`v.release_date >= ?`)
    params.push(filters.startDate)
  }
  if (filters.endDate) {
    conditions.push(`v.release_date <= ?`)
    params.push(filters.endDate)
  }

  if (conditions.length > 0) {
    sql += ` WHERE ${conditions.join(' AND ')}`
  }

  const sortBy = filters.sortBy && ALLOWED_SORT_COLUMNS.has(filters.sortBy) ? filters.sortBy : 'created_at'
  const sortOrder = filters.sortOrder === 'asc' ? 'asc' : 'desc'
  if (sortBy === 'play_count') {
    sql += ` ORDER BY COALESCE(v.play_count, 0) ${sortOrder}, v.last_played_at DESC`
  } else {
    sql += ` ORDER BY v.${sortBy} ${sortOrder}`
  }

  return { sql, params }
}

function getVideoVaultMeta(videoId: number): {
  is_encrypted: boolean
  original_filename: string | null
  vault_subtitle_count: number
} {
  const row = queryOne<{ encrypted: number; original_filename: string }>(
    'SELECT encrypted, original_filename FROM video_vault WHERE video_id = ? AND encrypted = 1',
    [videoId]
  )
  if (!row) {
    return { is_encrypted: false, original_filename: null, vault_subtitle_count: 0 }
  }
  const subRow = queryOne<{ cnt: number }>(
    'SELECT COUNT(*) as cnt FROM video_subtitles WHERE video_id = ?',
    [videoId]
  )
  return {
    is_encrypted: true,
    original_filename: row.original_filename || null,
    vault_subtitle_count: subRow?.cnt || 0
  }
}

/**
 * 批量水合关联数据（固定 5 次 SQL + O(N) 哈希归并，彻底消灭 5N+1 查询风暴）
 */
export function listVideos(filters: VideoFilters = {}): Video[] {
  const { sql, params } = buildListSql(filters)
  const videos = queryAll<Video>(sql, params)
  if (videos.length === 0) return []

  const idSet = new Set<number>(videos.map((v) => v.id))

  const actorsByVideo = new Map<number, Actor[]>()
  for (const r of queryAll<{ video_id: number; id: number; name: string }>(
    'SELECT va.video_id, a.id, a.name FROM video_actors va JOIN actors a ON a.id = va.actor_id'
  )) {
    if (!idSet.has(r.video_id)) continue
    let list = actorsByVideo.get(r.video_id)
    if (!list) { list = []; actorsByVideo.set(r.video_id, list) }
    list.push({ id: r.id, name: r.name })
  }

  const tagsByVideo = new Map<number, Tag[]>()
  for (const r of queryAll<{ video_id: number; id: number; name: string }>(
    'SELECT vt.video_id, t.id, t.name FROM video_tags vt JOIN tags t ON t.id = vt.tag_id'
  )) {
    if (!idSet.has(r.video_id)) continue
    let list = tagsByVideo.get(r.video_id)
    if (!list) { list = []; tagsByVideo.set(r.video_id, list) }
    list.push({ id: r.id, name: r.name })
  }

  const samplesByVideo = new Map<number, SampleImage[]>()
  for (const r of queryAll<SampleImage>('SELECT * FROM sample_images ORDER BY sort_order')) {
    if (!idSet.has(r.video_id)) continue
    let list = samplesByVideo.get(r.video_id)
    if (!list) { list = []; samplesByVideo.set(r.video_id, list) }
    list.push(r)
  }

  const vaultByVideo = new Map<number, string | null>()
  for (const r of queryAll<{ video_id: number; original_filename: string }>(
    'SELECT video_id, original_filename FROM video_vault WHERE encrypted = 1'
  )) {
    if (idSet.has(r.video_id)) vaultByVideo.set(r.video_id, r.original_filename || null)
  }

  const subCountByVideo = new Map<number, number>()
  if (vaultByVideo.size > 0) {
    for (const r of queryAll<{ video_id: number; cnt: number }>(
      'SELECT video_id, COUNT(*) as cnt FROM video_subtitles GROUP BY video_id'
    )) {
      if (vaultByVideo.has(r.video_id)) subCountByVideo.set(r.video_id, Number(r.cnt || 0))
    }
  }

  return videos.map((v) => {
    const isEnc = vaultByVideo.has(v.id)
    return {
      ...v,
      actors: actorsByVideo.get(v.id) || [],
      tags: tagsByVideo.get(v.id) || [],
      sample_images: samplesByVideo.get(v.id) || [],
      is_encrypted: isEnc,
      original_filename: isEnc ? vaultByVideo.get(v.id) ?? null : null,
      vault_subtitle_count: isEnc ? subCountByVideo.get(v.id) || 0 : 0
    }
  })
}

export function listVideoIds(filters: VideoFilters = {}): number[] {
  const { sql, params } = buildListSql(filters)
  const rows = queryAll<{ id: number }>(sql.replace(/^SELECT (DISTINCT )?v\.\*/, 'SELECT $1v.id'), params)
  return rows.map((r) => r.id)
}

export function getVideo(id: number): Video | null {
  const video = queryOne<Video>('SELECT * FROM videos WHERE id = ?', [id])
  if (!video) return null
  return {
    ...video,
    actors: getVideoActors(id),
    tags: getVideoTags(id),
    sample_images: getVideoSampleImages(id),
    ...getVideoVaultMeta(id)
  }
}

export function getVideoByCode(code: string): Video | null {
  return queryOne<Video>('SELECT * FROM videos WHERE code = ?', [code])
}

/**
 * 全库智能快捷搜索（用于快速查重“有没有这部片”，不受当前分类限制，支持番号自动归一化、DMM/JavBus 链接、文件名与演员/标题兜底）
 */
export function quickSearchVideos(rawQuery: string, limit = 15): QuickSearchResponse {
  const trimmed = (rawQuery || '').trim()
  if (!trimmed) {
    return {
      query: '',
      parsedCode: null,
      hasExactMatch: false,
      totalMatches: 0,
      items: []
    }
  }

  const rows = queryAll<{
    id: number
    code: string
    product_code: string | null
    video_dmm_id: string | null
    category: VideoCategory
    title: string | null
    cover_path: string | null
    file_path: string | null
    duration: number | null
    release_date: string | null
    rating: number | null
  }>(
    `SELECT id, code, product_code, video_dmm_id, category, title, cover_path, file_path, duration, release_date, rating
     FROM videos`
  )

  if (rows.length === 0) {
    return runQuickVideoSearch([], trimmed, limit)
  }

  const actorsByVideo = new Map<number, string[]>()
  for (const r of queryAll<{ video_id: number; name: string }>(
    'SELECT va.video_id, a.name FROM video_actors va JOIN actors a ON a.id = va.actor_id'
  )) {
    let list = actorsByVideo.get(r.video_id)
    if (!list) { list = []; actorsByVideo.set(r.video_id, list) }
    list.push(r.name)
  }

  const tagsByVideo = new Map<number, string[]>()
  for (const r of queryAll<{ video_id: number; name: string }>(
    'SELECT vt.video_id, t.name FROM video_tags vt JOIN tags t ON t.id = vt.tag_id'
  )) {
    let list = tagsByVideo.get(r.video_id)
    if (!list) { list = []; tagsByVideo.set(r.video_id, list) }
    list.push(r.name)
  }

  const encryptedSet = new Set<number>()
  for (const r of queryAll<{ video_id: number }>('SELECT video_id FROM video_vault WHERE encrypted = 1')) {
    encryptedSet.add(r.video_id)
  }

  const records: SearchableVideoRecord[] = rows.map((row) => ({
    ...row,
    is_encrypted: encryptedSet.has(row.id),
    actors: actorsByVideo.get(row.id) || [],
    tags: tagsByVideo.get(row.id) || []
  }))

  return runQuickVideoSearch(records, trimmed, limit)
}

export function getCategoryCounts(): Record<string, number> {
  const rows = queryAll<{ category: string; count: number }>('SELECT category, COUNT(*) as count FROM videos GROUP BY category')
  const result: Record<string, number> = { av: 0, fc2: 0, other: 0 }
  for (const row of rows) {
    result[row.category] = row.count
  }
  result.all = result.av + result.fc2 + result.other
  return result
}

export function getTagsWithCount(): TagWithCount[] {
  return queryAll<TagWithCount>(`
    SELECT t.id, t.name, COUNT(vt.video_id) as count
    FROM tags t
    JOIN video_tags vt ON t.id = vt.tag_id
    JOIN videos v ON vt.video_id = v.id
    GROUP BY t.id
    HAVING count > 0
    ORDER BY count DESC
  `)
}

export function createVideo(data: {
  code: string
  category: string
  title?: string
  cover_path?: string
  file_path: string
  duration?: number
  resolution?: string
  release_date?: string
  maker?: string
  director?: string
  rating?: number
  description?: string
  fanza_url?: string
  series?: string
  label?: string
  video_type?: string
  product_code?: string
  file_size?: number
  frame_rate?: number
  actors?: string[]
  tags?: string[]
}): Video {
  const videoId = inTransaction(() => {
    runSql(
      `INSERT INTO videos (code, category, title, cover_path, file_path, duration, resolution, release_date, maker, director, rating, description, fanza_url, series, label, video_type, product_code, file_size, frame_rate)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        data.code,
        data.category,
        data.title || null,
        data.cover_path || null,
        data.file_path,
        data.duration || null,
        data.resolution || null,
        data.release_date || null,
        data.maker || null,
        data.director || null,
        data.rating || null,
        data.description || null,
        data.fanza_url || null,
        data.series || null,
        data.label || null,
        data.video_type || null,
        data.product_code || null,
        data.file_size || null,
        data.frame_rate || null
      ]
    )
    const id = getLastInsertRowId()
    if (data.actors?.length) setVideoActors(id, data.actors)
    if (data.tags?.length) setVideoTags(id, data.tags)
    return id
  })

  saveDatabase(true)
  return getVideo(videoId)!
}

export function updateVideo(
  id: number,
  data: Partial<{
    code: string
    category: string
    title: string
    cover_path: string
    file_path: string
    duration: number
    resolution: string
    release_date: string
    maker: string
    director: string
    rating: number
    description: string
    fanza_url: string
    series: string
    label: string
    video_type: string
    product_code: string
    source: string
    file_size: number
    frame_rate: number
    actors: string[]
    tags: string[]
  }>
): Video {
  inTransaction(() => {
    const fields: string[] = []
    const values: any[] = []

    for (const [key, value] of Object.entries(data)) {
      if (key === 'actors' || key === 'tags') continue
      if (!ALLOWED_UPDATE_COLUMNS.has(key)) continue
      if (value !== undefined) {
        fields.push(`${key} = ?`)
        values.push(value)
      }
    }

    if (fields.length > 0) {
      fields.push(`updated_at = datetime('now', 'localtime')`)
      values.push(id)
      runSql(`UPDATE videos SET ${fields.join(', ')} WHERE id = ?`, values)
    }
    if (data.actors !== undefined) setVideoActors(id, data.actors)
    if (data.tags !== undefined) setVideoTags(id, data.tags)
  })

  saveDatabase(true)
  return getVideo(id)!
}

function cleanupVideoAssets(id: number): void {
  const video = queryOne<{ cover_path: string | null }>('SELECT cover_path FROM videos WHERE id = ?', [id])
  const samples = queryAll<{ local_path: string | null }>('SELECT local_path FROM sample_images WHERE video_id = ?', [id])

  if (video?.cover_path && existsSync(video.cover_path)) {
    try { unlinkSync(video.cover_path) } catch {}
  }
  for (const sample of samples) {
    if (sample.local_path && existsSync(sample.local_path)) {
      try { unlinkSync(sample.local_path) } catch {}
    }
  }
  try {
    const previewPath = join(app.getPath('userData'), 'previews', `${id}.jpg`)
    if (existsSync(previewPath)) unlinkSync(previewPath)
  } catch {}
}

export function deleteVideo(id: number, persist = true): void {
  cleanupVideoAssets(id)
  runSql('DELETE FROM videos WHERE id = ?', [id])
  if (persist) saveDatabase(true)
}

export function deleteVideosBatch(ids: number[]): void {
  if (ids.length === 0) return
  inTransaction(() => {
    for (const id of ids) {
      cleanupVideoAssets(id)
      runSql('DELETE FROM videos WHERE id = ?', [id])
    }
  })
  saveDatabase(true)
}

function getVideoActors(videoId: number): Actor[] {
  return queryAll<Actor>(
    'SELECT a.* FROM actors a JOIN video_actors va ON a.id = va.actor_id WHERE va.video_id = ?',
    [videoId]
  )
}

function getVideoTags(videoId: number): Tag[] {
  return queryAll<Tag>(
    'SELECT t.* FROM tags t JOIN video_tags vt ON t.id = vt.tag_id WHERE vt.video_id = ?',
    [videoId]
  )
}

function getVideoSampleImages(videoId: number): SampleImage[] {
  return queryAll<SampleImage>(
    'SELECT * FROM sample_images WHERE video_id = ? ORDER BY sort_order',
    [videoId]
  )
}

function setVideoActors(videoId: number, actorNames: string[]): void {
  runSql('DELETE FROM video_actors WHERE video_id = ?', [videoId])
  for (const name of actorNames) {
    runSql('INSERT OR IGNORE INTO actors (name) VALUES (?)', [name])
    const actor = queryOne<{ id: number }>('SELECT id FROM actors WHERE name = ?', [name])
    if (actor) {
      runSql('INSERT OR IGNORE INTO video_actors (video_id, actor_id) VALUES (?, ?)', [videoId, actor.id])
    }
  }
}

function setVideoTags(videoId: number, tagNames: string[]): void {
  runSql('DELETE FROM video_tags WHERE video_id = ?', [videoId])
  for (const name of tagNames) {
    runSql('INSERT OR IGNORE INTO tags (name) VALUES (?)', [name])
    const tag = queryOne<{ id: number }>('SELECT id FROM tags WHERE name = ?', [name])
    if (tag) {
      runSql('INSERT OR IGNORE INTO video_tags (video_id, tag_id) VALUES (?, ?)', [videoId, tag.id])
    }
  }
}

export function addSampleImages(videoId: number, images: { url?: string; local_path?: string }[]): void {
  inTransaction(() => {
    for (let i = 0; i < images.length; i++) {
      runSql(
        'INSERT INTO sample_images (video_id, url, local_path, sort_order) VALUES (?, ?, ?, ?)',
        [videoId, images[i].url || null, images[i].local_path || null, i]
      )
    }
  })
  saveDatabase(true)
}

export function recordVideoPlayByPath(filePath: string): void {
  if (!filePath) return
  const row = queryOne<{ id: number }>('SELECT id FROM videos WHERE file_path = ?', [filePath])
  if (!row) return
  recordVideoPlayById(row.id)
}

export function recordVideoPlayById(id: number): void {
  if (!id) return
  inTransaction(() => {
    runSql(
      `UPDATE videos SET play_count = COALESCE(play_count, 0) + 1, last_played_at = datetime('now', 'localtime') WHERE id = ?`,
      [id]
    )
    runSql(`INSERT INTO play_history (video_id, played_at) VALUES (?, datetime('now', 'localtime'))`, [id])
  })
  saveDatabase(false)
}

export function listPlayHistory(limit = 200): PlayHistoryItem[] {
  const rows = queryAll<PlayHistoryItem>(
    `SELECT
       h.id AS history_id,
       h.video_id,
       h.played_at,
       v.code,
       v.category,
       v.title,
       v.cover_path,
       v.file_path,
       v.duration,
       v.rating,
       COALESCE(v.play_count, 0) AS play_count
     FROM play_history h
     JOIN videos v ON v.id = h.video_id
     ORDER BY h.played_at DESC, h.id DESC
     LIMIT ?`,
    [limit]
  )
  if (rows.length > 0) return rows

  return queryAll<PlayHistoryItem>(
    `SELECT
       0 AS history_id,
       v.id AS video_id,
       v.last_played_at AS played_at,
       v.code,
       v.category,
       v.title,
       v.cover_path,
       v.file_path,
       v.duration,
       v.rating,
       COALESCE(v.play_count, 0) AS play_count
     FROM videos v
     WHERE v.last_played_at IS NOT NULL
     ORDER BY v.last_played_at DESC
     LIMIT ?`,
    [limit]
  )
}

export function listTopPlayedVideos(limit = 100): PlayHistoryItem[] {
  return queryAll<PlayHistoryItem>(
    `SELECT
       0 AS history_id,
       v.id AS video_id,
       COALESCE(v.last_played_at, '') AS played_at,
       v.code,
       v.category,
       v.title,
       v.cover_path,
       v.file_path,
       v.duration,
       v.rating,
       COALESCE(v.play_count, 0) AS play_count
     FROM videos v
     WHERE COALESCE(v.play_count, 0) > 0
     ORDER BY COALESCE(v.play_count, 0) DESC, v.last_played_at DESC
     LIMIT ?`,
    [limit]
  )
}

export function deletePlayHistoryItem(historyId: number): void {
  if (!historyId) return
  runSql('DELETE FROM play_history WHERE id = ?', [historyId])
  saveDatabase(false)
}

export function clearPlayHistory(): void {
  inTransaction(() => {
    runSql('DELETE FROM play_history')
    runSql('UPDATE videos SET play_count = 0, last_played_at = NULL')
  })
  saveDatabase(true)
}
