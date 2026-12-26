import { ipcMain } from 'electron'
import {
  getRankingAvailablePeriods,
  getDailyRankingReport,
  getWeeklyRankingReport
} from '../database/ranking-db'
import { rankingManager } from '../ranking/ranking-manager'
import { rankingTranslator } from '../ranking/ranking-translator'
import type { RankingConfig } from '../../shared/types'

export function registerRankingHandlers(): void {
  ipcMain.handle('ranking:getStatus', () => {
    return rankingManager.getStatus()
  })

  ipcMain.handle('ranking:saveConfig', (_, patch: Partial<RankingConfig>) => {
    return rankingManager.updateConfig(patch)
  })

  ipcMain.handle('ranking:syncNow', async (_, force = false) => {
    const result = await rankingManager.triggerRelaySync(force)
    return { result, status: rankingManager.getStatus() }
  })

  ipcMain.handle('ranking:crawlNow', async () => {
    const result = await rankingManager.triggerLocalCrawl()
    return { result, status: rankingManager.getStatus() }
  })

  ipcMain.handle('ranking:getAvailablePeriods', () => {
    return getRankingAvailablePeriods()
  })

  ipcMain.handle('ranking:getDaily', (_, dateStr: string) => {
    const { report, missing } = getDailyRankingReport(dateStr)
    // 异步触发缺失译文补全，不阻塞榜单返回
    rankingTranslator.enqueueMissing(missing)
    return report
  })

  ipcMain.handle('ranking:getWeekly', (_, weekKey: string) => {
    const { report, missing } = getWeeklyRankingReport(weekKey)
    rankingTranslator.enqueueMissing(missing)
    return report
  })

  ipcMain.handle('ranking:getRealtime', (_, options?: { skipCrawl?: boolean }) => {
    return rankingManager.getRealtimeReport(options)
  })
}
