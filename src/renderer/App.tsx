import { useState, useEffect, useRef } from 'react'
import { message } from 'antd'
import {
  AppstoreOutlined,
  PlaySquareOutlined,
  VideoCameraOutlined,
  FolderOutlined,
  TagOutlined,
  HistoryOutlined,
  ThunderboltOutlined,
  SwapOutlined,
  SettingOutlined,
  FireOutlined,
  GlobalOutlined,
  DownOutlined,
  RightOutlined
} from '@ant-design/icons'
import { useVideoStore } from './stores/videoStore'
import { useThemeStore } from './stores/themeStore'
import { useBgStore } from './stores/bgStore'
import { useImmersiveStore } from './stores/immersiveStore'
import { useWorkflowStore } from './stores/workflowStore'
import { useImmersive } from './hooks/useImmersive'
import BackgroundLayer from './components/BackgroundLayer'
import HomePage from './pages/HomePage'
import DetailPage from './pages/DetailPage'
import TagWallPage from './pages/TagWallPage'
import TagDetailPage from './pages/TagDetailPage'
import WorkflowPage from './pages/WorkflowPage'
import HistoryPage from './pages/HistoryPage'
import RankingPage from './pages/RankingPage'
import AddVideoModal from './components/AddVideoModal'
import SettingsModal from './components/SettingsModal'
import type { Video } from '../shared/types'

const RESOURCE_LINKS = [
  { label: 'FANZA', url: 'https://video.dmm.co.jp/av/', icon: new URL('./assets/favicons/fanza.ico', import.meta.url).href },
  { label: 'JavBus', url: 'https://www.javbus.com/', icon: new URL('./assets/favicons/javbus.ico', import.meta.url).href },
  { label: 'XSList', url: 'https://xslist.org/zh', icon: new URL('./assets/favicons/xslist.ico', import.meta.url).href },
  { label: '98堂', url: 'https://dmn12.vip/', icon: new URL('./assets/favicons/dmn12.ico', import.meta.url).href },
  { label: '老王', url: 'https://laowangun.top/', icon: new URL('./assets/favicons/laowang.ico', import.meta.url).href },
  { label: 'Javranking', url: 'https://www.javranking.cc/zh-hans/', icon: new URL('./assets/favicons/javranking.ico', import.meta.url).href }
]

