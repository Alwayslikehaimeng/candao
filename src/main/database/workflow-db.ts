import { getDb, saveDatabase } from './schema'
import type {
  WorkflowTask,
  WorkflowOverallStatus,
  WorkflowStepStatus,
  WorkflowOnlineStatus,
  WorkflowSubtitleSource,
  WorkflowStage
} from '../../shared/types'

function queryAll(sql: string, params: any[] = []): any[] {
  const db = getDb()
  const stmt = db.prepare(sql)
  try {
    if (params.length > 0) stmt.bind(params)
    const rows: any[] = []
    while (stmt.step()) {
      rows.push(stmt.getAsObject())
    }
    return rows
  } finally {
    stmt.free()
  }
}

function queryOne(sql: string, params: any[] = []): any | null {
  const rows = queryAll(sql, params)
  return rows.length > 0 ? rows[0] : null
}

function mapRow(row: any): WorkflowTask {
  const rawSub = row.subtitle_status
  const normalizedSub: WorkflowStepStatus =
    rawSub === 'running' || rawSub === 'done' || rawSub === 'failed' ? rawSub : 'pending'
  const rawOnline = row.online_status
  const normalizedOnline: WorkflowOnlineStatus =
    rawOnline === 'pending' ||
    rawOnline === 'running' ||
    rawOnline === 'hit' ||
    rawOnline === 'missed' ||
    rawOnline === 'skipped'
      ? rawOnline
      : 'missed'
  const rawSource = row.subtitle_source
  const normalizedSource: WorkflowSubtitleSource =
    rawSource === 'xunlei' || rawSource === 'yimu' ? rawSource : null
  return {
    id: Number(row.id),
    video_id: Number(row.video_id),
    video_code: row.video_code || '',
    video_title: row.video_title || row.video_code || '',
    file_path: row.file_path || '',
    cover_path: row.cover_path || null,
    subtitle_status: normalizedSub,
    online_status: normalizedOnline,
    subtitle_source: normalizedSource,
    overall_status: (row.overall_status || 'queued') as WorkflowOverallStatus,
    current_stage: (row.current_stage || null) as WorkflowStage,
    progress: Number(row.progress || 0),
    status_message: row.status_message || null,
    error_message: row.error_message || null,
    created_at: row.created_at || '',
    updated_at: row.updated_at || ''
  }
}

const BASE_SELECT = `
  SELECT
    wt.*,
    v.code AS video_code,
    v.title AS video_title,
    v.file_path AS file_path,
    v.cover_path AS cover_path
  FROM workflow_tasks wt
  JOIN videos v ON v.id = wt.video_id
`

export function listWorkflowTasks(): WorkflowTask[] {
  const rows = queryAll(`
    ${BASE_SELECT}
    ORDER BY
      CASE wt.overall_status
        WHEN 'running' THEN 0
        WHEN 'paused' THEN 1
        WHEN 'queued' THEN 2
        WHEN 'failed' THEN 3
        ELSE 4
      END ASC,
      wt.id ASC
  `)
  return rows.map(mapRow)
}

export function getWorkflowTask(id: number): WorkflowTask | null {
  const row = queryOne(`${BASE_SELECT} WHERE wt.id = ?`, [id])
  return row ? mapRow(row) : null
}

export function getNextOnlinePrecheckTasks(limit: number): WorkflowTask[] {
  if (limit <= 0) return []
  const rows = queryAll(
    `
    ${BASE_SELECT}
    WHERE wt.online_status = 'pending' AND wt.overall_status IN ('queued', 'paused')
    ORDER BY wt.id ASC
    LIMIT ?
  `,
    [limit]
  )
  return rows.map(mapRow)
}

export function getNextGpuQueuedTask(): WorkflowTask | null {
  const row = queryOne(`
    ${BASE_SELECT}
    WHERE wt.overall_status = 'queued' AND wt.online_status IN ('missed', 'skipped')
    ORDER BY wt.id ASC
    LIMIT 1
  `)
  return row ? mapRow(row) : null
}

