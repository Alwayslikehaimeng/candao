import { useEffect, useRef } from 'react'
import { useImmersiveStore } from '../stores/immersiveStore'

export function useImmersive() {
  const enabled = useImmersiveStore((s) => s.enabled)
  const setLevel = useImmersiveStore((s) => s.setLevel)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    if (!enabled) return

    let lastActivityTs = 0

    const scheduleCollapse = () => {
      if (timerRef.current) clearTimeout(timerRef.current)
      timerRef.current = setTimeout(() => setLevel(1), 10000)
    }

    const handleActivity = () => {
      // 自动隐藏后，主区域移动鼠标/按键/滚轮/点击不再展开，仅悬停侧边栏图标区时展开
      if (useImmersiveStore.getState().level >= 1) return

      const now = Date.now()
      if (now - lastActivityTs < 120) return
      lastActivityTs = now
      scheduleCollapse()
    }

    scheduleCollapse()

    window.addEventListener('mousemove', handleActivity, { passive: true })
    window.addEventListener('keydown', handleActivity, { passive: true })
    window.addEventListener('wheel', handleActivity, { passive: true })
    window.addEventListener('click', handleActivity, { passive: true })

    return () => {
      if (timerRef.current) clearTimeout(timerRef.current)
      window.removeEventListener('mousemove', handleActivity)
      window.removeEventListener('keydown', handleActivity)
      window.removeEventListener('wheel', handleActivity)
      window.removeEventListener('click', handleActivity)
    }
  }, [enabled, setLevel])
}
