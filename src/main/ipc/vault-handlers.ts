import { ipcMain } from 'electron'
import {
  decryptAllEncrypted,
  decryptAndRestoreVideo,
  encryptAllUnencrypted,
  encryptVideo,
  getVaultBatchProgress,
  getVaultConfig,
  getVaultStats,
  recoverFromVaultDir,
  saveVaultConfig
} from '../vault/vault-manager'
import type { VaultConfig } from '../../shared/types'

export function registerVaultHandlers(): void {
  ipcMain.handle('vault:getConfig', () => {
    return getVaultConfig()
  })

  ipcMain.handle('vault:saveConfig', (_, patch: Partial<VaultConfig>) => {
    return saveVaultConfig(patch)
  })

  ipcMain.handle('vault:getStats', () => {
    return getVaultStats()
  })

  ipcMain.handle('vault:getBatchProgress', () => {
    return getVaultBatchProgress()
  })

  ipcMain.handle('vault:encryptVideo', (_, videoId: number) => {
    return encryptVideo(videoId)
  })

  ipcMain.handle('vault:decryptVideo', (_, videoId: number, targetDir?: string) => {
    return decryptAndRestoreVideo(videoId, targetDir)
  })

  ipcMain.handle('vault:encryptAll', () => {
    return encryptAllUnencrypted()
  })

  ipcMain.handle('vault:decryptAll', (_, targetDir?: string) => {
    return decryptAllEncrypted(targetDir)
  })

  ipcMain.handle('vault:recoverFromDir', (_, vaultRootDir: string, outputDir: string) => {
    return recoverFromVaultDir(vaultRootDir, outputDir)
  })
}
