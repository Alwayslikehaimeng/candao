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
  level: 0,
  sidebarHover: false,

  setEnabled: (v) => {
    set(v ? { enabled: true } : { enabled: false, level: 0, sidebarHover: false })
    window.api.setSetting('immersive_enabled', String(v))
  },
  // 值相等短路：彻底消灭 mousemove 每像素触发全树重渲染风暴
  setLevel: (l) => {
    if (get().level !== l) set({ level: l })
  },
  setSidebarHover: (v) => {
    if (get().sidebarHover !== v) set({ sidebarHover: v })
  },

  init: async (batch) => {
    const saved = batch ? batch['immersive_enabled'] : await window.api.getSetting('immersive_enabled')
    set({ enabled: saved !== 'false' })
  }
}))
