import { useEffect, useRef } from 'react'
import { useImmersiveStore } from '../stores/immersiveStore'

export function useImmersive() {
  const enabled = useImmersiveStore((s) => s.enabled)
  const setLevel = useImmersiveStore((s) => s.setLevel)
  const setSidebarHover = useImmersiveStore((s) => s.setSidebarHover)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const edgeRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    if (!enabled) return

    let lastMoveTs = 0

    const resetTimer = () => {
      setLevel(0)
      if (timerRef.current) clearTimeout(timerRef.current)
      timerRef.current = setTimeout(() => setLevel(1), 10000)
    }

    const handleMouse = (e: MouseEvent) => {
      if (e.clientX <= 20) {
        setSidebarHover(true)
        if (edgeRef.current) clearTimeout(edgeRef.current)
      }
      const now = Date.now()
      if (now - lastMoveTs < 120) return
      lastMoveTs = now
      resetTimer()
    }

    const handleLeave = (e: MouseEvent) => {
      if (e.clientX > 260) {
        if (edgeRef.current) clearTimeout(edgeRef.current)
        edgeRef.current = setTimeout(() => setSidebarHover(false), 300)
      }
    }

    resetTimer()

    window.addEventListener('mousemove', handleMouse, { passive: true })
    window.addEventListener('keydown', resetTimer, { passive: true })
    window.addEventListener('wheel', resetTimer, { passive: true })
    window.addEventListener('click', resetTimer, { passive: true })
    document.addEventListener('mouseleave', handleLeave)

    return () => {
      if (timerRef.current) clearTimeout(timerRef.current)
      if (edgeRef.current) clearTimeout(edgeRef.current)
      window.removeEventListener('mousemove', handleMouse)
      window.removeEventListener('keydown', resetTimer)
      window.removeEventListener('wheel', resetTimer)
      window.removeEventListener('click', resetTimer)
      document.removeEventListener('mouseleave', handleLeave)
    }
  }, [enabled, setLevel, setSidebarHover])
}
