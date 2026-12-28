import React from 'react'

/**
 * CanDao 自定义侧边栏图标契约（interface 图标包）
 * 任何槽位留空时自动回退至默认官方图标；填入透明底 PNG/SVG 路径后将通过 CSS Mask
 * 自动跟随主题配色（未选中柔和白/深灰，选中精准樱花粉 #FF8FB1 / 深色淡紫 #B07CC6）。
 */
export interface CanDaoIconPack {
  all?: string       // 全部视频
  av?: string        // AV
  fc2?: string       // FC2
  other?: string     // 其他
  tag?: string       // 标签
  history?: string   // 观看记录
  ranking?: string   // 榜单
  workflow?: string  // 加工列表
  random?: string    // 随机播放
  settings?: string  // 设置
  links?: string     // 资源站
  add?: string       // 添加视频
}

export type SidebarIconKey = keyof CanDaoIconPack

export const SIDEBAR_ICON_PACK: CanDaoIconPack = {
  all: new URL('../assets/icons/all.png', import.meta.url).href,
  av: new URL('../assets/icons/av.png', import.meta.url).href,
  fc2: new URL('../assets/icons/fc2.png', import.meta.url).href,
  other: new URL('../assets/icons/other.png', import.meta.url).href,
  tag: new URL('../assets/icons/tag.png', import.meta.url).href,
  ranking: new URL('../assets/icons/ranking.png', import.meta.url).href,
  workflow: new URL('../assets/icons/workflow.png', import.meta.url).href,
  random: new URL('../assets/icons/random.png', import.meta.url).href,
  add: new URL('../assets/icons/add.png', import.meta.url).href
}

interface SidebarIconProps {
  name: SidebarIconKey
  fallback: React.ReactNode
  size?: number | string
  style?: React.CSSProperties
}

export const SidebarIcon: React.FC<SidebarIconProps> = ({
  name,
  fallback,
  size = '1.18em',
  style
}) => {
  const src = SIDEBAR_ICON_PACK[name]
  if (!src) {
    return (
      <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: '0.92em', opacity: 0.92 }}>
        {fallback}
      </span>
    )
  }

  const maskUrl = `url("${src}")`
  return (
    <span
      aria-hidden="true"
      className="cd-custom-icon"
      style={{
        display: 'inline-block',
        width: size,
        height: size,
        backgroundColor: 'currentColor',
        WebkitMaskImage: maskUrl,
        maskImage: maskUrl,
        WebkitMaskRepeat: 'no-repeat',
        maskRepeat: 'no-repeat',
        WebkitMaskPosition: 'center',
        maskPosition: 'center',
        WebkitMaskSize: 'contain',
        maskSize: 'contain',
        verticalAlign: '-0.16em',
        flexShrink: 0,
        ...style
      }}
    />
  )
}
