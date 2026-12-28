import React, { useEffect, useRef, useState } from 'react'
import { message } from 'antd'
import {
  MoreOutlined,
  VideoCameraOutlined,
  ThunderboltOutlined,
  PauseCircleOutlined,
  WarningOutlined,
  ClockCircleOutlined
} from '@ant-design/icons'
import StarRating from './StarRating'
import { useWorkflowStore, selectActiveTaskForVideo } from '../stores/workflowStore'
import { toFileUrl } from '../utils/format'
import type { Video, PreviewSpriteInfo } from '../../shared/types'

function formatScrubTime(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${pad(m)}:${pad(sec)}`
}

function formatCardDuration(seconds: number | null): string | null {
  if (!seconds) return null
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  return h > 0 ? `${h}h${m}m` : `${m}m`
}

const CATEGORY_LABELS: Record<string, string> = { av: 'AV', fc2: 'FC2', other: '其他' }

interface Props {
  video: Video
  onViewDetail: (video: Video) => void
  onOpenContextMenu?: (video: Video, x: number, y: number) => void
  selectable?: boolean
  selected?: boolean
  onToggleSelect?: (id: number) => void
}

const VideoCard = React.memo(function VideoCard({
  video,
  onViewDetail,
  onOpenContextMenu,
  selectable,
  selected,
  onToggleSelect
}: Props) {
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
  const pendingRatioRef = useRef(0)
  const [scrubActive, setScrubActive] = useState(false)
  const [scrubLoading, setScrubLoading] = useState(false)
  const [spriteInfo, setSpriteInfo] = useState<PreviewSpriteInfo | null>(null)
  const [scrubRatio, setScrubRatio] = useState(0)

  useEffect(() => {
    return () => {
      if (clickTimer.current) clearTimeout(clickTimer.current)
      if (scrubTimerRef.current) clearTimeout(scrubTimerRef.current)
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
    }, 180)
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

  const handleContextMenu = (e: React.MouseEvent) => {
    if (selectable || !onOpenContextMenu) return
    e.preventDefault()
    e.stopPropagation()
    onOpenContextMenu(video, e.clientX, e.clientY)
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
      setScrubRatio(pendingRatioRef.current)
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
        // 静默忽略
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
      pendingRatioRef.current = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
    }
    scheduleScrubActivate()
  }

  const handlePosterMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!posterHoveredRef.current) return
    const rect = e.currentTarget.getBoundingClientRect()
    if (rect.width > 0) {
      const nextRatio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
      pendingRatioRef.current = nextRatio
      // 仅在雪碧图已激活时更新 React 状态，避免悬停 0.7s 前每像素无效重渲染
      if (scrubActiveRef.current) {
        setScrubRatio(nextRatio)
      }
    }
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

  const posterSrc = toFileUrl(video.cover_path) || toFileUrl(video.sample_images?.[0]?.local_path)

  return (
    <div
      ref={cardRef}
      className={`video-card ${selected ? 'video-card-selected' : ''}`}
      onClick={handleClick}
      onDoubleClick={handleDoubleClick}
      onContextMenu={handleContextMenu}
      onMouseEnter={handleMouseEnter}
      onMouseMove={handleMouseMove}
      onMouseLeave={handleMouseLeave}
    >
      <div className="video-card-glare" />
      {selectable && (
        <div className="video-card-checkbox" onClick={(e) => { e.stopPropagation(); onToggleSelect?.(video.id) }}>
          <input type="checkbox" checked={selected} readOnly />
        </div>
      )}

      <div
        className={`video-card-poster ${spriteReady ? 'scrubbing' : ''}`}
        onMouseEnter={handlePosterMouseEnter}
        onMouseMove={handlePosterMouseMove}
        onMouseLeave={handlePosterMouseLeave}
      >
        {posterSrc ? (
          <img src={posterSrc} alt={video.title || video.code} loading="lazy" decoding="async" />
        ) : (
          <div style={{
            position: 'absolute', inset: 0,
            background: 'linear-gradient(135deg, #F0F0F2, #E8E8EA)',
            display: 'flex', alignItems: 'center', justifyContent: 'center'
          }}>
            <VideoCameraOutlined style={{ fontSize: 40, opacity: 0.22 }} />
          </div>
        )}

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

        <div className="video-card-badge">{CATEGORY_LABELS[video.category]}</div>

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
            onClick={(e) => {
              e.stopPropagation()
              window.api.play(video.file_path).catch((err: any) => message.error(err?.message || '播放失败'))
            }}
            onDoubleClick={(e) => e.stopPropagation()}
          >
            ▶
          </button>
        </div>
      </div>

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
              <span>{formatCardDuration(video.duration)}</span>
            </span>
          )}
          {(video.play_count || 0) > 0 && (
            <span className="video-card-playcount-num" title={`已观看 ${video.play_count} 次`}>
              {video.play_count}
            </span>
          )}
        </div>
      </div>

      {!selectable && onOpenContextMenu && (
        <MoreOutlined
          onClick={(e) => {
            e.stopPropagation()
            onOpenContextMenu(video, e.clientX, e.clientY)
          }}
          style={{
            position: 'absolute', top: 8, right: 8,
            color: 'rgba(255,255,255,0.85)', fontSize: 16,
            cursor: 'pointer', zIndex: 10, opacity: 0,
            transition: 'opacity 0.2s'
          }}
          className="video-card-more"
        />
      )}
    </div>
  )
})

export default VideoCard
