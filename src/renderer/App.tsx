import { Suspense, lazy, useState, useEffect, useRef } from 'react'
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
  GlobalOutlined
} from '@ant-design/icons'
import { useVideoStore } from './stores/videoStore'
import { useThemeStore } from './stores/themeStore'
import { useBgStore } from './stores/bgStore'
import { useWorkflowStore } from './stores/workflowStore'
import { useAddQueueStore, type AddQueueTask } from './stores/addQueueStore'
import BackgroundLayer from './components/BackgroundLayer'
import AddQueueToast from './components/AddQueueToast'
import QuickSearch from './components/QuickSearch'
import { SidebarIcon } from './components/SidebarIcons'
import HomePage from './pages/HomePage'
import type { Video } from '../shared/types'

const DetailPage = lazy(() => import('./pages/DetailPage'))
const TagWallPage = lazy(() => import('./pages/TagWallPage'))
const TagDetailPage = lazy(() => import('./pages/TagDetailPage'))
const WorkflowPage = lazy(() => import('./pages/WorkflowPage'))
const HistoryPage = lazy(() => import('./pages/HistoryPage'))
const RankingPage = lazy(() => import('./pages/RankingPage'))
const AddVideoModal = lazy(() => import('./components/AddVideoModal'))
const SettingsModal = lazy(() => import('./components/SettingsModal'))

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
  const filters = useVideoStore((s) => s.filters)
  const setFilters = useVideoStore((s) => s.setFilters)
  const refreshVideos = useVideoStore((s) => s.refreshVideos)
  const initTheme = useThemeStore((s) => s.initTheme)
  const effectiveTheme = useThemeStore((s) => s.effectiveTheme)
  const initBg = useBgStore((s) => s.init)
  const bgMode = useBgStore((s) => s.mode)
  const initWorkflow = useWorkflowStore((s) => s.init)
  const activeWorkflowCount = useWorkflowStore(
    (s) => s.tasks.filter((t) => t.overall_status === 'running' || t.overall_status === 'queued' || t.overall_status === 'paused').length
  )

  const [showAdd, setShowAdd] = useState(false)
  const [addInitialCode, setAddInitialCode] = useState<string | undefined>(undefined)
  const [addInitialUrl, setAddInitialUrl] = useState<string | undefined>(undefined)
  const [addInitialDraft, setAddInitialDraft] = useState<AddQueueTask | null>(null)
  const [showSettings, setShowSettings] = useState(false)
  const [randomPlaying, setRandomPlaying] = useState(false)
  const [homeSearchFocusSignal, setHomeSearchFocusSignal] = useState(0)
  const [floatingSearchOpen, setFloatingSearchOpen] = useState(false)
  const [linksAutoCollapsed, setLinksAutoCollapsed] = useState(false)
  const [linksManualOpen, setLinksManualOpen] = useState<boolean | null>(null)
  const [sidebarTip, setSidebarTip] = useState<{ text: string; top: number; left: number } | null>(null)
  const sidebarRef = useRef<HTMLElement>(null)
  const sidebarLogoRef = useRef<HTMLDivElement>(null)
  const sidebarNavRef = useRef<HTMLElement>(null)
  const sidebarAddBtnRef = useRef<HTMLButtonElement>(null)
  const prevAutoCollapsedRef = useRef<boolean | null>(null)
  const linksAutoHideTimerRef = useRef<number | null>(null)
  const tipTimerRef = useRef<number | null>(null)

  const hideSidebarTip = () => {
    if (tipTimerRef.current !== null) {
      window.clearTimeout(tipTimerRef.current)
      tipTimerRef.current = null
    }
    setSidebarTip(null)
  }

  const scheduleSidebarTip = (text: string, el: HTMLElement) => {
    hideSidebarTip()
    const rect = el.getBoundingClientRect()
    tipTimerRef.current = window.setTimeout(() => {
      tipTimerRef.current = null
      setSidebarTip({
        text,
        top: rect.top + rect.height / 2,
        left: rect.right + 10
      })
    }, 2000)
  }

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
    const bootKeys = [
      'theme_mode', 'theme_dark_start', 'theme_dark_end',
      'bg_mode', 'bg_images', 'bg_videos', 'bg_current_image_id', 'bg_current_video_id',
      'bg_blur', 'bg_brightness', 'bg_saturation', 'bg_rotation_enabled', 'bg_rotation_interval'
    ]
    window.api.getSettingsBatch(bootKeys)
      .then((batch) => {
        initTheme(batch)
        initBg(batch)
      })
      .catch(() => {
        initTheme()
        initBg()
      })
    initWorkflow()
    useAddQueueStore.getState().setOnVideoAdded(() => {
      refreshVideos()
    })
    let refreshTimer: number | null = null
    const unsubVideo = window.api.onWorkflowVideoUpdated(() => {
      if (refreshTimer !== null) window.clearTimeout(refreshTimer)
      refreshTimer = window.setTimeout(() => {
        refreshTimer = null
        refreshVideos()
      }, 250)
    })
    return () => {
      useAddQueueStore.getState().setOnVideoAdded(null)
      if (tipTimerRef.current !== null) window.clearTimeout(tipTimerRef.current)
      if (refreshTimer !== null) window.clearTimeout(refreshTimer)
      unsubVideo()
    }
  }, [])

  const handleViewDetail = (video: Video) => {
    if (currentPage !== 'detail') {
      const returnable = currentPage === 'tagwall' ? 'home' : currentPage
      setDetailReturnPage(returnable)
    }
    setSelectedVideoId(video.id)
    setCurrentPage('detail')
  }

  const handleOpenVideoById = (videoId: number) => {
    if (currentPage !== 'detail') {
      const returnable = currentPage === 'tagwall' ? 'home' : currentPage
      setDetailReturnPage(returnable)
    }
    setSelectedVideoId(videoId)
    setCurrentPage('detail')
  }

  const handleQuickAddMissing = (code?: string, url?: string) => {
    setAddInitialDraft(null)
    setAddInitialCode(code)
    setAddInitialUrl(url)
    setShowAdd(true)
  }

  // 全局快捷搜索热键：Ctrl+K / Ctrl+F
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (showAdd || showSettings) return
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return
      const key = e.key.toLowerCase()
      if (key !== 'k' && key !== 'f') return

      const target = e.target as HTMLElement | null
      const isEditingInput = Boolean(
        target &&
          (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable) &&
          !target.classList.contains('qs-input')
      )
      // Ctrl+F 在其他页面输入框聚焦时不抢占；Ctrl+K 全局呼出
      if (key === 'f' && isEditingInput) return

      e.preventDefault()
      if (currentPage === 'home') {
        setHomeSearchFocusSignal((n) => n + 1)
      } else {
        setFloatingSearchOpen(true)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [currentPage, showAdd, showSettings])

  // 切回首页时自动关闭非首页浮动搜索栏
  useEffect(() => {
    if (currentPage === 'home' && floatingSearchOpen) {
      setFloatingSearchOpen(false)
    }
  }, [currentPage, floatingSearchOpen])

  const handleBackFromDetail = () => {
    setSelectedVideoId(null)
    setCurrentPage(detailReturnPage)
    if (detailReturnPage !== 'home') {
      refreshVideos()
    }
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

  useEffect(() => {
    const isDarkTitleBar = isWallpaper || effectiveTheme === 'dark'
    window.api.setTitleBarTheme(isDarkTitleBar).catch(() => {})
  }, [isWallpaper, effectiveTheme])

  const categories = [
    { key: undefined, label: '全部视频', icon: <SidebarIcon name="all" fallback={<AppstoreOutlined />} /> },
    { key: 'av' as const, label: 'AV', icon: <SidebarIcon name="av" fallback={<PlaySquareOutlined />} size="1.28em" /> },
    { key: 'fc2' as const, label: 'FC2', icon: <SidebarIcon name="fc2" fallback={<VideoCameraOutlined />} size="1.3em" /> },
    { key: 'other' as const, label: '其他', icon: <SidebarIcon name="other" fallback={<FolderOutlined />} /> },
  ]

  const tipProps = (label: string) => ({
    onMouseEnter: (e: React.MouseEvent<HTMLElement>) => scheduleSidebarTip(label, e.currentTarget),
    onMouseLeave: hideSidebarTip
  })

  return (
    <>
      <BackgroundLayer />

      <div className={`app-layout ${isWallpaper ? 'theme-wallpaper' : 'theme-normal'}`}>
        {/* 纯图标侧边栏（悬停 2 秒显示文字提示） */}
        <aside ref={sidebarRef} className="sidebar">
          <div ref={sidebarLogoRef} className="sidebar-logo">
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6 }}>
              <div className="sidebar-logo-icon">喰</div>
              <img src={new URL('./assets/icon.png', import.meta.url).href} alt="" style={{ width: 40, height: 40, borderRadius: 10 }} />
            </div>
          </div>

          <nav ref={sidebarNavRef} className="sidebar-nav" onScroll={hideSidebarTip}>
            <div className="sidebar-section">
              {categories.map(cat => (
                <div
                  key={cat.key ?? 'all'}
                  className={`sidebar-item ${filters.category === cat.key && currentPage === 'home' ? 'active' : ''}`}
                  onClick={() => { hideSidebarTip(); setFilters({ category: cat.key }); setCurrentPage('home') }}
                  {...tipProps(cat.label)}
                >
                  <span className="sidebar-item-icon">{cat.icon}</span>
                </div>
              ))}
              <div
                className={`sidebar-item ${currentPage === 'tagwall' || currentPage === 'tagdetail' ? 'active' : ''}`}
                onClick={() => { hideSidebarTip(); setCurrentPage('tagwall') }}
                {...tipProps('标签')}
              >
                <span className="sidebar-item-icon"><SidebarIcon name="tag" fallback={<TagOutlined />} /></span>
              </div>
              <div
                className={`sidebar-item ${currentPage === 'history' ? 'active' : ''}`}
                onClick={() => { hideSidebarTip(); setCurrentPage('history') }}
                {...tipProps('观看记录')}
              >
                <span className="sidebar-item-icon"><SidebarIcon name="history" fallback={<HistoryOutlined />} /></span>
              </div>
              <div
                className={`sidebar-item ${currentPage === 'ranking' ? 'active' : ''}`}
                onClick={() => { hideSidebarTip(); setCurrentPage('ranking') }}
                {...tipProps('榜单')}
              >
                <span className="sidebar-item-icon"><SidebarIcon name="ranking" fallback={<FireOutlined />} /></span>
              </div>
            </div>

            <div className="sidebar-divider" />

            <div className="sidebar-section">
              <div
                className={`sidebar-item ${currentPage === 'workflow' ? 'active' : ''}`}
                onClick={() => { hideSidebarTip(); setCurrentPage('workflow') }}
                {...tipProps(activeWorkflowCount > 0 ? `加工队列 (${activeWorkflowCount})` : '加工队列')}
              >
                <span className="sidebar-item-icon"><SidebarIcon name="workflow" fallback={<ThunderboltOutlined />} /></span>
                {activeWorkflowCount > 0 && <span className="sidebar-item-badge">{activeWorkflowCount}</span>}
              </div>
              <div
                className="sidebar-item"
                onClick={() => { hideSidebarTip(); handleRandomPlay() }}
                {...tipProps('随机播放')}
              >
                <span className="sidebar-item-icon"><SidebarIcon name="random" fallback={<SwapOutlined />} /></span>
              </div>
              <div
                className="sidebar-item"
                onClick={() => { hideSidebarTip(); setShowSettings(true) }}
                {...tipProps('设置')}
              >
                <span className="sidebar-item-icon"><SidebarIcon name="settings" fallback={<SettingOutlined />} /></span>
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
              onClick={() => { hideSidebarTip(); setLinksManualOpen(!linksExpanded) }}
              {...tipProps(linksExpanded ? '收起资源站' : '资源站')}
            >
              <span className="sidebar-item-icon"><SidebarIcon name="links" fallback={<GlobalOutlined />} /></span>
            </div>
            {linksExpanded && (
              <div className="sidebar-links-list" onScroll={hideSidebarTip}>
                {RESOURCE_LINKS.map((link) => (
                  <div
                    key={link.label}
                    className="sidebar-item"
                    onClick={() => {
                      hideSidebarTip()
                      window.api.openExternal(link.url)
                      if (linksAutoCollapsed && linksManualOpen === true) {
                        scheduleLinksAutoHide(5000)
                      }
                    }}
                    {...tipProps(link.label)}
                  >
                    <img className="sidebar-link-icon" src={link.icon} alt="" />
                  </div>
                ))}
              </div>
            )}
          </div>

          <button
            ref={sidebarAddBtnRef}
            className="sidebar-add-btn"
            onClick={() => {
              hideSidebarTip()
              setAddInitialCode(undefined)
              setAddInitialUrl(undefined)
              setAddInitialDraft(null)
              setShowAdd(true)
            }}
            {...tipProps('添加视频')}
          >
            <SidebarIcon name="add" fallback={<span>＋</span>} size="1.15em" />
          </button>
        </aside>

        {sidebarTip && (
          <div
            className="sidebar-hover-tooltip"
            style={{ top: sidebarTip.top, left: sidebarTip.left }}
          >
            {sidebarTip.text}
          </div>
        )}

        {/* 主内容区 */}
        <main className="main-content">
          {currentPage === 'home' && (
            <HomePage
              onViewDetail={handleViewDetail}
              onOpenVideoById={handleOpenVideoById}
              onAddMissing={handleQuickAddMissing}
              searchFocusSignal={homeSearchFocusSignal}
            />
          )}
          <Suspense fallback={null}>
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
                  setAddInitialDraft(null)
                  setAddInitialCode(code)
                  setAddInitialUrl(url)
                  setShowAdd(true)
                }}
              />
            )}
          </Suspense>
          {currentPage !== 'home' && (
            <QuickSearch
              variant="floating"
              open={floatingSearchOpen}
              onClose={() => setFloatingSearchOpen(false)}
              onSelectVideo={handleOpenVideoById}
              onAddMissing={handleQuickAddMissing}
            />
          )}
        </main>

        {showAdd && (
          <Suspense fallback={null}>
            <AddVideoModal
              open={showAdd}
              initialCode={addInitialCode}
              initialUrl={addInitialUrl}
              initialDraft={addInitialDraft}
              onClose={() => {
                setShowAdd(false)
                setAddInitialCode(undefined)
                setAddInitialUrl(undefined)
                setAddInitialDraft(null)
              }}
              onRefresh={() => { refreshVideos() }}
            />
          </Suspense>
        )}
        {showSettings && (
          <Suspense fallback={null}>
            <SettingsModal open={showSettings} onClose={() => setShowSettings(false)} />
          </Suspense>
        )}
        <AddQueueToast
          onManualFallback={(task) => {
            useAddQueueStore.getState().removeTask(task.id)
            setAddInitialCode(undefined)
            setAddInitialUrl(undefined)
            setAddInitialDraft(task)
            setShowAdd(true)
          }}
        />
      </div>
    </>
  )
}
