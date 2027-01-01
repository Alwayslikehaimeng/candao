import { useEffect, useRef, useState } from 'react'
import { Spin, message, Modal } from 'antd'
import {
  CheckSquareOutlined,
  DeleteOutlined,
  SortAscendingOutlined,
  SortDescendingOutlined,
  ThunderboltOutlined,
  VideoCameraOutlined
} from '@ant-design/icons'
import { useVideoStore } from '../stores/videoStore'
import { useWorkflowStore } from '../stores/workflowStore'
import { GRID_COLUMN_OPTIONS, useEffectiveGridColumns, type GridColumnOption } from '../stores/layoutStore'
import VideoGrid from '../components/VideoGrid'
import QuickSearch from '../components/QuickSearch'
import type { Video } from '../../shared/types'

const SCROLL_KEY = 'homeScrollTop'

interface Props {
  onViewDetail: (video: Video) => void
  onOpenVideoById?: (videoId: number) => void
  onAddMissing?: (code?: string, url?: string) => void
  searchFocusSignal?: number
  onCountsChange?: () => void
}

export default function HomePage({
  onViewDetail,
  onOpenVideoById,
  onAddMissing,
  searchFocusSignal = 0,
  onCountsChange
}: Props) {
  const { videos, loading, filters, setFilters, refreshVideos } = useVideoStore()
  const [batchMode, setBatchMode] = useState(false)
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set())
  const enqueueWorkflow = useWorkflowStore((s) => s.enqueue)
  const { isWide, activeColumns, setCurrentColumns } = useEffectiveGridColumns()
  const scrollRef = useRef<HTMLDivElement>(null)

  const handleBatchWorkflow = async () => {
    if (selectedIds.size === 0) {
      message.warning('请先选择要生成字幕的视频')
      return
    }
    try {
      const res = await enqueueWorkflow(Array.from(selectedIds))
      if (res.enqueuedCount === 0 && res.skippedExistingCount > 0) {
        message.info(`所选 ${res.skippedExistingCount} 部视频均已存在本地字幕，已自动跳过`)
      } else if (res.skippedExistingCount > 0) {
        message.success(`已加入 ${res.enqueuedCount} 部字幕队列（跳过 ${res.skippedExistingCount} 部已有本地字幕）`)
      } else {
        message.success(`已将 ${res.enqueuedCount} 部视频加入后台字幕队列`)
      }
      setSelectedIds(new Set())
      setBatchMode(false)
    } catch (e: any) {
      message.error('加入队列失败: ' + (e?.message || e))
    }
  }

  useEffect(() => {
    refreshVideos()
  }, [filters])

  // B-INV-5: 切换分类时清空不可见选中项，防止“幽灵选中项”被批量误删
  useEffect(() => {
    setSelectedIds(new Set())
  }, [filters.category])

  // 返回时恢复滚动位置，并估算中心卡片序号供动画使用
  const [centerIndex, setCenterIndex] = useState<number | null>(null)
  useEffect(() => {
    const saved = sessionStorage.getItem(SCROLL_KEY)
    if (saved && scrollRef.current) {
      scrollRef.current.scrollTop = parseInt(saved)
      sessionStorage.removeItem(SCROLL_KEY)
      // 只有从详情页返回时才用中心发散动画
      const cols = Math.max(1, Math.floor((scrollRef.current.clientWidth || 1200) / 260))
      const row = Math.floor(parseInt(saved) / 310)
      setCenterIndex(row * cols)
    } else {
      // 切换排序等非返回场景，恢复默认顺序动画
      setCenterIndex(null)
    }
  }, [videos])

  const handleViewDetail = (video: Video) => {
    // 进入详情前保存滚动位置
    if (scrollRef.current) {
      sessionStorage.setItem(SCROLL_KEY, String(scrollRef.current.scrollTop))
    }
    onViewDetail(video)
  }

  const handleToggleSelect = (id: number) => {
    setSelectedIds(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const handleSelectAll = () => {
    if (selectedIds.size === videos.length) {
      setSelectedIds(new Set())
    } else {
      setSelectedIds(new Set(videos.map(v => v.id)))
    }
  }

  const handleBatchDelete = () => {
    if (selectedIds.size === 0) {
      message.warning('请先选择要删除的视频')
      return
    }
    const targetIds = Array.from(selectedIds)
    Modal.confirm({
      title: '确认删除',
      content: `确定要删除选中的 ${targetIds.length} 个视频吗？此操作不可撤销（已加密影片将自动解密还原后移出）。`,
      okText: '删除',
      cancelText: '取消',
      okButtonProps: { danger: true },
      onOk: async () => {
        await window.api.deleteVideosBatch(targetIds)
        message.success(`已删除 ${targetIds.length} 个视频`)
        setSelectedIds(new Set())
        setBatchMode(false)
        refreshVideos()
        onCountsChange?.()
      }
    })
  }

  return (
    <>
      {/* 顶部栏 */}
      <div className="top-bar">
        <div>
          <span className="top-bar-title">全部视频</span>
          <span className="top-bar-count">{videos.length} 部</span>
        </div>
        <div className="top-bar-spacer" />
        {/* 快捷番号查重（默认低调小按钮，点击或按 Ctrl+K 原地展开） */}
        <QuickSearch
          variant="inline"
          focusSignal={searchFocusSignal}
          onSelectVideo={(videoId) => {
            if (scrollRef.current) {
              sessionStorage.setItem(SCROLL_KEY, String(scrollRef.current.scrollTop))
            }
            onOpenVideoById?.(videoId)
          }}
          onAddMissing={onAddMissing}
        />
        {/* 列数选择（小窗 / 全屏分别记忆） */}
        <select
          className="sort-select"
          value={activeColumns}
          onChange={(e) => setCurrentColumns(Number(e.target.value) as GridColumnOption)}
          title={isWide ? '当前为全屏/最大化模式，修改仅作用于全屏列数' : '当前为窗口模式，修改仅作用于小窗列数'}
        >
          {GRID_COLUMN_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {isWide ? '全屏' : '小窗'}: {opt.label}
            </option>
          ))}
        </select>
        {/* 排序控件 */}
        <div className="sort-controls">
          <select
            className="sort-select"
            value={filters.sortBy || 'created_at'}
            onChange={(e) => setFilters({ sortBy: e.target.value as any })}
          >
            <option value="created_at">添加时间</option>
            <option value="play_count">播放次数</option>
            <option value="title">名称</option>
            <option value="release_date">上映时间</option>
            <option value="duration">时长</option>
            <option value="series">系列</option>
          </select>
          <button
            className="top-bar-btn"
            onClick={() => setFilters({ sortOrder: filters.sortOrder === 'asc' ? 'desc' : 'asc' })}
            title={filters.sortOrder === 'asc' ? '当前：正序，点击切换倒序' : '当前：倒序，点击切换正序'}
          >
            {filters.sortOrder === 'asc' ? <SortAscendingOutlined /> : <SortDescendingOutlined />}
          </button>
        </div>
        <button
          className={`top-bar-btn ${batchMode ? 'active' : ''}`}
          onClick={() => { setBatchMode(!batchMode); setSelectedIds(new Set()) }}
          title="批量管理"
        >
          <CheckSquareOutlined />
        </button>
      </div>

      {/* 批量操作栏 */}
      {batchMode && (
        <div className="batch-bar">
          <span className="batch-bar-info">已选 {selectedIds.size} / {videos.length}</span>
          <button className="batch-bar-btn" onClick={handleSelectAll}>
            {selectedIds.size === videos.length ? '取消全选' : '全选'}
          </button>
          <button className="batch-bar-btn" onClick={handleBatchWorkflow} disabled={selectedIds.size === 0}>
            <ThunderboltOutlined /> 批量生成字幕（喰译）
          </button>
          <button className="batch-bar-btn danger" onClick={handleBatchDelete} disabled={selectedIds.size === 0}>
            <DeleteOutlined /> 删除选中
          </button>
          <div style={{ flex: 1 }} />
          <button className="batch-bar-btn" onClick={() => { setBatchMode(false); setSelectedIds(new Set()) }}>
            取消
          </button>
        </div>
      )}

      {/* 视频网格 */}
      <div className="video-grid-wrap" ref={scrollRef}>
        <Spin spinning={loading}>
          {videos.length > 0 ? (
            <VideoGrid
              videos={videos}
              onViewDetail={handleViewDetail}
              onRefresh={() => { refreshVideos(); onCountsChange?.() }}
              selectable={batchMode}
              selectedIds={selectedIds}
              onToggleSelect={handleToggleSelect}
              sortBy={filters.sortBy}
              centerIndex={centerIndex}
            />
          ) : (
            !loading && (
              <div className="empty-state">
                <div className="empty-state-icon"><VideoCameraOutlined /></div>
                <div className="empty-state-title">暂无视频</div>
                <div className="empty-state-desc">点击左侧"添加视频"开始构建你的媒体库</div>
              </div>
            )
          )}
        </Spin>
      </div>
    </>
  )
}
