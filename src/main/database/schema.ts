import initSqlJs, { Database } from 'sql.js'
import { app } from 'electron'
import { join } from 'path'
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'fs'

let db: Database
let dbPath: string

export function getDb(): Database {
  return db
}

export async function initDatabase(): Promise<void> {
  const SQL = await initSqlJs()

  const dbDir = join(app.getPath('userData'))
  dbPath = join(dbDir, 'candao.db')

  // 确保目录存在
  mkdirSync(dbDir, { recursive: true })

  // 如果数据库文件存在，加载它
  if (existsSync(dbPath)) {
    const buffer = readFileSync(dbPath)
    db = new SQL.Database(buffer)
  } else {
    db = new SQL.Database()
  }

  // 启用外键约束
  db.run('PRAGMA foreign_keys = ON')

  // 创建表
  db.run(`
    CREATE TABLE IF NOT EXISTS videos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT UNIQUE NOT NULL,
      category TEXT NOT NULL CHECK(category IN ('av', 'fc2', 'other')),
      title TEXT,
      cover_path TEXT,
      file_path TEXT NOT NULL,
      duration INTEGER,
      resolution TEXT,
      release_date TEXT,
      maker TEXT,
      director TEXT,
      rating REAL,
      description TEXT,
      fanza_url TEXT,
      created_at TEXT DEFAULT (datetime('now', 'localtime')),
      updated_at TEXT DEFAULT (datetime('now', 'localtime'))
    )
  `)

  // 创建设置表
  db.run(`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT
    )
  `)

  // 自动迁移：给旧表添加新列
  const addColumnIfNotExists = (table: string, column: string, type: string) => {
    try {
      db.run(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`)
      console.log(`[DB] 添加列: ${table}.${column}`)
    } catch {
      // 列已存在，忽略
    }
  }
  addColumnIfNotExists('videos', 'fanza_url', 'TEXT')
  addColumnIfNotExists('videos', 'source', 'TEXT')
  addColumnIfNotExists('videos', 'video_dmm_id', 'TEXT')
  addColumnIfNotExists('videos', 'ratingCount', 'INTEGER')
  addColumnIfNotExists('videos', 'file_size', 'INTEGER')
  addColumnIfNotExists('videos', 'frame_rate', 'REAL')
  addColumnIfNotExists('videos', 'play_count', 'INTEGER DEFAULT 0')
  addColumnIfNotExists('videos', 'last_played_at', 'TEXT')

  db.run(`
    CREATE TABLE IF NOT EXISTS actors (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT UNIQUE NOT NULL
    )
  `)

  db.run(`
    CREATE TABLE IF NOT EXISTS tags (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT UNIQUE NOT NULL
    )
  `)

  db.run(`
    CREATE TABLE IF NOT EXISTS video_actors (
      video_id INTEGER NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
      actor_id INTEGER NOT NULL REFERENCES actors(id) ON DELETE CASCADE,
      PRIMARY KEY (video_id, actor_id)
    )
  `)

  db.run(`
    CREATE TABLE IF NOT EXISTS video_tags (
      video_id INTEGER NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
      tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
      PRIMARY KEY (video_id, tag_id)
    )
  `)

  db.run(`
    CREATE TABLE IF NOT EXISTS sample_images (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      video_id INTEGER NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
      url TEXT,
      local_path TEXT,
      sort_order INTEGER DEFAULT 0
    )
  `)

  db.run(`
    CREATE TABLE IF NOT EXISTS play_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      video_id INTEGER NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
      played_at TEXT DEFAULT (datetime('now', 'localtime'))
    )
  `)
  db.run('CREATE INDEX IF NOT EXISTS idx_play_history_played_at ON play_history(played_at DESC)')
  db.run('CREATE INDEX IF NOT EXISTS idx_play_history_video_id ON play_history(video_id)')

  // 创建索引
  db.run('CREATE INDEX IF NOT EXISTS idx_videos_code ON videos(code)')
  db.run('CREATE INDEX IF NOT EXISTS idx_videos_category ON videos(category)')
  db.run('CREATE INDEX IF NOT EXISTS idx_videos_rating ON videos(rating)')
  db.run('CREATE INDEX IF NOT EXISTS idx_videos_created_at ON videos(created_at)')

  // 数据库迁移：添加新列
  addColumnIfNotExists('videos', 'series', 'TEXT')
  addColumnIfNotExists('videos', 'label', 'TEXT')
  addColumnIfNotExists('videos', 'video_type', 'TEXT')
  addColumnIfNotExists('videos', 'product_code', 'TEXT')

  // 喰译字幕队列持久化表
  db.run(`
    CREATE TABLE IF NOT EXISTS workflow_tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      video_id INTEGER NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
      subtitle_status TEXT NOT NULL DEFAULT 'pending',
      overall_status TEXT NOT NULL DEFAULT 'queued',
      current_stage TEXT,
      progress INTEGER NOT NULL DEFAULT 0,
      status_message TEXT,
      error_message TEXT,
      created_at TEXT DEFAULT (datetime('now', 'localtime')),
      updated_at TEXT DEFAULT (datetime('now', 'localtime'))
    )
  `)
  db.run('CREATE INDEX IF NOT EXISTS idx_workflow_tasks_video_id ON workflow_tasks(video_id)')
  db.run('CREATE INDEX IF NOT EXISTS idx_workflow_tasks_status ON workflow_tasks(overall_status)')

  // 快慢双通道在线预检与字幕来源字段增量迁移（存量任务默认 missed 直接走 GPU）
  addColumnIfNotExists('workflow_tasks', 'online_status', "TEXT NOT NULL DEFAULT 'missed'")
  addColumnIfNotExists('workflow_tasks', 'subtitle_source', 'TEXT')

  // 存量数据库平滑迁移：清理历史遗留配置、无效任务与已废弃字段（幂等保护）
  try { db.run("DELETE FROM settings WHERE key = 'lada_config'") } catch {}
  try { db.run('DELETE FROM workflow_tasks WHERE run_subtitle = 0') } catch {}
  try { db.run('ALTER TABLE workflow_tasks DROP COLUMN run_lada') } catch {}
  try { db.run('ALTER TABLE workflow_tasks DROP COLUMN lada_status') } catch {}
  try { db.run('ALTER TABLE workflow_tasks DROP COLUMN speed_or_eta') } catch {}
  try { db.run('ALTER TABLE workflow_tasks DROP COLUMN run_subtitle') } catch {}

  // ==================== FANZA 榜单模块新表 ====================
  db.run(`
    CREATE TABLE IF NOT EXISTS ranking_snapshots (
      window_end_utc TEXT PRIMARY KEY,
      fetched_at_utc TEXT,
      source TEXT
    )
  `)

  db.run(`
    CREATE TABLE IF NOT EXISTS ranking_items (
      window_end_utc TEXT,
      rank INTEGER,
      work_id TEXT,
      wishlist INTEGER,
      review_avg REAL,
      review_total INTEGER,
      price_effective INTEGER,
      price_regular INTEGER,
      sale_name TEXT,
      sale_end_at TEXT,
      PRIMARY KEY (window_end_utc, work_id)
    )
  `)

  db.run(`
    CREATE TABLE IF NOT EXISTS ranking_works (
      id TEXT PRIMARY KEY,
      title TEXT,
      actresses TEXT,
      genres TEXT,
      package_medium TEXT,
      package_large TEXT,
      url TEXT,
      exclusive INTEGER,
      release_status TEXT
    )
  `)

  db.run(`
    CREATE TABLE IF NOT EXISTS ranking_translations (
      kind TEXT,
      source_text TEXT,
      zh_text TEXT,
      PRIMARY KEY (kind, source_text)
    )
  `)

  db.run('CREATE INDEX IF NOT EXISTS idx_ranking_items_work_id ON ranking_items(work_id)')
  db.run('CREATE INDEX IF NOT EXISTS idx_ranking_items_window_rank ON ranking_items(window_end_utc, rank)')

  // ==================== 媒体保险库（伪装加密与防删）表 ====================
  db.run(`
    CREATE TABLE IF NOT EXISTS video_vault (
      video_id INTEGER PRIMARY KEY REFERENCES videos(id) ON DELETE CASCADE,
      encrypted INTEGER NOT NULL DEFAULT 1,
      vault_path TEXT NOT NULL,
      original_path TEXT NOT NULL,
      original_filename TEXT NOT NULL,
      original_ext TEXT NOT NULL,
      file_size INTEGER NOT NULL,
      iv_hex TEXT NOT NULL,
      head_size INTEGER NOT NULL,
      tail_size INTEGER NOT NULL,
      encrypted_at TEXT DEFAULT (datetime('now', 'localtime'))
    )
  `)

  db.run(`
    CREATE TABLE IF NOT EXISTS video_subtitles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      video_id INTEGER NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
      vault_path TEXT NOT NULL,
      original_filename TEXT NOT NULL,
      original_ext TEXT NOT NULL,
      iv_hex TEXT NOT NULL,
      file_size INTEGER NOT NULL,
      is_default INTEGER NOT NULL DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now', 'localtime'))
    )
  `)
  db.run('CREATE INDEX IF NOT EXISTS idx_video_subtitles_video_id ON video_subtitles(video_id)')

  // 保存数据库
  saveDatabase()

  // 确保 covers 目录存在
  const coversDir = join(app.getPath('userData'), 'covers')
  mkdirSync(coversDir, { recursive: true })
}

export function saveDatabase(): void {
  if (db && dbPath) {
    const data = db.export()
    writeFileSync(dbPath, Buffer.from(data))
  }
}

export function getCoversDir(): string {
  return join(app.getPath('userData'), 'covers')
}

// 设置读写（参数绑定，防止 SQL 注入并确保释放语句句柄）
export function getSetting(key: string): string | null {
  try {
    const stmt = db.prepare('SELECT value FROM settings WHERE key = ?')
    try {
      stmt.bind([key])
      if (stmt.step()) {
        const row = stmt.get()
        return row[0] as string | null
      }
    } finally {
      stmt.free()
    }
  } catch {}
  return null
}

export function setSetting(key: string, value: string): void {
  db.run('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', [key, value])
  saveDatabase()
}
