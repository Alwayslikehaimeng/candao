import { getDb } from './schema'

/** 统一执行 SQLite 查询并返回对象数组，确保在任何异常路径释放 WASM Statement 句柄 */
export function queryAll<T = any>(sql: string, params: any[] = []): T[] {
  const db = getDb()
  if (!db) return []
  const stmt = db.prepare(sql)
  try {
    if (params.length > 0) stmt.bind(params)
    const rows: T[] = []
    while (stmt.step()) {
      rows.push(stmt.getAsObject() as T)
    }
    return rows
  } finally {
    stmt.free()
  }
}

export function queryOne<T = any>(sql: string, params: any[] = []): T | null {
  const db = getDb()
  if (!db) return null
  const stmt = db.prepare(sql)
  try {
    if (params.length > 0) stmt.bind(params)
    if (stmt.step()) {
      return stmt.getAsObject() as T
    }
    return null
  } finally {
    stmt.free()
  }
}

export function runSql(sql: string, params: any[] = []): void {
  const db = getDb()
  db.run(sql, params)
}

export function inTransaction<T>(fn: () => T): T {
  const db = getDb()
  db.run('BEGIN TRANSACTION')
  try {
    const res = fn()
    db.run('COMMIT')
    return res
  } catch (err) {
    try {
      db.run('ROLLBACK')
    } catch {}
    throw err
  }
}

/** 转义 SQLite LIKE 通配符（配合 ESCAPE '\'），防止 % / _ / \ 越界匹配 */
export function escapeLike(raw: string): string {
  return raw.replace(/[\\%_]/g, '\\$&')
}
