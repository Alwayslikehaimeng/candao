import { ipcMain, dialog, BrowserWindow } from 'electron'
import { workflowManager } from '../workflow/workflow-manager'
import {
  getWorkflowGeneralConfig,
  saveWorkflowGeneralConfig,
  getYiMuConfig,
  saveYiMuConfig,
  probeYiMuCapabilities
} from '../workflow/workflow-config'
import type { EnqueueOptions, WorkflowGeneralConfig, YiMuConfig } from '../../shared/types'

export function registerWorkflowHandlers(): void {
  // 队列控制
  ipcMain.handle('workflow:getSnapshot', () => workflowManager.getSnapshot())

  ipcMain.handle('workflow:enqueue', (_, videoIds: number[], options?: EnqueueOptions) => {
    return workflowManager.enqueue(videoIds, options)
  })

  ipcMain.handle('workflow:checkSubtitle', (_, filePath: string) => {
    if (typeof filePath !== 'string' || !filePath.trim()) {
      return { exists: false, path: '', size: 0 }
    }
    return workflowManager.checkLocalSubtitle(filePath)
  })

  ipcMain.handle('workflow:pause', () => workflowManager.pauseQueue())
  ipcMain.handle('workflow:resume', () => workflowManager.resumeQueue())
  ipcMain.handle('workflow:cancel', (_, taskId: number) => workflowManager.cancelTask(taskId))
  ipcMain.handle('workflow:retry', (_, taskId: number) => workflowManager.retryTask(taskId))
  ipcMain.handle('workflow:clearFinished', () => workflowManager.clearFinished())
  ipcMain.handle('workflow:clearLogs', () => workflowManager.clearLogs())

  // 通用工作流设置
  ipcMain.handle('workflow:getGeneralConfig', () => getWorkflowGeneralConfig())
  ipcMain.handle('workflow:saveGeneralConfig', (_, patch: Partial<WorkflowGeneralConfig>) =>
    saveWorkflowGeneralConfig(patch)
  )

  // 喰译独立设置（直接读写 config.json）
  ipcMain.handle('workflow:getYiMuConfig', () => getYiMuConfig())
  ipcMain.handle('workflow:saveYiMuConfig', (_, patch: Partial<YiMuConfig>) => saveYiMuConfig(patch))
  ipcMain.handle(
    'workflow:probeYiMu',
    (_, dirOverride?: string, pythonOverride?: string) =>
      probeYiMuCapabilities(dirOverride, pythonOverride)
  )

  // 通用可执行文件/任意文件选择框（用于选择 python.exe / whisperjav.exe / 模型权重等）
  ipcMain.handle(
    'dialog:openExecutable',
    async (_, filters?: { name: string; extensions: string[] }[]) => {
      const win = BrowserWindow.getFocusedWindow()
      const opts = {
        properties: ['openFile' as const],
        filters: filters || [
          { name: '可执行文件', extensions: ['exe', 'bat', 'cmd'] },
          { name: '所有文件', extensions: ['*'] }
        ]
      }
      const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
      if (res.canceled || res.filePaths.length === 0) return null
      return res.filePaths[0]
    }
  )
}
