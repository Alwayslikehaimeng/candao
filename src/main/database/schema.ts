import type { Database, SqlJsStatic } from 'sql.js'
import { createRequire } from 'module'
import { app } from 'electron'
import { join } from 'path'
import {
  mkdirSync,
  readFileSync,
  readSync,
  existsSync,
  openSync,
  writeSync,
  fsyncSync,
  closeSync,
  renameSync,
  unlinkSync,
  statSync
} from 'fs'

const SCHEMA_VERSION = 6
const SQLITE_MAGIC = Buffer.from('SQLite format 3\0', 'ascii')

let db: Database
let dbPath: string
let saveTimer: ReturnType<typeof setTimeout> | null = null
let dirty = false

export function getDb(): Database {
  return db
}

export function getDbPath(): string {
  return dbPath
}

function isValidSqliteFile(filePath: string): boolean {
  try {
    if (!existsSync(filePath)) return false
    const st = statSync(filePath)
    if (st.size < 100) return false
    const fd = openSync(filePath, 'r')
    try {
      const header = Buffer.allocUnsafe(16)
      const n = readSyncSafe(fd, header)
      return n === 16 && header.equals(SQLITE_MAGIC)
    } finally {
      closeSync(fd)
    }
  } catch {
    return false
  }
}

function readSyncSafe(fd: number, buf: Buffer): number {
  return readSync(fd, buf, 0, buf.length, 0)
}

/** 原子写盘（Uint8Array 零拷贝 → .tmp → fsync → renameSync），杜绝断电/崩溃 0 字节毁库 */
function writeDatabaseAtomic(): void {
  if (!db || !dbPath) return
  const data = db.export()
  const tmpPath = `${dbPath}.tmp.${process.pid}`
  let fd: number | null = null
  try {
    fd = openSync(tmpPath, 'w')
    let offset = 0
    while (offset < data.byteLength) {
      offset += writeSync(fd, data, offset, data.byteLength - offset)
    }
    fsyncSync(fd)
    closeSync(fd)
    fd = null
    renameSync(tmpPath, dbPath)
    dirty = false
  } catch (err) {
    if (fd !== null) {
      try { closeSync(fd) } catch {}
    }
    try {
      if (existsSync(tmpPath)) unlinkSync(tmpPath)
    } catch {}
    throw err
  }
}

export function saveDatabase(immediate = true): void {
  if (!db || !dbPath) return
  dirty = true
  if (immediate) {
    if (saveTimer) {
      clearTimeout(saveTimer)
      saveTimer = null
    }
    writeDatabaseAtomic()
    return
  }
  if (!saveTimer) {
    saveTimer = setTimeout(() => {
      saveTimer = null
      if (dirty) {
        try {
          writeDatabaseAtomic()
        } catch (err) {
          console.error('[DB] 延迟落盘失败:', err)
        }
      }
    }, 250)
  }
}

export function flushDatabase(): void {
  if (saveTimer) {
    clearTimeout(saveTimer)
    saveTimer = null
  }
  if (dirty && db && dbPath) {
    try {
      writeDatabaseAtomic()
    } catch (err) {
      console.error('[DB] 退出刷新落盘失败:', err)
    }
  }
}

function locateWasmFile(file: string): string {
  const candidates = [
    join(__dirname, file),
    join(__dirname, '../main', file),
    join(process.cwd(), 'node_modules', 'sql.js', 'dist', file),
    join(__dirname, '../../../node_modules/sql.js/dist', file)
  ]
  for (const p of candidates) {
    if (existsSync(p)) return p
  }
  return file
}

function loadInitSqlJs(): (config?: { locateFile?: (file: string) => string }) => Promise<SqlJsStatic> {
  const nativeReq = createRequire(__filename)
  const candidates = [
    join(__dirname, 'sql-wasm.js'),
    join(__dirname, '../main/sql-wasm.js'),
    join(process.cwd(), 'node_modules', 'sql.js', 'dist', 'sql-wasm.js'),
    join(__dirname, '../../../node_modules/sql.js/dist/sql-wasm.js')
  ]
  for (const p of candidates) {
    if (existsSync(p)) {
      return nativeReq(p)
    }
  }
  return nativeReq('sql.js')
}

