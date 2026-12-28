import { create } from 'zustand'

export type GridColumnOption = 0 | 2 | 3 | 4 | 5 | 6

export const GRID_COLUMN_OPTIONS: { value: GridColumnOption; label: string }[] = [
  { value: 0, label: '自动' },
  { value: 2, label: '2 列' },
  { value: 3, label: '3 列' },
  { value: 4, label: '4 列' },
  { value: 5, label: '5 列' },
  { value: 6, label: '6 列' }
]

const STORAGE_KEY = 'candao_grid_layout'

interface PersistedLayout {
  windowColumns: GridColumnOption
  fullscreenColumns: GridColumnOption
}

function loadLayout(): PersistedLayout {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw)
      const valid = new Set([0, 2, 3, 4, 5, 6])
      return {
        windowColumns: valid.has(parsed.windowColumns) ? parsed.windowColumns : 0,
        fullscreenColumns: valid.has(parsed.fullscreenColumns) ? parsed.fullscreenColumns : 0
      }
    }
  } catch {}
  return { windowColumns: 0, fullscreenColumns: 0 }
}

function saveLayout(state: PersistedLayout) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
  } catch {}
}

function detectWideViewport(): boolean {
  if (typeof window === 'undefined') return false
  if (document.fullscreenElement) return true
  const availW = window.screen?.availWidth || window.innerWidth
  return window.innerWidth >= availW - 40
}

interface LayoutState {
  windowColumns: GridColumnOption
  fullscreenColumns: GridColumnOption
  isWide: boolean
  setWindowColumns: (cols: GridColumnOption) => void
  setFullscreenColumns: (cols: GridColumnOption) => void
}

const initial = loadLayout()

export const useLayoutStore = create<LayoutState>((set, get) => ({
  windowColumns: initial.windowColumns,
  fullscreenColumns: initial.fullscreenColumns,
  isWide: detectWideViewport(),
  setWindowColumns: (cols) => {
    set({ windowColumns: cols })
    saveLayout({ windowColumns: cols, fullscreenColumns: get().fullscreenColumns })
  },
  setFullscreenColumns: (cols) => {
    set({ fullscreenColumns: cols })
    saveLayout({ windowColumns: get().windowColumns, fullscreenColumns: cols })
  }
}))

// 全局单例 resize/fullscreenchange 监听，彻底避免 HomePage 与 VideoGrid 重复绑定
if (typeof window !== 'undefined') {
  let timer: number | null = null
  const update = () => {
    const next = detectWideViewport()
    if (useLayoutStore.getState().isWide !== next) {
      useLayoutStore.setState({ isWide: next })
    }
  }
  const onResize = () => {
    if (timer !== null) window.clearTimeout(timer)
    timer = window.setTimeout(update, 80)
  }
  window.addEventListener('resize', onResize, { passive: true })
  document.addEventListener('fullscreenchange', update)
}

export function useEffectiveGridColumns() {
  const windowColumns = useLayoutStore((s) => s.windowColumns)
  const fullscreenColumns = useLayoutStore((s) => s.fullscreenColumns)
  const isWide = useLayoutStore((s) => s.isWide)
  const setWindowColumns = useLayoutStore((s) => s.setWindowColumns)
  const setFullscreenColumns = useLayoutStore((s) => s.setFullscreenColumns)

  const activeColumns = isWide ? fullscreenColumns : windowColumns
  const setCurrentColumns = (cols: GridColumnOption) => {
    if (isWide) setFullscreenColumns(cols)
    else setWindowColumns(cols)
  }

  return {
    isWide,
    activeColumns,
    windowColumns,
    fullscreenColumns,
    setCurrentColumns,
    setWindowColumns,
    setFullscreenColumns
  }
}
