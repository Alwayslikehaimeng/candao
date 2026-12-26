import { ipcMain } from 'electron'
import {
  listVideos,
  listVideoIds,
  getVideo,
  getVideoByCode,
  createVideo,
  updateVideo,
  deleteVideo,
  getRandomVideo,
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
import type { Video, VideoFilters } from '../../shared/types'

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
  setSetting(SHUFFLE_KEY, JSON.stringify(shuffleBag))
}

// 从播放池取一个视频：筛选指纹变化或池耗尽时重建池
export function nextRandomVideo(filters: VideoFilters = {}): Video | null {
  const key = JSON.stringify(filters)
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

  ipcMain.handle('video:get', (_, id: number) => {
    return getVideo(id)
  })

  ipcMain.handle('video:create', (_, data) => {
    const existing = getVideoByCode(data.code)
    if (existing) {
      throw new Error(`番号 ${data.code} 已存在：${existing.file_path}`)
    }
    const created = createVideo(data)
    // 入库后后台静默生成悬停预览雪碧图
    ensurePreviewSprite(created.id).catch(() => {})
    return created
  })

  ipcMain.handle('video:update', (_, id: number, data) => {
    return updateVideo(id, data)
  })

  ipcMain.handle('video:delete', (_, id: number) => {
    workflowManager.cancelByVideoId(id)
    return deleteVideo(id)
  })

  ipcMain.handle('video:random', () => {
    return getRandomVideo()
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