export default function App() {
  const [currentPage, setCurrentPage] = useState<'home' | 'detail' | 'tagwall' | 'tagdetail' | 'workflow' | 'history' | 'ranking'>('home')
  const [detailReturnPage, setDetailReturnPage] = useState<'home' | 'tagdetail' | 'workflow' | 'history' | 'ranking'>('home')
  const [selectedVideoId, setSelectedVideoId] = useState<number | null>(null)
  const [selectedTag, setSelectedTag] = useState<string | null>(null)
  const { filters, setFilters, refreshVideos } = useVideoStore()
  const { initTheme, effectiveTheme } = useThemeStore()
  const { init: initBg, mode: bgMode } = useBgStore()
  const { init: initImmersive, level, sidebarHover } = useImmersiveStore()
  const { init: initWorkflow, tasks: workflowTasks } = useWorkflowStore()

  useImmersive()

  const activeWorkflowCount = workflowTasks.filter(
    (t) => t.overall_status === 'running' || t.overall_status === 'queued' || t.overall_status === 'paused'
  ).length

  const [showAdd, setShowAdd] = useState(false)
  const [addInitialCode, setAddInitialCode] = useState<string | undefined>(undefined)
  const [addInitialUrl, setAddInitialUrl] = useState<string | undefined>(undefined)
  const [showSettings, setShowSettings] = useState(false)
  const [randomPlaying, setRandomPlaying] = useState(false)
  const [categoryCounts, setCategoryCounts] = useState<Record<string, number>>({ all: 0, av: 0, fc2: 0, other: 0 })
  const [linksAutoCollapsed, setLinksAutoCollapsed] = useState(false)
  const [linksManualOpen, setLinksManualOpen] = useState<boolean | null>(null)
  const sidebarRef = useRef<HTMLElement>(null)
  const sidebarLogoRef = useRef<HTMLDivElement>(null)
  const sidebarNavRef = useRef<HTMLElement>(null)
  const sidebarAddBtnRef = useRef<HTMLButtonElement>(null)
  const prevAutoCollapsedRef = useRef<boolean | null>(null)
  const linksAutoHideTimerRef = useRef<number | null>(null)

  const linksExpanded = linksManualOpen !== null ? linksManualOpen : !linksAutoCollapsed

  const clearLinksAutoHideTimer = () => {
    if (linksAutoHideTimerRef.current !== null) {
      window.clearTimeout(linksAutoHideTimerRef.current)
      linksAutoHideTimerRef.current = null
    }
  }

  const scheduleLinksAutoHide = (delayMs: number) => {
    clearLinksAutoHideTimer()
    linksAutoHideTimerRef.current = window.setTimeout(() => {
      linksAutoHideTimerRef.current = null
      setLinksManualOpen(null)
    }, delayMs)
  }

  useEffect(() => {
    if (linksAutoCollapsed && linksManualOpen === true) {
      scheduleLinksAutoHide(8000)
    } else {
      clearLinksAutoHideTimer()
    }
    return () => clearLinksAutoHideTimer()
  }, [linksAutoCollapsed, linksManualOpen])

  useEffect(() => {
    const sidebarEl = sidebarRef.current
    if (!sidebarEl) return
    const checkSpace = () => {
      const totalH = sidebarEl.clientHeight
      const logoH = sidebarLogoRef.current?.offsetHeight || 84
      const navNeededH = sidebarNavRef.current?.scrollHeight || 480
      const addBtnH = (sidebarAddBtnRef.current?.offsetHeight || 42) + 24
      const linksFullH = RESOURCE_LINKS.length * 40 + 44
      const shouldCollapse = totalH < logoH + navNeededH + linksFullH + addBtnH
      if (prevAutoCollapsedRef.current !== shouldCollapse) {
        prevAutoCollapsedRef.current = shouldCollapse
        setLinksAutoCollapsed(shouldCollapse)
        setLinksManualOpen(null)
      }
    }
    checkSpace()
    const observer = new ResizeObserver(checkSpace)
    observer.observe(sidebarEl)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    initTheme()
    initBg()
    initImmersive()
    initWorkflow()
    loadCategoryCounts()
    const unsubVideo = window.api.onWorkflowVideoUpdated(() => {
      refreshVideos()
    })
    return () => unsubVideo()
  }, [])

  const loadCategoryCounts = async () => {
    try {
      const counts = await window.api.getCategoryCounts()
      setCategoryCounts(counts)
    } catch (e) {
      console.error('[App] 加载分类统计失败:', e)
    }
  }

  const handleViewDetail = (video: Video) => {
    setDetailReturnPage(currentPage === 'tagdetail' ? 'tagdetail' : 'home')
    setSelectedVideoId(video.id)
    setCurrentPage('detail')
  }

  const handleBackFromDetail = () => {
    setSelectedVideoId(null)
    setCurrentPage(detailReturnPage)
    refreshVideos()
    loadCategoryCounts()
  }

  const handleSelectTag = (tagName: string) => {
    setSelectedTag(tagName)
    setCurrentPage('tagdetail')
  }

  const handleBackToTagWall = () => {
    setSelectedTag(null)
    setCurrentPage('tagwall')
  }

  const handleRandomPlay = async () => {
    if (randomPlaying) return
    setRandomPlaying(true)
    try {
      // 传入当前筛选条件：随机播放池与筛选结果绑定，筛选变化时自动重建
      const video = await window.api.randomPlay(filters)
      if (!video) {
        message.info('媒体库为空')
        return
      }
      handleViewDetail(video)
    } catch (e: any) {
      message.error('随机播放失败: ' + (e?.message || e))
    } finally {
      setRandomPlaying(false)
    }
  }

  const isWallpaper = bgMode !== 'none'
  const sidebarCollapsed = level >= 1 && !sidebarHover

  useEffect(() => {
    const isDarkTitleBar = isWallpaper || effectiveTheme === 'dark'
    window.api.setTitleBarTheme(isDarkTitleBar).catch(() => {})
  }, [isWallpaper, effectiveTheme])

  const categories = [
    { key: undefined, label: '全部视频', icon: <AppstoreOutlined />, count: categoryCounts.all ?? 0 },
    { key: 'av' as const, label: 'AV', icon: <PlaySquareOutlined />, count: categoryCounts.av ?? 0 },
    { key: 'fc2' as const, label: 'FC2', icon: <VideoCameraOutlined />, count: categoryCounts.fc2 ?? 0 },
    { key: 'other' as const, label: '其他', icon: <FolderOutlined />, count: categoryCounts.other ?? 0 },
  ]

  return (
    <>
      <BackgroundLayer />

      <div className={`app-layout ${isWallpaper ? 'theme-wallpaper' : 'theme-normal'} ${sidebarCollapsed ? 'sidebar-collapsed' : ''}`}>
        {/* 侧边栏 */}
        <aside
          ref={sidebarRef}
          className={`sidebar ${sidebarCollapsed ? 'collapsed' : ''}`}
          onMouseEnter={() => useImmersiveStore.getState().setSidebarHover(true)}
          onMouseLeave={() => useImmersiveStore.getState().setSidebarHover(false)}
        >
          <div ref={sidebarLogoRef} className="sidebar-logo">
            {sidebarCollapsed ? (
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6 }}>
                <div className="sidebar-logo-icon">喰</div>
                <img src={new URL('./assets/icon.png', import.meta.url).href} alt="" style={{ width: 40, height: 40, borderRadius: 10 }} />
              </div>
            ) : (
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <div>
                  <div className="sidebar-logo-text">喰导</div>
                  <div className="sidebar-logo-sub">CANDAO</div>
                </div>
                <img src={new URL('./assets/icon.png', import.meta.url).href} alt="" style={{ width: 48, height: 48, borderRadius: 12 }} />
              </div>
            )}
          </div>

          <nav ref={sidebarNavRef} className="sidebar-nav">
            <div className="sidebar-section">
              {!sidebarCollapsed && <div className="sidebar-section-title">媒体库</div>}
              {categories.map(cat => (
                <div
                  key={cat.key ?? 'all'}
                  className={`sidebar-item ${filters.category === cat.key && currentPage === 'home' ? 'active' : ''}`}
                  onClick={() => { setFilters({ category: cat.key }); setCurrentPage('home') }}
                  title={sidebarCollapsed ? cat.label : undefined}
                >
                  <span className="sidebar-item-icon">{cat.icon}</span>
                  {!sidebarCollapsed && <span className="sidebar-item-label">{cat.label}</span>}
                  {!sidebarCollapsed && <span className="sidebar-item-count">{cat.count}</span>}
                </div>
              ))}
              <div
                className={`sidebar-item ${currentPage === 'tagwall' || currentPage === 'tagdetail' ? 'active' : ''}`}
                onClick={() => setCurrentPage('tagwall')}
                title={sidebarCollapsed ? '标签' : undefined}
              >
                <span className="sidebar-item-icon"><TagOutlined /></span>
                {!sidebarCollapsed && <span className="sidebar-item-label">标签</span>}
              </div>
              <div
                className={`sidebar-item ${currentPage === 'history' ? 'active' : ''}`}
                onClick={() => setCurrentPage('history')}
                title={sidebarCollapsed ? '观看记录' : undefined}
              >
                <span className="sidebar-item-icon"><HistoryOutlined /></span>
                {!sidebarCollapsed && <span className="sidebar-item-label">观看记录</span>}
              </div>
              <div
                className={`sidebar-item ${currentPage === 'ranking' ? 'active' : ''}`}
                onClick={() => setCurrentPage('ranking')}
                title={sidebarCollapsed ? 'FANZA 榜单' : undefined}
              >
                <span className="sidebar-item-icon"><FireOutlined /></span>
                {!sidebarCollapsed && <span className="sidebar-item-label">榜单</span>}
              </div>
            </div>

            <div className="sidebar-divider" />

            <div className="sidebar-section">
              <div
                className={`sidebar-item ${currentPage === 'workflow' ? 'active' : ''}`}
                onClick={() => setCurrentPage('workflow')}
                title={sidebarCollapsed ? '加工队列' : undefined}
              >
                <span className="sidebar-item-icon"><ThunderboltOutlined /></span>
                {!sidebarCollapsed && <span className="sidebar-item-label">加工队列</span>}
                {!sidebarCollapsed && activeWorkflowCount > 0 && (
                  <span className="sidebar-item-count" style={{ color: 'var(--candao-pink)', fontWeight: 700 }}>
                    {activeWorkflowCount}
                  </span>
                )}
              </div>
              <div className="sidebar-item" onClick={handleRandomPlay} title={sidebarCollapsed ? '随机播放' : undefined}>
                <span className="sidebar-item-icon"><SwapOutlined /></span>
                {!sidebarCollapsed && <span className="sidebar-item-label">随机播放</span>}
              </div>
              <div className="sidebar-item" onClick={() => setShowSettings(true)} title={sidebarCollapsed ? '设置' : undefined}>
                <span className="sidebar-item-icon"><SettingOutlined /></span>
                {!sidebarCollapsed && <span className="sidebar-item-label">设置</span>}
              </div>
            </div>
          </nav>

          {/* 快捷链接（高度不足时自动折叠，优先完整展示上方导航） */}
          <div
            className={`sidebar-links ${linksExpanded ? 'expanded' : 'collapsed-links'}`}
            onMouseEnter={() => {
              if (linksAutoCollapsed && linksManualOpen === true) {
                scheduleLinksAutoHide(8000)
              }
            }}
            onMouseLeave={() => {
              if (linksAutoCollapsed && linksManualOpen === true) {
                scheduleLinksAutoHide(4000)
              }
            }}
          >
            <div
              className="sidebar-item sidebar-links-toggle"
              onClick={() => setLinksManualOpen(!linksExpanded)}
              title={linksExpanded ? '收起资源站' : '展开资源站'}
            >
              <span className="sidebar-item-icon"><GlobalOutlined /></span>
              {!sidebarCollapsed && (
                <>
                  <span className="sidebar-item-label">资源站</span>
                  <span className="sidebar-links-arrow">
                    {linksExpanded ? <DownOutlined /> : <RightOutlined />}
                  </span>
                </>
              )}
            </div>
            {linksExpanded && (
              <div className="sidebar-links-list">
                {RESOURCE_LINKS.map((link) => (
                  <div
                    key={link.label}
                    className="sidebar-item"
                    onClick={() => {
                      window.api.openExternal(link.url)
                      if (linksAutoCollapsed && linksManualOpen === true) {
                        scheduleLinksAutoHide(5000)
                      }
                    }}
                    title={sidebarCollapsed ? link.label : undefined}
                  >
                    <img className="sidebar-link-icon" src={link.icon} alt="" />
                    {!sidebarCollapsed && <span className="sidebar-item-label">{link.label}</span>}
                  </div>
                ))}
              </div>
            )}
          </div>

          <button
            ref={sidebarAddBtnRef}
            className="sidebar-add-btn"
            onClick={() => {
              setAddInitialCode(undefined)
              setAddInitialUrl(undefined)
              setShowAdd(true)
            }}
            title={sidebarCollapsed ? '添加视频' : undefined}
          >
            <span>＋</span>
            {!sidebarCollapsed && <span>添加视频</span>}
          </button>
        </aside>

        {/* 主内容区 */}
        <main className={`main-content ${level >= 2 ? 'immersive-l2' : ''} ${level >= 3 ? 'immersive-l3' : ''}`}>
          {currentPage === 'home' && <HomePage onViewDetail={handleViewDetail} onCountsChange={loadCategoryCounts} />}
          {currentPage === 'detail' && selectedVideoId && (
            <DetailPage videoId={selectedVideoId} onBack={handleBackFromDetail} />
          )}
          {currentPage === 'tagwall' && <TagWallPage onSelectTag={handleSelectTag} />}
          {currentPage === 'tagdetail' && selectedTag && (
            <TagDetailPage tag={selectedTag} onBack={handleBackToTagWall} onViewDetail={handleViewDetail} />
          )}
          {currentPage === 'history' && (
            <HistoryPage
              onOpenVideo={(vid) => {
                setDetailReturnPage('history')
                setSelectedVideoId(vid)
                setCurrentPage('detail')
              }}
            />
          )}
          {currentPage === 'workflow' && (
            <WorkflowPage
              onOpenVideo={(vid) => {
                setDetailReturnPage('workflow')
                setSelectedVideoId(vid)
                setCurrentPage('detail')
              }}
            />
          )}
          {currentPage === 'ranking' && (
            <RankingPage
              onOpenVideo={(vid) => {
                setDetailReturnPage('ranking')
                setSelectedVideoId(vid)
                setCurrentPage('detail')
              }}
              onAddToLibrary={(code, url) => {
                setAddInitialCode(code)
                setAddInitialUrl(url)
                setShowAdd(true)
              }}
            />
          )}
        </main>

        <AddVideoModal
          open={showAdd}
          initialCode={addInitialCode}
          initialUrl={addInitialUrl}
          onClose={() => {
            setShowAdd(false)
            setAddInitialCode(undefined)
            setAddInitialUrl(undefined)
          }}
          onRefresh={() => { refreshVideos(); loadCategoryCounts() }}
        />
        <SettingsModal open={showSettings} onClose={() => setShowSettings(false)} />
      </div>
    </>
  )
}
