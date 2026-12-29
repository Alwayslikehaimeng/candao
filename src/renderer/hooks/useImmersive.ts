import { useEffect } from 'react'
import { useImmersiveStore } from '../stores/immersiveStore'

export function useImmersive() {
  const enabled = useImmersiveStore((s) => s.enabled)
  const setLevel = useImmersiveStore((s) => s.setLevel)

  useEffect(() => {
    // 启用沉浸模式时侧边栏始终保持收起，仅鼠标悬停在侧边栏上时展开
    setLevel(enabled ? 1 : 0)
  }, [enabled, setLevel])
}