export function enqueueWorkflowTask(
  videoId: number,
  onlineStatus: WorkflowOnlineStatus = 'pending',
  statusMessage = '等待迅雷字幕预检...',
  forceReset = false
): WorkflowTask | null {
  const db = getDb()

  // 如果该视频已存在排队中/暂停中/运行中的任务，普通入队直接返回去重；强制重制可重置非 running 的排队项
  const existing = queryOne(
    `SELECT * FROM workflow_tasks WHERE video_id = ? AND overall_status IN ('queued', 'paused', 'running') ORDER BY id DESC LIMIT 1`,
    [videoId]
  )
  if (existing) {
    if (forceReset && existing.overall_status !== 'running') {
      db.run(
        `UPDATE workflow_tasks
         SET online_status = ?,
             subtitle_status = 'pending',
             overall_status = 'queued',
             current_stage = NULL,
             progress = 0,
             status_message = ?,
             error_message = NULL,
             updated_at = datetime('now', 'localtime')
         WHERE id = ?`,
        [onlineStatus, statusMessage, existing.id]
      )
      saveDatabase()
    } else if (existing.subtitle_status === 'skipped') {
      db.run(
        `UPDATE workflow_tasks
         SET subtitle_status = 'pending', updated_at = datetime('now', 'localtime')
         WHERE id = ?`,
        [existing.id]
      )
      saveDatabase()
    }
    return getWorkflowTask(existing.id)
  }

  db.run(
    `INSERT INTO workflow_tasks (
      video_id, subtitle_status, online_status, subtitle_source, overall_status, current_stage, progress, status_message
    ) VALUES (?, 'pending', ?, NULL, 'queued', NULL, 0, ?)`,
    [videoId, onlineStatus, statusMessage]
  )
  const idRow = queryOne('SELECT last_insert_rowid() as id')
  saveDatabase()
  return idRow ? getWorkflowTask(idRow.id) : null
}

export function updateWorkflowTask(
  id: number,
  patch: Partial<{
    subtitle_status: WorkflowStepStatus
    online_status: WorkflowOnlineStatus
    subtitle_source: WorkflowSubtitleSource
    overall_status: WorkflowOverallStatus
    current_stage: WorkflowStage
    progress: number
    status_message: string | null
    error_message: string | null
  }>,
  persist = true
): void {
  const db = getDb()
  const sets: string[] = []
  const params: any[] = []

  const push = (col: string, val: any) => {
    sets.push(`${col} = ?`)
    params.push(val)
  }

  if (patch.subtitle_status !== undefined) push('subtitle_status', patch.subtitle_status)
  if (patch.online_status !== undefined) push('online_status', patch.online_status)
  if (patch.subtitle_source !== undefined) push('subtitle_source', patch.subtitle_source)
  if (patch.overall_status !== undefined) push('overall_status', patch.overall_status)
  if (patch.current_stage !== undefined) push('current_stage', patch.current_stage)
  if (patch.progress !== undefined) push('progress', Math.max(0, Math.min(100, Math.round(patch.progress))))
  if (patch.status_message !== undefined) push('status_message', patch.status_message)
  if (patch.error_message !== undefined) push('error_message', patch.error_message)

  if (sets.length === 0) return
  sets.push(`updated_at = datetime('now', 'localtime')`)
  params.push(id)

  db.run(`UPDATE workflow_tasks SET ${sets.join(', ')} WHERE id = ?`, params)
  if (persist) saveDatabase()
}

/** 启动时恢复异常中断的快通道预检任务与慢通道 GPU 任务 */
export function recoverInterruptedTasks(): number {
  const db = getDb()
  let recovered = 0

  // 1. 恢复中断的快通道在线预检任务（仅限未结束/未取消任务）
  const fastRows = queryAll(
    `SELECT * FROM workflow_tasks WHERE online_status = 'running' AND overall_status IN ('queued', 'paused')`
  )
  for (const row of fastRows) {
    db.run(
      `UPDATE workflow_tasks
       SET online_status = 'pending',
           current_stage = NULL,
           status_message = '上次迅雷预检中断，重新检索...',
           updated_at = datetime('now', 'localtime')
       WHERE id = ?`,
      [row.id]
    )
    recovered++
  }

  // 2. 恢复中断的慢通道 GPU 任务（保持原 online_status，避免重复搜迅雷）
  const runningRows = queryAll(`SELECT * FROM workflow_tasks WHERE overall_status = 'running'`)
  for (const row of runningRows) {
    const nextSub = row.subtitle_status === 'done' ? 'done' : 'pending'
    db.run(
      `UPDATE workflow_tasks
       SET overall_status = 'queued',
           subtitle_status = ?,
           current_stage = NULL,
           progress = 0,
           status_message = '上次运行已中断，等待自动续跑...',
           updated_at = datetime('now', 'localtime')
       WHERE id = ?`,
      [nextSub, row.id]
    )
    recovered++
  }

  if (recovered > 0) saveDatabase()
  return recovered
}

export function deleteWorkflowTask(id: number): void {
  const db = getDb()
  db.run('DELETE FROM workflow_tasks WHERE id = ?', [id])
  saveDatabase()
}

export function clearFinishedWorkflowTasks(): void {
  const db = getDb()
  db.run(`DELETE FROM workflow_tasks WHERE overall_status IN ('done', 'cancelled')`)
  saveDatabase()
}
