import { ipcMain } from 'electron'
import {
  listVideos,
  listVideoIds,
  getVideo,
  getVideoByCode,
  quickSearchVideos,
  createVideo,
  updateVideo,
  deleteVideo,
  deleteVideosBatch,
  getTagsWithCount,
  getCategoryCounts,
  listPlayHistory,
  listTopPlayedVideos,
  deletePlayHistoryItem,
  clearPlayHistory
} from '../database/video'
import { getSetting, setSetting } from '../database/schema'
import { buildPool, takeFromBag, recordPlay } from '../utils/shuffle-bag'
import type { ShuffleBag } from '../utils/shuffle-bag'
import { workflowManager } from '../workflow/workflow-manager'
import { ensurePreviewSprite } from '../utils/preview-generator'
import {
  decryptAndRestoreVideo,
  encryptVideo,
  getVaultConfig,
  getVaultRecord,
  secureDeleteVideoFiles
} from '../vault/vault-manager'
import type { DeleteVideoOptions, Video, VideoFilters } from '../../shared/types'

// ===== 随机播放池（Shuffle Bag）状态 =====
// 持久化在 settings 表（shuffle_bag_state 键），重启后恢复未完成的池
const SHUFFLE_KEY = 'shuffle_bag_state'
let shuffleBag: ShuffleBag = { pool: [], key: '', recentlyPlayed: [] }

function loadShuffleBag(): void {
  const saved = getSetting(SHUFFLE_KEY)
  if (!saved) return
  try {
    const parsed = JSON.parse(saved)
    if (Array.isArray(parsed.pool) && typeof parsed.key === 'string' && Array.isArray(parsed.recentlyPlayed)) {
      shuffleBag = {
        pool: parsed.pool.filter((v: unknown) => Number.isFinite(v)),
        key: parsed.key,
        recentlyPlayed: parsed.recentlyPlayed.filter((v: unknown) => Number.isFinite(v))
      }
      console.log(`[随机播放] 已恢复播放池（剩余 ${shuffleBag.pool.length} 个）`)
    }
  } catch {}
}

function saveShuffleBag(): void {
  setSetting(SHUFFLE_KEY, JSON.stringify(shuffleBag), false)
}

/** 规范化随机池筛选指纹：排除不影响候选集的 sortBy/sortOrder 与空值，并按键名排序 */
export function canonicalFilterKey(filters: VideoFilters = {}): string {
  const normalized: Record<string, unknown> = {}
  const keys = Object.keys(filters).sort()
  for (const k of keys) {
    if (k === 'sortBy' || k === 'sortOrder') continue
    const v = (filters as Record<string, unknown>)[k]
    if (v !== undefined && v !== null && v !== '') {
      normalized[k] = v
    }
  }
  return JSON.stringify(normalized)
}

// 从播放池取一个视频：筛选指纹变化或池耗尽时重建池
export function nextRandomVideo(filters: VideoFilters = {}): Video | null {
  const key = canonicalFilterKey(filters)
  if (shuffleBag.key !== key || shuffleBag.pool.length === 0) {
    const ids = listVideoIds(filters)
    shuffleBag = {
      pool: buildPool(ids, shuffleBag.recentlyPlayed),
      key,
      recentlyPlayed: shuffleBag.recentlyPlayed
    }
    console.log(`[随机播放] 重建播放池（共 ${ids.length} 个视频）`)
  }
  const id = takeFromBag(shuffleBag, (vid) => getVideo(vid) !== null)
  if (id == null) return null
  shuffleBag.recentlyPlayed = recordPlay(shuffleBag.recentlyPlayed, id)
  saveShuffleBag()
  return getVideo(id)
}

export function registerVideoHandlers(): void {
  loadShuffleBag()

  ipcMain.handle('video:list', (_, filters: VideoFilters) => {
    return listVideos(filters)
  })

  ipcMain.handle('video:quickSearch', (_, query: string, limit?: number) => {
    return quickSearchVideos(query, limit)
  })

  ipcMain.handle('video:get', (_, id: number) => {
    return getVideo(id)
  })

  ipcMain.handle('video:create', (_, data) => {
    const existing = getVideoByCode(data.code)
    if (existing) {
      throw new Error(`番号 ${data.code} 已存在：${existing.file_path}`)
    }
    let created = createVideo(data)
    // 若保险库开启且启用入库自动加密，则自动加密并移入伪装目录
    const vaultCfg = getVaultConfig()
    if (vaultCfg.enabled && vaultCfg.autoEncryptOnAdd) {
      const encRes = encryptVideo(created.id)
      if (!encRes.success) {
        console.warn('[Vault] 入库自动加密失败（保留原路径）:', created.code, encRes.error)
      } else {
        created = getVideo(created.id) || created
      }
    }
    // 入库后后台静默生成悬停预览雪碧图
    ensurePreviewSprite(created.id).catch(() => {})
    return created
  })

  ipcMain.handle('video:update', (_, id: number, data) => {
    return updateVideo(id, data)
  })

  ipcMain.handle('video:delete', (_, id: number, options?: DeleteVideoOptions) => {
    workflowManager.cancelByVideoId(id)
    const mode = options?.mode || 'db_only'
    const vaultRec = getVaultRecord(id)

    if (mode === 'delete_files') {
      const delRes = secureDeleteVideoFiles(id)
      if (!delRes.success) {
        throw new Error(delRes.error || '彻底删除本地文件失败')
      }
    } else if (mode === 'decrypt_restore') {
      if (vaultRec) {
        const decRes = decryptAndRestoreVideo(id, options?.restoreDir)
        if (!decRes.success) {
          throw new Error(decRes.error || '解密还原文件失败')
        }
      }
    } else if (vaultRec) {
      // 安全兜底：防止留下无法识别的加密孤儿文件，默认解密还原到原目录再删库
      const decRes = decryptAndRestoreVideo(id)
      if (!decRes.success) {
        throw new Error(decRes.error || '安全移出前解密还原失败')
      }
    }

    return deleteVideo(id)
  })

  ipcMain.handle('video:deleteBatch', (_, ids: number[], options?: DeleteVideoOptions) => {
    const mode = options?.mode || 'db_only'
    const deletedIds: number[] = []
    for (const id of ids) {
      workflowManager.cancelByVideoId(id)
      const vaultRec = getVaultRecord(id)
      if (mode === 'delete_files') {
        const delRes = secureDeleteVideoFiles(id)
        if (!delRes.success) throw new Error(delRes.error || '彻底删除本地文件失败')
      } else if (vaultRec) {
        const decRes = decryptAndRestoreVideo(id, mode === 'decrypt_restore' ? options?.restoreDir : undefined, true)
        if (!decRes.success) throw new Error(decRes.error || '解密还原文件失败')
      }
      deletedIds.push(id)
    }
    deleteVideosBatch(deletedIds)
  })

  ipcMain.handle('tag:listWithCount', () => {
    return getTagsWithCount()
  })

  ipcMain.handle('video:categoryCounts', () => {
    return getCategoryCounts()
  })

  // 观看记录
  ipcMain.handle('history:list', (_, limit?: number) => {
    return listPlayHistory(limit)
  })

  ipcMain.handle('history:topPlayed', (_, limit?: number) => {
    return listTopPlayedVideos(limit)
  })

  ipcMain.handle('history:deleteItem', (_, historyId: number) => {
    deletePlayHistoryItem(historyId)
  })

  ipcMain.handle('history:clear', () => {
    clearPlayHistory()
  })
}
