import { useEffect, useMemo, useRef, useState } from 'react'
import { Modal, Spin, message } from 'antd'
import { DeleteOutlined, PlayCircleOutlined, ReloadOutlined, VideoCameraOutlined, ClockCircleOutlined, HistoryOutlined } from '@ant-design/icons'
import { createRequestGuard, toFileUrl } from '../utils/format'
import type { PlayHistoryItem } from '../../shared/types'

interface Props {
  onOpenVideo: (videoId: number) => void
}

type HistoryTab = 'timeline' | 'ranking'

function formatDuration(seconds: number | null): string {
  if (!seconds) return ''
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  return h > 0 ? `${h}h${m}m` : `${m}m`
}

function getDateKey(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

function getGroupLabel(playedAt: string): string {
  if (!playedAt) return '更早'
  const datePart = playedAt.slice(0, 10)
  const now = new Date()
  const today = getDateKey(now)
  const yesterday = getDateKey(new Date(now.getTime() - 86400000))
  if (datePart === today) return '今天'
  if (datePart === yesterday) return '昨天'
  return datePart
}

function formatPlayedTime(playedAt: string): string {
  if (!playedAt) return '—'
  const datePart = playedAt.slice(0, 10)
  const timePart = playedAt.slice(11, 16)
  const now = new Date()
  const today = getDateKey(now)
  const yesterday = getDateKey(new Date(now.getTime() - 86400000))
  if (datePart === today) return `今天 ${timePart}`
  if (datePart === yesterday) return `昨天 ${timePart}`
  return playedAt.slice(0, 16)
}

const categoryLabels: Record<string, string> = { av: 'AV', fc2: 'FC2', other: '其他' }

export default function HistoryPage({ onOpenVideo }: Props) {
  const [tab, setTab] = useState<HistoryTab>('timeline')
  const [items, setItems] = useState<PlayHistoryItem[]>([])
  const [loading, setLoading] = useState(true)
  const reqGuard = useRef(createRequestGuard())

  const loadData = async (targetTab: HistoryTab = tab) => {
    const token = reqGuard.current.next()
    setLoading(true)
    try {
      const list =
        targetTab === 'timeline'
          ? await window.api.listPlayHistory(200)
          : await window.api.listTopPlayedVideos(100)
      if (!reqGuard.current.isLatest(token)) return
      setItems(list)
    } catch (e: any) {
      if (reqGuard.current.isLatest(token)) {
        message.error('加载观看记录失败: ' + (e?.message || e))
      }
    } finally {
      if (reqGuard.current.isLatest(token)) setLoading(false)
    }
  }

  useEffect(() => {
    loadData(tab)
  }, [tab])

  const grouped = useMemo(() => {
    if (tab !== 'timeline') return []
    const map = new Map<string, PlayHistoryItem[]>()
    for (const item of items) {
      const label = getGroupLabel(item.played_at)
      const arr = map.get(label)
      if (arr) arr.push(item)
      else map.set(label, [item])
    }
    return Array.from(map.entries())
  }, [items, tab])

  const handlePlay = async (e: React.MouseEvent, item: PlayHistoryItem) => {
    e.stopPropagation()
    await window.api.play(item.file_path)
    loadData(tab)
  }

  const handleDeleteItem = async (e: React.MouseEvent, item: PlayHistoryItem) => {
    e.stopPropagation()
    if (!item.history_id) return
    await window.api.deletePlayHistoryItem(item.history_id)
    setItems((prev) => prev.filter((x) => x.history_id !== item.history_id))
  }

  const handleClearAll = () => {
    Modal.confirm({
      title: '清空观看记录',
      content: '确定要清空全部观看记录与播放次数吗？不会影响任何视频文件。',
      okText: '清空',
      cancelText: '取消',
      okButtonProps: { danger: true },
      onOk: async () => {
        await window.api.clearPlayHistory()
        setItems([])
        message.success('已清空观看记录')
      }
    })
  }

  const renderRow = (item: PlayHistoryItem, index: number) => (
    <div
      key={tab === 'timeline' ? `${item.history_id}-${item.video_id}-${index}` : `rank-${item.video_id}`}
      onClick={() => onOpenVideo(item.video_id)}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 14,
        padding: '10px 14px',
        borderRadius: 12,
        background: 'var(--candao-bg-card)',
        border: '1px solid var(--candao-border)',
        cursor: 'pointer',
        transition: 'border-color 0.2s ease, transform 0.15s ease'
      }}
      onMouseEnter={(e) => {
        e.currentTarget.style.borderColor = 'var(--candao-pink)'
      }}
      onMouseLeave={(e) => {
        e.currentTarget.style.borderColor = 'var(--candao-border)'
      }}
    >
      {tab === 'ranking' && (
        <div
          style={{
            width: 26,
            textAlign: 'center',
            fontSize: 14,
            fontWeight: 700,
            color: index < 3 ? 'var(--candao-pink)' : 'var(--candao-text-muted)',
            flexShrink: 0
          }}
        >
          {index + 1}
        </div>
      )}

      {/* 16:9 缩略图 */}
      <div
        style={{
          width: 128,
          height: 72,
          borderRadius: 8,
          overflow: 'hidden',
          background: 'rgba(128,128,128,0.12)',
          flexShrink: 0,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center'
        }}
      >
        {item.cover_path ? (
          <img
            src={toFileUrl(item.cover_path)}
            alt={item.title || item.code}
            style={{ width: '100%', height: '100%', objectFit: 'cover' }}
            loading="lazy"
            decoding="async"
          />
        ) : (
          <VideoCameraOutlined style={{ fontSize: 22, opacity: 0.3 }} />
        )}
      </div>

      {/* 标题与元信息 */}
      <div style={{ flex: 1, minWidth: 0 }}>
        <div
          style={{
            fontSize: 14,
            fontWeight: 600,
            color: 'var(--candao-text)',
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            marginBottom: 6
          }}
        >
          {item.title || item.code}
        </div>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            flexWrap: 'wrap',
            fontSize: 12,
            color: 'var(--candao-text-muted)'
          }}
        >
          <span
            style={{
              padding: '1px 6px',
              borderRadius: 4,
              background: 'rgba(255,143,177,0.14)',
              color: 'var(--candao-pink)',
              fontWeight: 600,
              fontSize: 11
            }}
          >
            {categoryLabels[item.category] || item.category}
          </span>
          <span style={{ fontFamily: 'monospace' }}>{item.code}</span>
          {item.duration ? <span>{formatDuration(item.duration)}</span> : null}
          <span>·</span>
          <span><ClockCircleOutlined style={{ marginRight: 4 }} />{formatPlayedTime(item.played_at)}</span>
          <span>·</span>
          <span style={{ color: 'var(--candao-pink)', fontWeight: 600 }}>已看 {item.play_count} 次</span>
        </div>
      </div>

      {/* 右侧操作 */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
        <button
          className="detail-action-btn primary"
          style={{ padding: '6px 12px', fontSize: 12 }}
          onClick={(e) => handlePlay(e, item)}
        >
          <PlayCircleOutlined /> 播放
        </button>
        {tab === 'timeline' && item.history_id > 0 && (
          <button
            className="top-bar-btn"
            onClick={(e) => handleDeleteItem(e, item)}
            title="移除这条记录"
          >
            <DeleteOutlined />
          </button>
        )}
      </div>
    </div>
  )

  return (
    <>
      <div className="top-bar">
        <span className="top-bar-title">观看记录</span>
        <span className="top-bar-count">共 {items.length} 条</span>
        <div className="top-bar-spacer" />

        <div style={{ display: 'flex', gap: 6 }}>
          <button
            className={`batch-bar-btn ${tab === 'timeline' ? 'active' : ''}`}
            style={{
              borderColor: tab === 'timeline' ? 'var(--candao-pink)' : undefined,
              color: tab === 'timeline' ? 'var(--candao-pink)' : undefined
            }}
            onClick={() => setTab('timeline')}
          >
            按时间
          </button>
          <button
            className={`batch-bar-btn ${tab === 'ranking' ? 'active' : ''}`}
            style={{
              borderColor: tab === 'ranking' ? 'var(--candao-pink)' : undefined,
              color: tab === 'ranking' ? 'var(--candao-pink)' : undefined
            }}
            onClick={() => setTab('ranking')}
          >
            播放排行
          </button>
        </div>

        <button className="top-bar-btn" onClick={() => loadData(tab)} title="刷新">
          <ReloadOutlined />
        </button>
        <button
          className="top-bar-btn"
          onClick={handleClearAll}
          disabled={items.length === 0}
          title="清空观看记录"
        >
          <DeleteOutlined />
        </button>
      </div>

      <div style={{ flex: 1, overflowY: 'auto', padding: '16px 28px 36px' }}>
        <Spin spinning={loading}>
          {items.length === 0 && !loading ? (
            <div className="empty-state">
              <div className="empty-state-icon"><HistoryOutlined /></div>
              <div className="empty-state-title">暂无观看记录</div>
              <div className="empty-state-desc">通过喰导播放视频后，这里会自动记录观看时间与次数</div>
            </div>
          ) : tab === 'timeline' ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 20, maxWidth: 1080 }}>
              {grouped.map(([groupLabel, groupItems]) => (
                <div key={groupLabel}>
                  <div
                    style={{
                      fontSize: 13,
                      fontWeight: 600,
                      color: 'var(--candao-text-muted)',
                      marginBottom: 10,
                      paddingLeft: 4
                    }}
                  >
                    {groupLabel}（{groupItems.length}）
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    {groupItems.map((item, idx) => renderRow(item, idx))}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10, maxWidth: 1080 }}>
              {items.map((item, idx) => renderRow(item, idx))}
            </div>
          )}
        </Spin>
      </div>
    </>
  )
}
