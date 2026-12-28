import type { ElectronAPI } from '../../preload/index'

export type { ElectronAPI }

declare global {
  interface Window {
    api: ElectronAPI
  }
}
