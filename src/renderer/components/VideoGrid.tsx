import { useCallback, useEffect, useState } from 'react'
import { Dropdown, message } from 'antd'
import { PlayCircleOutlined, EditOutlined, DeleteOutlined } from '@ant-design/icons'
import VideoCard from './VideoCard'
import DeleteVideoModal from './DeleteVideoModal'
import { useEffectiveGridColumns } from '../stores/layoutStore'
import type { Video } from '../../shared/types'

interface Props {
  videos: Video[]
  onViewDetail: (video: Video) => void
  onRefresh: () => void
  selectable?: boolean
  selectedIds?: Set<number>
  onToggleSelect?: (id: number) => void
  sortBy?: string
  centerIndex?: number | null
}

// 卡片动画：限制最大入场延迟 <= 0.36s，避免千部媒体库下拉出现 30 秒空白
export function cardAnim(index: number, centerIndex: number | null | undefined): React.CSSProperties {
  if (centerIndex == null) {
    const delay = Math.min(index, 12) * 0.025
    return { animation: `slideUp 0.28s ease-out ${delay.toFixed(3)}s both` }
  }
  const dist = Math.min(Math.abs(index - centerIndex), 15)
  const dir = index <= centerIndex ? 'slideDown' : 'slideUp'
  return { animation: `${dir} 0.28s ease-out ${(dist * 0.02).toFixed(3)}s both` }
}

// 分组：按系列名聚合，有名字的排前面，无系列置底，组内严格保序
export function groupBySeries(videos: Video[]): { series: string; videos: Video[] }[] {
  const map = new Map<string, Video[]>()
  for (const v of videos) {
    const name = v.series?.trim() || ''
    let list = map.get(name)
    if (!list) {
      list = []
      map.set(name, list)
    }
    list.push(v)
  }
  const named: { series: string; videos: Video[] }[] = []
  const unnamed: { series: string; videos: Video[] }[] = []
  for (const [series, vs] of map) {
    ;(series ? named : unnamed).push({ series, videos: vs })
  }
  return [...named, ...unnamed]
}

export default function VideoGrid({ videos, onViewDetail, onRefresh, selectable, selectedIds, onToggleSelect, sortBy, centerIndex }: Props) {
  const { activeColumns } = useEffectiveGridColumns()
  const [menuState, setMenuState] = useState<{ video: Video; x: number; y: number } | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<Video | null>(null)

  const handleOpenContextMenu = useCallback((video: Video, x: number, y: number) => {
    setMenuState({ video, x, y })
  }, [])

  const handleMenuSelect = useCallback((key: string) => {
    if (!menuState) return
    const v = menuState.video
    setMenuState(null)
    if (key === 'play') {
      window.api.play(v.file_path).catch((err: any) => message.error(err?.message || '播放失败'))
    } else if (key === 'edit') {
      onViewDetail(v)
    } else if (key === 'delete') {
      setDeleteTarget(v)
    }
  }, [menuState, onViewDetail])

  useEffect(() => {
    if (!menuState) return
    const close = () => setMenuState(null)
    window.addEventListener('scroll', close, true)
    return () => window.removeEventListener('scroll', close, true)
  }, [menuState])

  const gridClass = activeColumns > 0 ? 'video-grid video-grid-fixed' : 'video-grid'
  const gridStyle = activeColumns > 0
    ? { gridTemplateColumns: `repeat(${activeColumns}, minmax(0, 1fr))` }
    : undefined

  const renderOverlays = () => (
    <>
      {menuState && (
        <Dropdown
          open={Boolean(menuState)}
          onOpenChange={(open) => { if (!open) setMenuState(null) }}
          menu={{
            items: [
              { key: 'play', label: '播放', icon: <PlayCircleOutlined />, onClick: () => handleMenuSelect('play') },
              { key: 'edit', label: '编辑', icon: <EditOutlined />, onClick: () => handleMenuSelect('edit') },
              { type: 'divider' as const },
              { key: 'delete', label: '删除', icon: <DeleteOutlined />, danger: true, onClick: () => handleMenuSelect('delete') }
            ]
          }}
        >
          <span
            style={{
              position: 'fixed',
              left: menuState.x,
              top: menuState.y,
              width: 1,
              height: 1,
              pointerEvents: 'none',
              zIndex: 9999
            }}
          />
        </Dropdown>
      )}
      {deleteTarget && (
        <DeleteVideoModal
          video={deleteTarget}
          open={Boolean(deleteTarget)}
          onCancel={() => setDeleteTarget(null)}
          onDeleted={() => {
            setDeleteTarget(null)
            onRefresh()
          }}
        />
      )}
    </>
  )

  if (sortBy !== 'series') {
    return (
      <>
        <div className={gridClass} style={gridStyle} key="flat">
          {videos.map((video, index) => (
            <div key={video.id} className="video-grid-item" style={cardAnim(index, centerIndex)}>
              <VideoCard
                video={video}
                onViewDetail={onViewDetail}
                onOpenContextMenu={handleOpenContextMenu}
                selectable={selectable}
                selected={selectedIds?.has(video.id)}
                onToggleSelect={onToggleSelect}
              />
            </div>
          ))}
        </div>
        {renderOverlays()}
      </>
    )
  }

  const sections = groupBySeries(videos)
  const hasNamed = sections.some((s) => s.series)
  let animIndex = 0

  return (
    <>
      <div className="video-grid-grouped" key="grouped">
        {sections.map((section) => (
          <div key={section.series || '__unnamed__'} className="series-section">
            {section.series && (
              <div
                className="series-header"
                style={{ animation: `slideUp 0.28s ease-out ${(Math.min(animIndex++, 12) * 0.025).toFixed(3)}s both` }}
              >
                <span className="series-header-name">{section.series}</span>
                <span className="series-header-count">{section.videos.length}</span>
              </div>
            )}
            {!section.series && hasNamed && <div className="series-divider" />}
            <div className={gridClass} style={gridStyle}>
              {section.videos.map((video) => {
                const idx = animIndex++
                return (
                  <div key={video.id} className="video-grid-item" style={cardAnim(idx, centerIndex)}>
                    <VideoCard
                      video={video}
                      onViewDetail={onViewDetail}
                      onOpenContextMenu={handleOpenContextMenu}
                      selectable={selectable}
                      selected={selectedIds?.has(video.id)}
                      onToggleSelect={onToggleSelect}
                    />
                  </div>
                )
              })}
            </div>
          </div>
        ))}
      </div>
      {renderOverlays()}
    </>
  )
}