export async function initDatabase(): Promise<void> {
  const initSqlJs = loadInitSqlJs()
  const SQL = await initSqlJs({ locateFile: locateWasmFile })

  const dbDir = join(app.getPath('userData'))
  dbPath = join(dbDir, 'candao.db')
  mkdirSync(dbDir, { recursive: true })

  // 崩溃自愈：若主库损坏/0字节，尝试从残留的合法 .tmp 恢复
  if (!isValidSqliteFile(dbPath)) {
    const fallbackTmp = `${dbPath}.tmp`
    if (isValidSqliteFile(fallbackTmp)) {
      renameSync(fallbackTmp, dbPath)
    }
  }

  const existed = isValidSqliteFile(dbPath)
  if (existed) {
    const buffer = readFileSync(dbPath)
    db = new SQL.Database(buffer)
  } else {
    db = new SQL.Database()
  }

  db.run('PRAGMA foreign_keys = ON')

  // 快速路径：版本号已对齐时跳过全部 DDL/ALTER 迁移与启动期磁盘重写
  let currentVersion = 0
  try {
    const res = db.exec('PRAGMA user_version')
    if (res.length > 0 && res[0].values.length > 0) {
      currentVersion = Number(res[0].values[0][0] || 0)
    }
  } catch {}

  if (existed && currentVersion === SCHEMA_VERSION) {
    const coversDir = join(dbDir, 'covers')
    if (!existsSync(coversDir)) mkdirSync(coversDir, { recursive: true })
    return
  }

  // ==================== 建表与增量迁移 ====================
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

  db.run(`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT
    )
  `)

  const addColumnIfNotExists = (table: string, column: string, type: string) => {
    try {
      db.run(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`)
    } catch {}
  }

  addColumnIfNotExists('videos', 'fanza_url', 'TEXT')
  addColumnIfNotExists('videos', 'source', 'TEXT')
  addColumnIfNotExists('videos', 'video_dmm_id', 'TEXT')
  addColumnIfNotExists('videos', 'ratingCount', 'INTEGER')
  addColumnIfNotExists('videos', 'file_size', 'INTEGER')
  addColumnIfNotExists('videos', 'frame_rate', 'REAL')
  addColumnIfNotExists('videos', 'play_count', 'INTEGER DEFAULT 0')
  addColumnIfNotExists('videos', 'last_played_at', 'TEXT')
  addColumnIfNotExists('videos', 'series', 'TEXT')
  addColumnIfNotExists('videos', 'label', 'TEXT')
  addColumnIfNotExists('videos', 'video_type', 'TEXT')
  addColumnIfNotExists('videos', 'product_code', 'TEXT')

  db.run(`CREATE TABLE IF NOT EXISTS actors (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE NOT NULL)`)
  db.run(`CREATE TABLE IF NOT EXISTS tags (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE NOT NULL)`)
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
  db.run('CREATE INDEX IF NOT EXISTS idx_videos_code ON videos(code)')
  db.run('CREATE INDEX IF NOT EXISTS idx_videos_category ON videos(category)')
  db.run('CREATE INDEX IF NOT EXISTS idx_videos_rating ON videos(rating)')
  db.run('CREATE INDEX IF NOT EXISTS idx_videos_created_at ON videos(created_at)')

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
  addColumnIfNotExists('workflow_tasks', 'online_status', "TEXT NOT NULL DEFAULT 'missed'")
  addColumnIfNotExists('workflow_tasks', 'subtitle_source', 'TEXT')

  try { db.run("DELETE FROM settings WHERE key = 'lada_config'") } catch {}
  try { db.run('DELETE FROM workflow_tasks WHERE run_subtitle = 0') } catch {}
  try { db.run('ALTER TABLE workflow_tasks DROP COLUMN run_lada') } catch {}
  try { db.run('ALTER TABLE workflow_tasks DROP COLUMN lada_status') } catch {}
  try { db.run('ALTER TABLE workflow_tasks DROP COLUMN speed_or_eta') } catch {}
  try { db.run('ALTER TABLE workflow_tasks DROP COLUMN run_subtitle') } catch {}

  // FANZA 榜单表
  db.run(`CREATE TABLE IF NOT EXISTS ranking_snapshots (window_end_utc TEXT PRIMARY KEY, fetched_at_utc TEXT, source TEXT)`)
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
      maker_id TEXT,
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
  addColumnIfNotExists('ranking_works', 'maker_id', 'TEXT')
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

  // 媒体保险库与防毁片事务日志表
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
  db.run(`
    CREATE TABLE IF NOT EXISTS vault_journal (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      video_id INTEGER NOT NULL,
      op TEXT NOT NULL,
      file_path TEXT NOT NULL,
      iv_hex TEXT NOT NULL,
      head_size INTEGER NOT NULL,
      tail_size INTEGER NOT NULL,
      created_at TEXT DEFAULT (datetime('now', 'localtime'))
    )
  `)

  db.run(`PRAGMA user_version = ${SCHEMA_VERSION}`)
  saveDatabase(true)

  const coversDir = join(dbDir, 'covers')
  mkdirSync(coversDir, { recursive: true })
}

export function getCoversDir(): string {
  return join(app.getPath('userData'), 'covers')
}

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

/** 一次 IPC 批量读取多个设置键，消除前端启动期串行 IPC 瀑布 */
export function getSettingsBatch(keys: string[]): Record<string, string | null> {
  const out: Record<string, string | null> = {}
  for (const k of keys) out[k] = null
  if (!db || keys.length === 0) return out
  try {
    const placeholders = keys.map(() => '?').join(',')
    const stmt = db.prepare(`SELECT key, value FROM settings WHERE key IN (${placeholders})`)
    try {
      stmt.bind(keys)
      while (stmt.step()) {
        const row = stmt.get()
        out[String(row[0])] = row[1] as string | null
      }
    } finally {
      stmt.free()
    }
  } catch {}
  return out
}

export function setSetting(key: string, value: string, immediate = true): void {
  db.run('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', [key, value])
  saveDatabase(immediate)
}
