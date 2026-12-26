import { useEffect, useRef, useState } from 'react'
import { Dropdown, message } from 'antd'
import {
  PlayCircleOutlined,
  MoreOutlined,
  DeleteOutlined,
  EditOutlined,
  VideoCameraOutlined,
  ThunderboltOutlined,
  PauseCircleOutlined,
  WarningOutlined,
  ClockCircleOutlined
} from '@ant-design/icons'
import StarRating from './StarRating'
import DeleteVideoModal from './DeleteVideoModal'
import { useWorkflowStore, selectActiveTaskForVideo } from '../stores/workflowStore'
import type { Video, PreviewSpriteInfo } from '../../shared/types'

function formatScrubTime(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${pad(m)}:${pad(sec)}`
}

function toFileUrl(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/')
  return `file:///${encodeURI(normalized.replace(/^\/+/, ''))}`
}

interface Props {
  video: Video
  onViewDetail: (video: Video) => void
  onRefresh: () => void
  selectable?: boolean
  selected?: boolean
  onToggleSelect?: (id: number) => void
  showPlayCount?: boolean
}

export default function VideoCard({ video, onViewDetail, onRefresh, selectable, selected, onToggleSelect }: Props) {
  const clickTimer = useRef<number | null>(null)
  const cardRef = useRef<HTMLDivElement>(null)
  const titleRef = useRef<HTMLDivElement>(null)
  const [showFullTitle, setShowFullTitle] = useState(false)
  const activeTask = useWorkflowStore((s) => selectActiveTaskForVideo(s.tasks, video.id))

  // 悬停搓澡预览状态（鼠标静止 0.7 秒后触发）
  const scrubTimerRef = useRef<number | null>(null)
  const posterHoveredRef = useRef(false)
  const scrubActiveRef = useRef(false)
  const lastMousePosRef = useRef<{ x: number; y: number } | null>(null)
  const [scrubActive, setScrubActive] = useState(false)
  const [scrubLoading, setScrubLoading] = useState(false)
  const [spriteInfo, setSpriteInfo] = useState<PreviewSpriteInfo | null>(null)
  const [deleteModalOpen, setDeleteModalOpen] = useState(false)
  const [scrubRatio, setScrubRatio] = useState(0)

  useEffect(() => {
    return () => {
      if (clickTimer.current) {
        clearTimeout(clickTimer.current)
        clickTimer.current = null
      }
      if (scrubTimerRef.current) {
        clearTimeout(scrubTimerRef.current)
        scrubTimerRef.current = null
      }
    }
  }, [])

  const handleClick = () => {
    if (selectable && onToggleSelect) {
      onToggleSelect(video.id)
      return
    }
    if (clickTimer.current) {
      clearTimeout(clickTimer.current)
      clickTimer.current = null
    }
    clickTimer.current = window.setTimeout(() => {
      onViewDetail(video)
    }, 250)
  }

  const handleDoubleClick = () => {
    if (selectable) return
    if (clickTimer.current) {
      clearTimeout(clickTimer.current)
      clickTimer.current = null
    }
    window.api.play(video.file_path).catch((err: any) => {
      message.error(err?.message || '播放失败')
    })
  }

  const handleDelete = (e?: React.MouseEvent) => {
    e?.stopPropagation()
    setDeleteModalOpen(true)
  }

  const categoryLabels: Record<string, string> = { av: 'AV', fc2: 'FC2', other: '其他' }

  const formatDuration = (seconds: number | null) => {
    if (!seconds) return null
    const h = Math.floor(seconds / 3600)
    const m = Math.floor((seconds % 3600) / 60)
    return h > 0 ? `${h}h${m}m` : `${m}m`
  }

  const handleMouseEnter = () => {
    const el = titleRef.current
    if (el && el.scrollWidth > el.clientWidth + 1) {
      setShowFullTitle(true)
    }
  }

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!cardRef.current) return
    const rect = cardRef.current.getBoundingClientRect()
    const px = (e.clientX - rect.left) / rect.width
    const py = (e.clientY - rect.top) / rect.height
    const rotateY = (px - 0.5) * 9
    const rotateX = (0.5 - py) * 9
    cardRef.current.style.setProperty('--tilt-x', `${rotateX.toFixed(2)}deg`)
    cardRef.current.style.setProperty('--tilt-y', `${rotateY.toFixed(2)}deg`)
    cardRef.current.style.setProperty('--glare-x', `${(px * 100).toFixed(1)}%`)
    cardRef.current.style.setProperty('--glare-y', `${(py * 100).toFixed(1)}%`)
  }

  const handleMouseLeave = () => {
    setShowFullTitle(false)
    handlePosterMouseLeave()
    if (cardRef.current) {
      cardRef.current.style.setProperty('--tilt-x', '0deg')
      cardRef.current.style.setProperty('--tilt-y', '0deg')
    }
  }

  const scheduleScrubActivate = () => {
    if (scrubTimerRef.current) clearTimeout(scrubTimerRef.current)
    scrubTimerRef.current = window.setTimeout(async () => {
      if (!posterHoveredRef.current) return
      scrubActiveRef.current = true
      setScrubActive(true)
      if (spriteInfo?.exists && spriteInfo.path) return
      setScrubLoading(true)
      try {
        const quick = await window.api.getPreviewSprite(video.id)
        if (!posterHoveredRef.current) return
        if (quick.exists && quick.path) {
          setSpriteInfo(quick)
          setScrubLoading(false)
          return
        }
        const generated = await window.api.ensurePreviewSprite(video.id)
        if (!posterHoveredRef.current) return
        setSpriteInfo(generated)
      } catch {
        // 静默忽略，保持原封面
      } finally {
        if (posterHoveredRef.current) setScrubLoading(false)
      }
    }, 700)
  }

  const handlePosterMouseEnter = (e: React.MouseEvent<HTMLDivElement>) => {
    if (selectable) return
    posterHoveredRef.current = true
    lastMousePosRef.current = { x: e.clientX, y: e.clientY }
    const rect = e.currentTarget.getBoundingClientRect()
    if (rect.width > 0) {
      setScrubRatio(Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)))
    }
    scheduleScrubActivate()
  }

  const handlePosterMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!posterHoveredRef.current) return
    const rect = e.currentTarget.getBoundingClientRect()
    if (rect.width > 0) {
      setScrubRatio(Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)))
    }
    // 尚未激活预览前，鼠标移动（超过 3px 防抖容差）则重新计时 0.7 秒静止
    if (!scrubActiveRef.current) {
      const prev = lastMousePosRef.current
      if (!prev || Math.hypot(e.clientX - prev.x, e.clientY - prev.y) > 3) {
        lastMousePosRef.current = { x: e.clientX, y: e.clientY }
        scheduleScrubActivate()
      }
    }
  }

  const handlePosterMouseLeave = () => {
    posterHoveredRef.current = false
    scrubActiveRef.current = false
    lastMousePosRef.current = null
    if (scrubTimerRef.current) {
      clearTimeout(scrubTimerRef.current)
      scrubTimerRef.current = null
    }
    setScrubActive(false)
    setScrubLoading(false)
  }

  const spriteReady = scrubActive && !!(spriteInfo?.exists && spriteInfo.path)
  const frameCount = spriteInfo?.frames || 12
  const frameIndex = Math.min(frameCount - 1, Math.max(0, Math.floor(scrubRatio * frameCount)))
  const bgPosX = frameCount > 1 ? (frameIndex / (frameCount - 1)) * 100 : 0
  const effectiveDuration = spriteInfo?.duration || video.duration || 0
  const scrubTimeSeconds = effectiveDuration > 0
    ? effectiveDuration * (0.05 + (frameCount > 1 ? frameIndex / (frameCount - 1) : 0.5) * 0.9)
    : 0

  return (
    <div
      ref={cardRef}
      className={`video-card ${selected ? 'video-card-selected' : ''}`}
      onClick={handleClick}
      onDoubleClick={handleDoubleClick}
      onMouseEnter={handleMouseEnter}
      onMouseMove={handleMouseMove}
      onMouseLeave={handleMouseLeave}
    >
      <div className="video-card-glare" />
      {/* 选择框 */}
      {selectable && (
        <div className="video-card-checkbox" onClick={(e) => { e.stopPropagation(); onToggleSelect?.(video.id) }}>
          <input type="checkbox" checked={selected} readOnly />
        </div>
      )}

      {/* 海报 */}
      <div
        className={`video-card-poster ${spriteReady ? 'scrubbing' : ''}`}
        onMouseEnter={handlePosterMouseEnter}
        onMouseMove={handlePosterMouseMove}
        onMouseLeave={handlePosterMouseLeave}
      >
        {video.cover_path ? (
          <img src={`file://${video.cover_path}`} alt={video.title || video.code} loading="lazy" />
        ) : video.sample_images && video.sample_images.length > 0 ? (
          <img src={`file://${video.sample_images[0].local_path}`} alt={video.title || video.code} loading="lazy" />
        ) : (
          <div style={{
            position: 'absolute', inset: 0,
            background: 'linear-gradient(135deg, #F0F0F2, #E8E8EA)',
            display: 'flex', alignItems: 'center', justifyContent: 'center'
          }}>
            <VideoCameraOutlined style={{ fontSize: 40, opacity: 0.22 }} />
          </div>
        )}

        {/* 悬停搓澡预览雪碧图层 */}
        {spriteReady && spriteInfo?.path && (
          <>
            <div
              className="video-card-scrub-sprite"
              style={{
                backgroundImage: `url("${toFileUrl(spriteInfo.path)}")`,
                backgroundSize: `${frameCount * 100}% 100%`,
                backgroundPosition: `${bgPosX}% 0%`
              }}
            />
            {effectiveDuration > 0 && (
              <div className="video-card-scrub-time">
                {formatScrubTime(scrubTimeSeconds)}
              </div>
            )}
            <div className="video-card-scrub-bar">
              <div
                className="video-card-scrub-bar-fill"
                style={{ width: `${Math.max(4, Math.min(100, scrubRatio * 100))}%` }}
              />
            </div>
          </>
        )}

        {scrubActive && scrubLoading && !spriteReady && (
          <div className="video-card-scrub-loading">预览生成中...</div>
        )}

        <div className="video-card-badge">{categoryLabels[video.category]}</div>

        {/* 极简动态加工角标：仅在排队中 / 加工中 / 暂停 / 失败时显示，完成后自动消失 */}
        {activeTask && (
          <div
            style={{
              position: 'absolute',
              left: 8,
              bottom: 8,
              zIndex: 3,
              padding: '2px 8px',
              borderRadius: 999,
              fontSize: 11,
              fontWeight: 600,
              color: '#fff',
              backdropFilter: 'blur(6px)',
              background:
                activeTask.overall_status === 'failed'
                  ? 'rgba(255, 77, 79, 0.88)'
                  : activeTask.overall_status === 'running'
                    ? 'rgba(255, 92, 141, 0.9)'
                    : 'rgba(20, 22, 34, 0.78)',
              border: '1px solid rgba(255,255,255,0.18)',
              pointerEvents: 'none'
            }}
          >
            {activeTask.overall_status === 'running'
              ? <><ThunderboltOutlined /> 字幕 {activeTask.progress}%</>
              : activeTask.online_status === 'running'
                ? <><ThunderboltOutlined /> 检索字幕...</>
                : activeTask.overall_status === 'paused'
                  ? <><PauseCircleOutlined /> 已暂停</>
                  : activeTask.overall_status === 'failed'
                    ? <><WarningOutlined /> 字幕失败</>
                    : <><ClockCircleOutlined /> 排队中</>}
          </div>
        )}

        <div className="video-card-poster-overlay">
          <button
            className="video-card-play-btn"
            onClick={(e) => { e.stopPropagation(); window.api.play(video.file_path) }}
          >
            ▶
          </button>
        </div>
      </div>

      {/* 信息 */}
      <div className="video-card-info">
        <div className="video-card-title-wrap">
          <div className="video-card-title" ref={titleRef}>{video.title || video.code}</div>
          {showFullTitle && (
            <div className="video-card-title-popover">
              {video.title || video.code}
            </div>
          )}
        </div>
        <div className="video-card-code">{video.code}</div>
        <div className="video-card-meta">
          <StarRating score={video.rating} size="sm" />
          {video.duration && (
            <span className="video-card-meta-item">
              <ClockCircleOutlined style={{ fontSize: 11 }} />
              <span>{formatDuration(video.duration)}</span>
            </span>
          )}
          {(video.play_count || 0) > 0 && (
            <span
              className="video-card-playcount-num"
              title={`已观看 ${video.play_count} 次`}
            >
              {video.play_count}
            </span>
          )}
        </div>
      </div>

      {/* 右键菜单 */}
      {!selectable && (
        <Dropdown
          menu={{
            items: [
              { key: 'play', label: '播放', icon: <PlayCircleOutlined /> },
              { key: 'edit', label: '编辑', icon: <EditOutlined /> },
              { type: 'divider' },
              { key: 'delete', label: '删除', icon: <DeleteOutlined />, danger: true }
            ],
            onClick: ({ key, domEvent }) => {
              domEvent.stopPropagation()
              if (key === 'play') window.api.play(video.file_path).catch((err: any) => message.error(err?.message || '播放失败'))
              if (key === 'edit') onViewDetail(video)
              if (key === 'delete') handleDelete()
            }
          }}
          trigger={['contextMenu']}
        >
          <MoreOutlined
            onClick={(e) => e.stopPropagation()}
            style={{
              position: 'absolute', top: 8, right: 8,
              color: 'rgba(255,255,255,0.7)', fontSize: 16,
              cursor: 'pointer', zIndex: 10, opacity: 0,
              transition: 'opacity 0.2s'
            }}
            className="video-card-more"
          />
        </Dropdown>
      )}

      <DeleteVideoModal
        video={video}
        open={deleteModalOpen}
        onCancel={() => setDeleteModalOpen(false)}
        onDeleted={() => {
          setDeleteModalOpen(false)
          onRefresh()
        }}
      />
    </div>
  )
}
