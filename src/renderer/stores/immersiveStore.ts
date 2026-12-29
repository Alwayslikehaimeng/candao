import { create } from 'zustand'

interface ImmersiveState {
  enabled: boolean
  level: 0 | 1 | 2 | 3
  sidebarHover: boolean
  setEnabled: (v: boolean) => void
  setLevel: (l: 0 | 1 | 2 | 3) => void
  setSidebarHover: (v: boolean) => void
  init: (batch?: Record<string, string | null>) => Promise<void>
}

export const useImmersiveStore = create<ImmersiveState>((set, get) => ({
  enabled: true,
  level: 1,
  sidebarHover: false,

  setEnabled: (v) => {
    set(v ? { enabled: true, level: 1, sidebarHover: false } : { enabled: false, level: 0, sidebarHover: false })
    window.api.setSetting('immersive_enabled', String(v))
  },
  // 值相等短路：避免无效重渲染
  setLevel: (l) => {
    if (get().level !== l) set({ level: l })
  },
  setSidebarHover: (v) => {
    if (get().sidebarHover !== v) set({ sidebarHover: v })
  },

  init: async (batch) => {
    const saved = batch ? batch['immersive_enabled'] : await window.api.getSetting('immersive_enabled')
    const isEnabled = saved !== 'false'
    set({ enabled: isEnabled, level: isEnabled ? 1 : 0, sidebarHover: false })
  }
}))
