import { useEffect, useRef, useState, useCallback } from 'react'
import {
  SearchOutlined,
  CloseOutlined,
  CheckCircleFilled,
  InfoCircleOutlined,
  PlusOutlined,
  LockOutlined,
  VideoCameraOutlined
} from '@ant-design/icons'
import { createRequestGuard, formatDuration, toFileUrl } from '../utils/format'
import type { QuickSearchItem, QuickSearchResponse, VideoCategory } from '../../shared/types'

const CATEGORY_LABELS: Record<VideoCategory, string> = {
  av: 'AV',
  fc2: 'FC2',
  other: '其他'
}

export interface QuickSearchProps {
  variant: 'inline' | 'floating'
  /** floating 模式受控显示；inline 模式可忽略 */
  open?: boolean
  /** 递增时触发展开并聚焦（用于首页按 Ctrl+K / Ctrl+F） */
  focusSignal?: number
  onClose?: () => void
  onSelectVideo: (videoId: number) => void
  onAddMissing?: (code?: string, url?: string) => void
}

export default function QuickSearch({
  variant,
  open = false,
  focusSignal = 0,
  onClose,
  onSelectVideo,
  onAddMissing
}: QuickSearchProps) {
  const [expanded, setExpanded] = useState(variant === 'floating' ? open : false)
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(false)
  const [result, setResult] = useState<QuickSearchResponse | null>(null)
  const [dropdownOpen, setDropdownOpen] = useState(false)
  const [activeIndex, setActiveIndex] = useState(0)

  const rootRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const reqGuard = useRef(createRequestGuard())
  const debounceRef = useRef<number | null>(null)

  const isVisible = variant === 'floating' ? open : expanded

  const focusInput = useCallback(() => {
    window.requestAnimationFrame(() => {
      const el = inputRef.current
      if (el) {
        el.focus()
        el.select()
      }
    })
  }, [])

  const collapse = useCallback(
    (clearText = false) => {
      setDropdownOpen(false)
      if (clearText) {
        reqGuard.current.invalidate()
        setQuery('')
        setResult(null)
        setLoading(false)
      }
      if (variant === 'floating') {
        onClose?.()
      } else {
        setExpanded(false)
      }
    },
    [variant, onClose]
  )

  // floating 模式同步外部 open 状态
  useEffect(() => {
    if (variant !== 'floating') return
    setExpanded(open)
    if (open) {
      focusInput()
    } else {
      reqGuard.current.invalidate()
      setQuery('')
      setResult(null)
      setLoading(false)
      setDropdownOpen(false)
    }
  }, [variant, open, focusInput])

  // inline 模式响应外部快捷键聚焦信号
  useEffect(() => {
    if (variant !== 'inline' || !focusSignal) return
    setExpanded(true)
    if (query.trim()) setDropdownOpen(true)
    focusInput()
  }, [variant, focusSignal, focusInput])

  // 点击任意外部区域立即收起并清空
  useEffect(() => {
    if (!isVisible) return
    const handleMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null
      if (rootRef.current && target && rootRef.current.contains(target)) return
      collapse(true)
    }
    document.addEventListener('mousedown', handleMouseDown)
    return () => document.removeEventListener('mousedown', handleMouseDown)
  }, [isVisible, collapse])

  // 防抖查询（100ms，兼顾打字流畅与即贴即出）
  useEffect(() => {
    if (debounceRef.current !== null) {
      window.clearTimeout(debounceRef.current)
      debounceRef.current = null
    }

    const trimmed = query.trim()
    if (!trimmed) {
      reqGuard.current.invalidate()
      setResult(null)
      setLoading(false)
      setActiveIndex(0)
      return
    }

    const token = reqGuard.current.next()
    setLoading(true)
    setDropdownOpen(true)

    debounceRef.current = window.setTimeout(async () => {
      debounceRef.current = null
      try {
        const res = await window.api.quickSearchVideos(trimmed, 15)
        if (!reqGuard.current.isLatest(token)) return
        setResult(res)
        setActiveIndex(0)
      } catch (e) {
        if (reqGuard.current.isLatest(token)) {
          console.error('[QuickSearch] 搜索失败:', e)
          setResult(null)
        }
      } finally {
        if (reqGuard.current.isLatest(token)) {
          setLoading(false)
        }
      }
    }, 90)

    return () => {
      if (debounceRef.current !== null) {
        window.clearTimeout(debounceRef.current)
        debounceRef.current = null
      }
    }
  }, [query])

  const items = result?.items ?? []

  const handleOpenItem = (item: QuickSearchItem) => {
    collapse(true)
    onSelectVideo(item.id)
  }

  const handleAddMissing = () => {
    if (!onAddMissing) return
    const trimmed = query.trim()
    const isUrl = /^https?:\/\//i.test(trimmed)
    const code = result?.parsedCode || (!isUrl ? trimmed : undefined)
    const url = isUrl ? trimmed : undefined
    collapse(true)
    onAddMissing(code, url)
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      collapse(true)
      return
    }
    if (!dropdownOpen || items.length === 0) return

    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setActiveIndex((prev) => (prev + 1) % items.length)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActiveIndex((prev) => (prev - 1 + items.length) % items.length)
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const target = items[activeIndex] || items[0]
      if (target) handleOpenItem(target)
    }
  }

  // inline 收起态：极低调小按钮
  if (variant === 'inline' && !expanded) {
    return (
      <button
        type="button"
        className="top-bar-btn qs-trigger-btn"
        onClick={() => {
          setExpanded(true)
          if (query.trim()) setDropdownOpen(true)
          focusInput()
        }}
        title="搜索"
        aria-label="搜索"
      >
        <SearchOutlined />
      </button>
    )
  }

  if (variant === 'floating' && !open) {
    return null
  }

  const trimmed = query.trim()
  const showPanel = dropdownOpen && trimmed.length > 0
  const exactItems = items.filter((it) => it.matchType === 'exact_code')
  const otherItems = items.filter((it) => it.matchType !== 'exact_code')
  const canSuggestAdd = Boolean(onAddMissing && !loading && result && !result.hasExactMatch && (result.parsedCode || /^https?:\/\//i.test(trimmed)))

  const renderItem = (item: QuickSearchItem, flatIdx: number) => {
    const coverUrl = toFileUrl(item.cover_path)
    const durationText = formatDuration(item.duration)
    const isActive = flatIdx === activeIndex
    return (
      <div
        key={item.id}
        className={`qs-item ${isActive ? 'is-active' : ''} ${item.matchType === 'exact_code' ? 'is-exact' : ''}`}
        onMouseEnter={() => setActiveIndex(flatIdx)}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => handleOpenItem(item)}
      >
        <div className="qs-item-thumb">
          {coverUrl ? (
            <img src={coverUrl} alt="" loading="lazy" />
          ) : (
            <VideoCameraOutlined className="qs-item-thumb-placeholder" />
          )}
        </div>
        <div className="qs-item-body">
          <div className="qs-item-top">
            <span className="qs-item-code">{item.code}</span>
            <span className={`qs-cat-badge cat-${item.category}`}>
              {CATEGORY_LABELS[item.category] || item.category}
            </span>
            {item.matchType === 'exact_code' && (
              <span className="qs-exact-pill">已有</span>
            )}
            {item.is_encrypted && (
              <LockOutlined className="qs-lock-icon" title="已加密存放于保险库" />
            )}
            {durationText && <span className="qs-item-duration">{durationText}</span>}
          </div>
          <div className="qs-item-sub">
            {item.title || (item.actors.length > 0 ? item.actors.join(' / ') : '无标题')}
          </div>
        </div>
      </div>
    )
  }

  const searchBox = (
    <div ref={rootRef} className={`qs-root ${variant === 'floating' ? 'qs-root-floating' : 'qs-root-inline'}`}>
      <div className="qs-input-box">
        <SearchOutlined className="qs-input-icon" />
        <input
          ref={inputRef}
          type="text"
          className="qs-input"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onFocus={() => {
            if (query.trim()) setDropdownOpen(true)
          }}
          onKeyDown={handleKeyDown}
          spellCheck={false}
          autoComplete="off"
        />
        {query ? (
          <button
            type="button"
            className="qs-clear-btn"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              setQuery('')
              setResult(null)
              setDropdownOpen(false)
              focusInput()
            }}
            title="清空"
            aria-label="清空"
          >
            <CloseOutlined />
          </button>
        ) : (
          <button
            type="button"
            className="qs-clear-btn"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => collapse(true)}
            title="收起"
            aria-label="收起"
          >
            <CloseOutlined />
          </button>
        )}
      </div>

      {showPanel && (
        <div className="qs-dropdown">
          <div className={`qs-status-bar ${result?.hasExactMatch ? 'is-hit' : result && result.parsedCode && !result.hasExactMatch ? 'is-miss' : ''}`}>
            <div className="qs-status-left">
              {loading && !result ? (
                <span className="qs-status-text">搜索中...</span>
              ) : result?.hasExactMatch ? (
                <>
                  <CheckCircleFilled className="qs-status-icon hit" />
                  <span className="qs-status-text">
                    已有
                    {result.parsedCode ? <strong className="qs-parsed-code">{result.parsedCode}</strong> : null}
                  </span>
                </>
              ) : result?.parsedCode ? (
                <>
                  <InfoCircleOutlined className="qs-status-icon miss" />
                  <span className="qs-status-text">
                    暂无 <strong className="qs-parsed-code">{result.parsedCode}</strong>
                  </span>
                </>
              ) : result && result.totalMatches > 0 ? (
                <span className="qs-status-text">共 {result.totalMatches} 部</span>
              ) : (
                <>
                  <InfoCircleOutlined className="qs-status-icon miss" />
                  <span className="qs-status-text">暂无匹配</span>
                </>
              )}
            </div>
            {canSuggestAdd && (
              <button
                type="button"
                className="qs-add-action"
                onMouseDown={(e) => e.preventDefault()}
                onClick={handleAddMissing}
              >
                <PlusOutlined /> 去添加
              </button>
            )}
          </div>

          {/* 匹配列表 */}
          {items.length > 0 ? (
            <div className="qs-list">
              {exactItems.map((item, i) => renderItem(item, i))}
              {otherItems.length > 0 && (
                <>
                  {(!result?.hasExactMatch && result?.parsedCode) || exactItems.length > 0 ? (
                    <div className="qs-section-label">相似匹配</div>
                  ) : null}
                  {otherItems.map((item, idx) => renderItem(item, exactItems.length + idx))}
                </>
              )}
            </div>
          ) : !loading ? (
            <div className="qs-empty">无匹配结果</div>
          ) : null}
        </div>
      )}
    </div>
  )

  if (variant === 'floating') {
    return <div className="qs-floating-layer">{searchBox}</div>
  }

  return searchBox
}
