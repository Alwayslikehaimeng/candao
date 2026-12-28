import { create } from 'zustand'

type ThemeMode = 'light' | 'dark' | 'auto'

interface ThemeStore {
  mode: ThemeMode
  effectiveTheme: 'light' | 'dark'
  darkStart: number
  darkEnd: number
  setMode: (mode: ThemeMode) => void
  setDarkTime: (start: number, end: number) => void
  initTheme: (batch?: Record<string, string | null>) => Promise<void>
}

function applyTheme(theme: 'light' | 'dark') {
  document.documentElement.setAttribute('data-theme', theme)
}

let themeCheckTimer: ReturnType<typeof setInterval> | null = null

export function getTimeBasedTheme(start: number, end: number, hour = new Date().getHours()): 'light' | 'dark' {
  if (start <= end) {
    return hour >= start && hour < end ? 'dark' : 'light'
  }
  return hour >= start || hour < end ? 'dark' : 'light'
}

function syncAutoTimer(mode: ThemeMode, get: () => ThemeStore, set: (partial: Partial<ThemeStore>) => void) {
  if (themeCheckTimer) {
    clearInterval(themeCheckTimer)
    themeCheckTimer = null
  }
  if (mode !== 'auto') return
  themeCheckTimer = setInterval(() => {
    const state = get()
    if (state.mode !== 'auto') {
      if (themeCheckTimer) {
        clearInterval(themeCheckTimer)
        themeCheckTimer = null
      }
      return
    }
    const next = getTimeBasedTheme(state.darkStart, state.darkEnd)
    if (next !== state.effectiveTheme) {
      set({ effectiveTheme: next })
      applyTheme(next)
    }
  }, 60000)
}

export const useThemeStore = create<ThemeStore>((set, get) => ({
  mode: 'light',
  effectiveTheme: 'light',
  darkStart: 18,
  darkEnd: 6,

  setMode: (mode: ThemeMode) => {
    const { darkStart, darkEnd } = get()
    const effective: 'light' | 'dark' = mode === 'auto' ? getTimeBasedTheme(darkStart, darkEnd) : mode
    set({ mode, effectiveTheme: effective })
    applyTheme(effective)
    syncAutoTimer(mode, get, set)
    window.api.setSetting('theme_mode', mode)
  },

  setDarkTime: (start: number, end: number) => {
    set({ darkStart: start, darkEnd: end })
    window.api.setSetting('theme_dark_start', String(start))
    window.api.setSetting('theme_dark_end', String(end))
    if (get().mode === 'auto') {
      const effective = getTimeBasedTheme(start, end)
      set({ effectiveTheme: effective })
      applyTheme(effective)
    }
  },

  initTheme: async (batch) => {
    const saved = batch ? batch['theme_mode'] : await window.api.getSetting('theme_mode')
    const savedStart = batch ? batch['theme_dark_start'] : await window.api.getSetting('theme_dark_start')
    const savedEnd = batch ? batch['theme_dark_end'] : await window.api.getSetting('theme_dark_end')
    const mode = (saved as ThemeMode) || 'light'
    const darkStart = savedStart ? parseInt(savedStart, 10) : 18
    const darkEnd = savedEnd ? parseInt(savedEnd, 10) : 6
    const effective: 'light' | 'dark' = mode === 'auto' ? getTimeBasedTheme(darkStart, darkEnd) : mode

    set({ mode, darkStart, darkEnd, effectiveTheme: effective })
    applyTheme(effective)
    syncAutoTimer(mode, get, set)
  }
}))
