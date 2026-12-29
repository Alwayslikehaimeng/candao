import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { message } from 'antd'
import {
  SearchOutlined,
  LeftOutlined,
  RightOutlined,
  SyncOutlined,
  HeartOutlined,
  RiseOutlined,
  FireOutlined,
  FallOutlined,
  TrophyOutlined,
  PlusOutlined,
  CheckCircleOutlined,
  ThunderboltOutlined,
  StarFilled,
  WarningOutlined,
  ReloadOutlined,
  ClockCircleOutlined
} from '@ant-design/icons'
import type {
  DailyRankingReport,
  WeeklyRankingReport,
  RealtimeRankingReport,
  RealtimeRankingItem,
  RankingAvailablePeriods,
  RankingSyncStatus,
  RankingWorkView
} from '../../shared/types'
import '../styles/ranking.css'

interface Props {
  onOpenVideo: (videoId: number) => void
  onAddToLibrary: (code: string, url: string) => void
}

const REALTIME_EXPIRE_MS = 11 * 60 * 1000 // 超过 11 分钟视为过期一期以上
const MANUAL_DEBOUNCE_MS = 30 * 1000 // 30 秒内手动刷新不重复请求

/** 计算下一个对齐整 10 分钟后 1 分钟（:01:05 / :11:05 / ...）的时间戳 */
function getNextRealtimeSlotMs(nowMs = Date.now()): number {
  const now = new Date(nowMs)
  const next = new Date(nowMs)
  next.setSeconds(5, 0)
  const currentMin = now.getMinutes()
  const baseTen = Math.floor(currentMin / 10) * 10
  let targetMin = baseTen + 1
  if (currentMin > targetMin || (currentMin === targetMin && now.getSeconds() >= 5)) {
    targetMin += 10
  }
  if (targetMin >= 60) {
    next.setHours(next.getHours() + 1)
    next.setMinutes(targetMin - 60)
  } else {
    next.setMinutes(targetMin)
  }
  return next.getTime()
}

function formatCountdown(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000))
  const m = Math.floor(totalSec / 60)
  const s = totalSec % 60
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

function formatBjTimeHm(utcIso: string): string {
  const ms = Date.parse(utcIso)
  if (!Number.isFinite(ms)) return ''
  const d = new Date(ms + 8 * 60 * 60 * 1000)
  const hh = String(d.getUTCHours()).padStart(2, '0')
  const mm = String(d.getUTCMinutes()).padStart(2, '0')
  return `${hh}:${mm}`
}

function getTrendTone(label: string): string {
  if (label.includes('上升') || label.includes('回榜')) return 'up'
  if (label.includes('高位')) return 'high'
  if (label.includes('回落')) return 'warn'
  if (label.includes('掉出') || label.includes('下滑')) return 'down'
  if (label.includes('新进')) return 'new'
  return 'high'
}

function getRankBadgeClass(rank: number): string {
  if (rank === 1) return 'ranking-rank-badge gold'
  if (rank === 2) return 'ranking-rank-badge silver'
  if (rank === 3) return 'ranking-rank-badge bronze'
  return 'ranking-rank-badge'
}

function normalizeCodeForSearch(raw: string): string {
  const compact = (raw || '').toLowerCase().replace(/[\s\-_]+/g, '')
  return compact.replace(/([a-z]+)0+(\d+)/g, '$1$2')
}

function matchesKeyword(work: RankingWorkView, kw: string): boolean {
  if (!kw) return true
  const q = kw.trim().toLowerCase()
  if (!q) return true
  if (work.id.toLowerCase().includes(q)) return true
  if (work.displayCode.toLowerCase().includes(q)) return true
  if (work.makerId && work.makerId.toLowerCase().includes(q)) return true

  // 番号宽松匹配：大小写不敏感、连字符/下划线可有可无、数字前导零等价（如 SNOS-377 / snos377 / snos00377）
  const qCompact = q.replace(/[\s\-_]+/g, '')
  const qNorm = normalizeCodeForSearch(q)
  if (qCompact) {
    const codeCandidates = [work.id, work.displayCode, work.makerId || ''].filter(Boolean)
    for (const c of codeCandidates) {
      const cCompact = c.toLowerCase().replace(/[\s\-_]+/g, '')
      if (cCompact.includes(qCompact)) return true
      if (qNorm && normalizeCodeForSearch(c).includes(qNorm)) return true
    }
  }

  if (work.title.toLowerCase().includes(q)) return true
  if (work.titleZh && work.titleZh.toLowerCase().includes(q)) return true
  if (work.actresses.some((a) => a.toLowerCase().includes(q))) return true
  if (work.actressesZh.some((a) => a.toLowerCase().includes(q))) return true
  return false
}

function RankingCover({
  work,
  badgeText,
  badgeRank,
  saleName,
  onOpenExternal,
  onOpenVideo
}: {
  work: RankingWorkView
  badgeText: string
  badgeRank: number
  saleName?: string | null
  onOpenExternal: (url: string) => void
  onOpenVideo: (videoId: number) => void
}) {
  const [imgFailed, setImgFailed] = useState(false)

  useEffect(() => {
    setImgFailed(false)
  }, [work.packageLarge, work.id])

  const coverUrl = work.packageLarge || work.packageMedium

  return (
    <div className="ranking-cover-wrap" onClick={() => onOpenExternal(work.url)} title="点击在浏览器打开作品页">
      {coverUrl && !imgFailed ? (
        <img
          className="ranking-cover-img"
          src={coverUrl}
          alt={work.displayCode}
          loading="lazy"
          onError={() => setImgFailed(true)}
        />
      ) : (
        <div className="ranking-cover-placeholder">
          <div className="ranking-cover-placeholder-code">{work.displayCode}</div>
          <div style={{ fontSize: 11, opacity: 0.6 }}>点击打开 FANZA 详情页</div>
        </div>
      )}

      <span className={getRankBadgeClass(badgeRank)}>{badgeText}</span>

      {work.libraryVideoId !== null && (
        <button
          type="button"
          className="ranking-lib-badge"
          onClick={(e) => {
            e.stopPropagation()
            onOpenVideo(work.libraryVideoId!)
          }}
          title="点击跳转到本地视频详情"
        >
          <CheckCircleOutlined style={{ marginRight: 3 }} />
          已入库
        </button>
      )}

      <span className="ranking-code-overlay">{work.displayCode}</span>
      {saleName && <span className="ranking-sale-overlay" title={saleName}>{saleName}</span>}
    </div>
  )
}

export default function RankingPage({ onOpenVideo, onAddToLibrary }: Props) {
  const [tab, setTab] = useState<'realtime' | 'daily' | 'weekly'>('realtime')
  const [keyword, setKeyword] = useState('')
  const [periods, setPeriods] = useState<RankingAvailablePeriods>({ dates: [], weeks: [] })
  const [selectedDate, setSelectedDate] = useState<string>('')
  const [selectedWeek, setSelectedWeek] = useState<string>('recent7')

  const [realtime, setRealtime] = useState<RealtimeRankingReport | null>(null)
  const [realtimeLoading, setRealtimeLoading] = useState(false)
  const [showAll100, setShowAll100] = useState(false)
  const [nextSlotMs, setNextSlotMs] = useState<number>(() => getNextRealtimeSlotMs())
  const [countdownText, setCountdownText] = useState<string>(() => formatCountdown(getNextRealtimeSlotMs() - Date.now()))

  const [daily, setDaily] = useState<DailyRankingReport | null>(null)
  const [weekly, setWeekly] = useState<WeeklyRankingReport | null>(null)
  const [status, setStatus] = useState<RankingSyncStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const [syncing, setSyncing] = useState(false)

  const bodyRef = useRef<HTMLDivElement>(null)
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const realtimeInFlightRef = useRef(false)
  const lastLiveSuccessAtRef = useRef(0)
  const realtimeRef = useRef<RealtimeRankingReport | null>(null)
  realtimeRef.current = realtime

  const loadPeriodsAndStatus = useCallback(async () => {
    const [p, st] = await Promise.all([
      window.api.getRankingPeriods(),
      window.api.getRankingStatus()
    ])
    setPeriods(p)
    setStatus(st)
    setSelectedDate((prev) => {
      if (prev && p.dates.some((d) => d.date === prev)) return prev
      return p.dates[0]?.date || ''
    })
    setSelectedWeek((prev) => {
      if (prev && p.weeks.some((w) => w.key === prev)) return prev
      return p.weeks[0]?.key || 'recent7'
    })
    return p
  }, [])

  /** 加载实时榜单（skipCrawl=true 仅读本地最新一期；false 触发实时抓取并落库） */
  const loadRealtime = useCallback(
    async (opts?: { skipCrawl?: boolean; isManual?: boolean }) => {
      const skipCrawl = Boolean(opts?.skipCrawl)
      if (!skipCrawl && realtimeInFlightRef.current) return

      // 手动刷新 30 秒防抖：若刚刚实时抓取成功且不足 30 秒，直接复用最新数据
      if (
        opts?.isManual &&
        !skipCrawl &&
        realtimeRef.current?.isLive &&
        Date.now() - lastLiveSuccessAtRef.current < MANUAL_DEBOUNCE_MS
      ) {
        message.info('刚刚已刷新，直接使用最新实时数据')
        const rep = await window.api.getRealtimeRanking({ skipCrawl: true })
        setRealtime(rep)
        return
      }

      if (!skipCrawl) {
        realtimeInFlightRef.current = true
        setRealtimeLoading(true)
      }
      try {
        const rep = await window.api.getRealtimeRanking({ skipCrawl })
        setRealtime(rep)
        if (!skipCrawl) {
          if (rep.isLive) {
            lastLiveSuccessAtRef.current = Date.now()
            if (opts?.isManual) {
              message.success(`实时榜已更新（${rep.windowEndBjLabel}）`)
            }
          }
          // 刷新可选周期（确保日榜/周榜同步感知新入库的这一期）
          loadPeriodsAndStatus().catch(() => {})
        }
      } catch (e: any) {
        console.error('[RankingPage] 加载实时榜失败:', e)
        if (opts?.isManual) {
          message.error('实时抓取失败: ' + (e?.message || e))
        }
      } finally {
        if (!skipCrawl) {
          realtimeInFlightRef.current = false
          setRealtimeLoading(false)
          setNextSlotMs(getNextRealtimeSlotMs())
        }
      }
    },
    [loadPeriodsAndStatus]
  )

  const loadReport = useCallback(async (curTab: 'daily' | 'weekly', dateStr: string, weekKey: string) => {
    setLoading(true)
    try {
      if (curTab === 'daily') {
        if (!dateStr) {
          setDaily(null)
        } else {
          const rep = await window.api.getDailyRanking(dateStr)
          setDaily(rep)
        }
      } else {
        const rep = await window.api.getWeeklyRanking(weekKey || 'recent7')
        setWeekly(rep)
      }
    } catch (e: any) {
      console.error('[RankingPage] 加载榜单失败:', e)
    } finally {
      setLoading(false)
    }
  }, [])

  // 首次挂载：加载周期状态 + 先秒显本地最新一期再立即发起实时抓取
  useEffect(() => {
    loadPeriodsAndStatus().catch(() => setLoading(false))
    loadRealtime({ skipCrawl: true })
      .then(() => loadRealtime({ skipCrawl: false }))
      .catch(() => {})
  }, [loadPeriodsAndStatus, loadRealtime])

  // 切页签时按需加载
  useEffect(() => {
    if (tab === 'realtime') {
      const cur = realtimeRef.current
      const isExpired =
        !cur?.windowEndUtc || Date.now() - Date.parse(cur.windowEndUtc) >= REALTIME_EXPIRE_MS
      if (cur && isExpired) {
        loadRealtime({ skipCrawl: false })
      }
      setNextSlotMs(getNextRealtimeSlotMs())
      return
    }
    if (tab === 'daily') {
      if (selectedDate) {
        loadReport('daily', selectedDate, selectedWeek)
      } else if (periods.dates.length === 0) {
        setLoading(false)
      }
    } else {
      loadReport('weekly', selectedDate, selectedWeek)
    }
  }, [tab, selectedDate, selectedWeek, periods.dates.length, loadReport, loadRealtime])

  // 实时页前台自动刷新倒计时（对齐整 10 分钟后 1 分钟；切页签或窗口隐藏到托盘时暂停）
  useEffect(() => {
    if (tab !== 'realtime') return

    let targetMs = getNextRealtimeSlotMs()
    setNextSlotMs(targetMs)
    setCountdownText(formatCountdown(targetMs - Date.now()))

    const tick = () => {
      if (document.hidden) return
      const now = Date.now()
      const remain = targetMs - now
      if (remain <= 0) {
        targetMs = getNextRealtimeSlotMs(now + 2000)
        setNextSlotMs(targetMs)
        setCountdownText(formatCountdown(targetMs - now))
        loadRealtime({ skipCrawl: false })
      } else {
        setCountdownText(formatCountdown(remain))
      }
    }

    const timer = setInterval(tick, 1000)

    const onVisibilityChange = () => {
      if (!document.hidden && tab === 'realtime') {
        const cur = realtimeRef.current
        const isExpired =
          !cur?.windowEndUtc || Date.now() - Date.parse(cur.windowEndUtc) >= REALTIME_EXPIRE_MS
        targetMs = getNextRealtimeSlotMs()
        setNextSlotMs(targetMs)
        setCountdownText(formatCountdown(targetMs - Date.now()))
        if (isExpired) {
          loadRealtime({ skipCrawl: false })
        }
      }
    }

    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [tab, loadRealtime])

  // 监听主进程同步/抓取/翻译补全推送，静默刷新当前视图（不重复触发爬网）
  useEffect(() => {
    const unsub = window.api.onRankingUpdated((nextStatus) => {
      setStatus(nextStatus)
      if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current)
      refreshTimerRef.current = setTimeout(async () => {
        const p = await loadPeriodsAndStatus()
        if (tab === 'realtime') {
          const rep = await window.api.getRealtimeRanking({ skipCrawl: true })
          setRealtime(rep)
        } else if (tab === 'daily') {
          const targetDate = selectedDate || p.dates[0]?.date || ''
          if (targetDate) {
            const rep = await window.api.getDailyRanking(targetDate)
            setDaily(rep)
          }
        } else if (tab === 'weekly') {
          const rep = await window.api.getWeeklyRanking(selectedWeek || 'recent7')
          setWeekly(rep)
        }
      }, 400)
    })
    return () => {
      unsub()
      if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current)
    }
  }, [tab, selectedDate, selectedWeek, loadPeriodsAndStatus])

  const handleOpenExternal = (url: string) => {
    if (url) window.api.openExternal(url)
  }

  const handleManualSync = async () => {
    if (syncing) return
    setSyncing(true)
    try {
      const res = await window.api.syncRankingNow(false)
      setStatus(res.status)
      if (res.result.success) {
        message.success(res.result.message)
      } else {
        message.warning(res.result.message)
      }
    } catch (e: any) {
      message.error('同步失败: ' + (e?.message || e))
    } finally {
      setSyncing(false)
    }
  }

  // 日期前后翻页（dates 按最新在前降序排列）
  const dateIdx = periods.dates.findIndex((d) => d.date === selectedDate)
  const canPrevDate = dateIdx >= 0 && dateIdx < periods.dates.length - 1
  const canNextDate = dateIdx > 0

  const weekIdx = periods.weeks.findIndex((w) => w.key === selectedWeek)
  const canPrevWeek = weekIdx >= 0 && weekIdx < periods.weeks.length - 1
  const canNextWeek = weekIdx > 0

  // 实时榜：有搜索词时在全部 100 名中搜索，无搜索词时默认前 40（可切换全部 100）
  const filteredRealtime = useMemo(() => {
    const all = realtime?.items || []
    if (keyword.trim()) {
      return all.filter((e) => matchesKeyword(e.work, keyword))
    }
    return showAll100 ? all : all.slice(0, 40)
  }, [realtime, keyword, showAll100])

  const filteredOverall = useMemo(
    () => (daily?.overall || []).filter((e) => matchesKeyword(e.work, keyword)),
    [daily, keyword]
  )
  const filteredRisers = useMemo(
    () => (daily?.topRisers || []).filter((e) => matchesKeyword(e.work, keyword)),
    [daily, keyword]
  )
  const filteredNewTop40 = useMemo(
    () => (daily?.newTop40 || []).filter((e) => matchesKeyword(e.work, keyword)),
    [daily, keyword]
  )
  const filteredDropped = useMemo(
    () => (daily?.droppedTop40 || []).filter((e) => matchesKeyword(e.work, keyword)),
    [daily, keyword]
  )
  const filteredWeekly = useMemo(
    () => (weekly?.items || []).filter((e) => matchesKeyword(e.work, keyword)),
    [weekly, keyword]
  )

  const scrollToSection = (id: string) => {
    const el = document.getElementById(id)
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  const renderPrice = (eff: number | null, reg: number | null) => {
    if (eff === null && reg === null) return null
    const showEff = eff ?? reg
    const hasDiscount = eff !== null && reg !== null && eff < reg
    return (
      <span>
        <span className="ranking-price-eff">¥{showEff?.toLocaleString()}</span>
        {hasDiscount && <span className="ranking-price-reg">¥{reg?.toLocaleString()}</span>}
      </span>
    )
  }

  const renderWishlist = (latest: number, delta: number | null) => (
    <span title="收藏数及较上期/期间变化">
      <HeartOutlined style={{ color: '#FF6B9D', marginRight: 4 }} />
      {latest.toLocaleString()}
      {delta !== null && delta !== 0 && (
        <span className={delta > 0 ? 'ranking-delta-pos' : 'ranking-delta-neg'} style={{ marginLeft: 4 }}>
          {delta > 0 ? `+${delta.toLocaleString()}` : delta.toLocaleString()}
        </span>
      )}
    </span>
  )

  const renderRealtimeDiff = (item: RealtimeRankingItem) => {
    if (item.diffStatus === 'up' && item.rankDelta) {
      return (
        <span className="ranking-diff-badge up" title={`较上期第 ${item.prevRank} 名上升 ${item.rankDelta} 位`}>
          ▲{item.rankDelta}
        </span>
      )
    }
    if (item.diffStatus === 'down' && item.rankDelta) {
      return (
        <span className="ranking-diff-badge down" title={`较上期第 ${item.prevRank} 名下降 ${Math.abs(item.rankDelta)} 位`}>
          ▼{Math.abs(item.rankDelta)}
        </span>
      )
    }
    if (item.diffStatus === 'same') {
      return (
        <span className="ranking-diff-badge same" title="与上期名次持平">
          —
        </span>
      )
    }
    if (item.diffStatus === 'new') {
      return (
        <span className="ranking-diff-badge new" title="上一期不在前 100 名">
          NEW
        </span>
      )
    }
    return null
  }

  const renderLibraryAction = (work: RankingWorkView) => {
    if (work.libraryVideoId !== null) {
      return (
        <button
          type="button"
          className="ranking-open-lib-btn"
          onClick={() => onOpenVideo(work.libraryVideoId!)}
        >
          查看详情
        </button>
      )
    }
    return (
      <button
        type="button"
        className="ranking-add-btn"
        onClick={() => onAddToLibrary(work.displayCode, work.url)}
      >
        <PlusOutlined style={{ marginRight: 3 }} />
        加入媒体库
      </button>
    )
  }

  return (
    <div className="ranking-page">
      {/* 顶部控制栏 */}
      <div className="ranking-header">
        <div className="ranking-header-row">
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <div className="ranking-tabs">
              <button
                type="button"
                className={`ranking-tab-btn ${tab === 'realtime' ? 'active' : ''}`}
                onClick={() => setTab('realtime')}
              >
                <ThunderboltOutlined style={{ marginRight: 5 }} />
                实时
              </button>
              <button
                type="button"
                className={`ranking-tab-btn ${tab === 'daily' ? 'active' : ''}`}
                onClick={() => setTab('daily')}
              >
                <FireOutlined style={{ marginRight: 5 }} />
                日榜
              </button>
              <button
                type="button"
                className={`ranking-tab-btn ${tab === 'weekly' ? 'active' : ''}`}
                onClick={() => setTab('weekly')}
              >
                <TrophyOutlined style={{ marginRight: 5 }} />
                周榜 TOP30
              </button>
            </div>

            {tab === 'daily' && periods.dates.length > 0 && (
              <div className="ranking-period-nav">
                <button
                  type="button"
                  className="ranking-nav-icon-btn"
                  disabled={!canPrevDate}
                  onClick={() => canPrevDate && setSelectedDate(periods.dates[dateIdx + 1].date)}
                  title="前一天"
                >
                  <LeftOutlined />
                </button>
                <select
                  className="ranking-period-select"
                  value={selectedDate}
                  onChange={(e) => setSelectedDate(e.target.value)}
                >
                  {periods.dates.map((d) => (
                    <option key={d.date} value={d.date}>
                      {d.date}（{d.snapshotCount} 期）
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="ranking-nav-icon-btn"
                  disabled={!canNextDate}
                  onClick={() => canNextDate && setSelectedDate(periods.dates[dateIdx - 1].date)}
                  title="后一天"
                >
                  <RightOutlined />
                </button>
              </div>
            )}

            {tab === 'weekly' && periods.weeks.length > 0 && (
              <div className="ranking-period-nav">
                <button
                  type="button"
                  className="ranking-nav-icon-btn"
                  disabled={!canPrevWeek}
                  onClick={() => canPrevWeek && setSelectedWeek(periods.weeks[weekIdx + 1].key)}
                  title="上一周"
                >
                  <LeftOutlined />
                </button>
                <select
                  className="ranking-period-select"
                  value={selectedWeek}
                  onChange={(e) => setSelectedWeek(e.target.value)}
                >
                  {periods.weeks.map((w) => (
                    <option key={w.key} value={w.key}>
                      {w.label}（{w.snapshotCount} 期）
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="ranking-nav-icon-btn"
                  disabled={!canNextWeek}
                  onClick={() => canNextWeek && setSelectedWeek(periods.weeks[weekIdx - 1].key)}
                  title="下一周"
                >
                  <RightOutlined />
                </button>
              </div>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flex: 1, justifyContent: 'flex-end' }}>
            <div className="ranking-search-box">
              <SearchOutlined className="ranking-search-icon" />
              <input
                className="ranking-search-input"
                placeholder="搜番号 / 演员（中/日）/ 标题（中/日）..."
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
              />
              {keyword && (
                <button
                  type="button"
                  className="ranking-search-clear"
                  onClick={() => setKeyword('')}
                >
                  ✕
                </button>
              )}
            </div>

            {tab === 'realtime' ? (
              <button
                type="button"
                className="ranking-nav-icon-btn"
                onClick={() => loadRealtime({ skipCrawl: false, isManual: true })}
                disabled={realtimeLoading}
                title="立即抓取最新一期 FANZA 实时榜"
                style={{ width: 'auto', padding: '0 12px', gap: 5, fontSize: 12 }}
              >
                <ReloadOutlined spin={realtimeLoading} />
                <span>{realtimeLoading ? '抓取中...' : '刷新'}</span>
              </button>
            ) : (
              <button
                type="button"
                className="ranking-nav-icon-btn"
                onClick={handleManualSync}
                disabled={syncing || status?.syncing}
                title={status?.lastSyncMessage || '立即同步中转数据'}
                style={{ width: 'auto', padding: '0 10px', gap: 5, fontSize: 12 }}
              >
                <SyncOutlined spin={syncing || status?.syncing} />
                <span>{syncing || status?.syncing ? '同步中' : '同步'}</span>
              </button>
            )}
          </div>
        </div>

        {/* 第二行状态栏 */}
        <div className="ranking-meta-bar">
          {tab === 'realtime' ? (
            <>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <span className={`ranking-source-tag ${realtime?.isLive ? 'live' : 'local'}`}>
                  <span className={`ranking-live-dot ${realtime?.isLive ? 'live' : 'local'}`} />
                  <span>{realtime?.isLive ? '实时抓取' : '本地数据'}</span>
                </span>

                {realtime?.windowEndBjLabel && (
                  <span className="ranking-meta-pill">
                    <span>榜单窗口：{realtime.windowEndBjLabel}（北京时间）</span>
                    <span>·</span>
                    <strong>共 {realtime.items.length} 名</strong>
                  </span>
                )}

                <span
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12, color: 'var(--candao-text-muted)' }}
                  title={`下一次自动刷新时间：${new Date(nextSlotMs).toLocaleTimeString()}`}
                >
                  <ClockCircleOutlined />
                  <span>下次自动刷新：{countdownText}</span>
                </span>
              </div>

              {realtime && realtime.items.length > 40 && !keyword.trim() && (
                <button
                  type="button"
                  className="ranking-anchor-pill"
                  onClick={() => setShowAll100((v) => !v)}
                >
                  {showAll100 ? '仅显示前 40 名' : `显示全部 ${realtime.items.length} 名`}
                </button>
              )}
            </>
          ) : (
            <>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                {tab === 'daily' && daily && (
                  <span className="ranking-meta-pill">
                    <span>{daily.rangeLabel}</span>
                    <span>·</span>
                    <strong>实记 {daily.snapshotCount} 期</strong>
                  </span>
                )}
                {tab === 'weekly' && weekly && (
                  <span className="ranking-meta-pill">
                    <span>{weekly.rangeLabel}</span>
                    <span>·</span>
                    <strong>实记 {weekly.snapshotCount} 期</strong>
                  </span>
                )}
                {status && (
                  <span style={{ fontSize: 11.5, color: 'var(--candao-text-muted)' }}>
                    本地累计 {status.totalSnapshots} 期（本地抓 {status.localSnapshots} / 中转 {status.relaySnapshots}）
                  </span>
                )}
              </div>

              {tab === 'daily' && daily && daily.snapshotCount > 0 && (
                <div className="ranking-section-pills">
                  <button type="button" className="ranking-anchor-pill" onClick={() => scrollToSection('sec-overall')}>
                    总榜 ({filteredOverall.length})
                  </button>
                  <button type="button" className="ranking-anchor-pill" onClick={() => scrollToSection('sec-risers')}>
                    涨幅最大 ({filteredRisers.length})
                  </button>
                  <button type="button" className="ranking-anchor-pill" onClick={() => scrollToSection('sec-new40')}>
                    新进前40 ({filteredNewTop40.length})
                  </button>
                  <button type="button" className="ranking-anchor-pill" onClick={() => scrollToSection('sec-dropped')}>
                    掉出前40 ({filteredDropped.length})
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* 内容主体 */}
      <div className="ranking-body" ref={bodyRef}>
        {tab === 'realtime' ? (
          <>
            {/* 实时抓取失败降级横幅 */}
            {realtime && !realtime.isLive && realtime.fallbackError && (
              <div className="ranking-fallback-banner">
                <div className="ranking-fallback-banner-text">
                  <div style={{ fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6 }}>
                    <WarningOutlined />
                    <span>
                      {realtime.windowEndBjLabel
                        ? `实时抓取失败，显示本地最新数据（${realtime.windowEndBjLabel}）`
                        : '实时抓取失败，本地暂无历史快照'}
                    </span>
                  </div>
                  <div className="ranking-fallback-reason">失败原因：{realtime.fallbackError}</div>
                </div>
                <button
                  type="button"
                  className="btn-succubus btn-succubus-primary"
                  disabled={realtimeLoading}
                  onClick={() => loadRealtime({ skipCrawl: false, isManual: true })}
                  style={{ fontSize: 12, padding: '5px 14px' }}
                >
                  {realtimeLoading ? '重试中...' : '重试'}
                </button>
              </div>
            )}

            {!realtime && realtimeLoading ? (
              <div className="ranking-empty">
                <SyncOutlined spin style={{ fontSize: 28, color: '#FF6B9D' }} />
                <div>正在抓取 FANZA 实时榜单前 100 名...</div>
              </div>
            ) : !realtime || realtime.items.length === 0 ? (
              <div className="ranking-empty">
                <ThunderboltOutlined style={{ fontSize: 36, color: '#9B59B6' }} />
                <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--candao-text)' }}>暂无实时榜单数据</div>
                <div style={{ fontSize: 12 }}>请检查代理设置后点击下方按钮重试</div>
                <button
                  type="button"
                  className="btn-succubus btn-succubus-primary"
                  disabled={realtimeLoading}
                  onClick={() => loadRealtime({ skipCrawl: false, isManual: true })}
                >
                  {realtimeLoading ? '抓取中...' : '立即抓取'}
                </button>
              </div>
            ) : (
              <section className="ranking-section">
                <div className="ranking-section-header">
                  <div className="ranking-section-title">
                    <span className="ranking-section-accent" />
                    <ThunderboltOutlined style={{ color: '#FF6B9D' }} />
                    <span>FANZA 2D AV 实时排名</span>
                  </div>
                  <div className="ranking-section-sub">
                    当前展示 {filteredRealtime.length} / {realtime.items.length} 名 · 与上一期快照实时对比
                  </div>
                </div>

                {filteredRealtime.length === 0 ? (
                  <div style={{ color: 'var(--candao-text-muted)', fontSize: 13 }}>无匹配搜索条件的作品</div>
                ) : (
                  <div className="ranking-card-grid">
                    {filteredRealtime.map((item) => {
                      const displayTitle = item.work.titleZh || item.work.title
                      const isNewRelease = item.work.releaseStatus === 'NEW_RELEASE'
                      return (
                        <div
                          key={item.work.id}
                          className={`ranking-card ${item.rank <= 3 ? `top-${item.rank}` : ''}`}
                        >
                          <RankingCover
                            work={item.work}
                            badgeText={`#${item.rank}`}
                            badgeRank={item.rank}
                            saleName={item.saleName}
                            onOpenExternal={handleOpenExternal}
                            onOpenVideo={onOpenVideo}
                          />

                          <div className="ranking-card-body">
                            <div className="ranking-notation-row">
                              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                {renderRealtimeDiff(item)}
                                {item.work.exclusive && (
                                  <span className="ranking-flag-tag exclusive">独占</span>
                                )}
                                {isNewRelease && (
                                  <span className="ranking-flag-tag new-release">新作</span>
                                )}
                              </div>
                              {item.reviewAvg !== null && item.reviewTotal !== null && item.reviewTotal > 0 && (
                                <span className="ranking-rating-chip" title={`评分 ${item.reviewAvg.toFixed(2)}（${item.reviewTotal} 条评论）`}>
                                  <StarFilled style={{ fontSize: 11 }} />
                                  <span>{item.reviewAvg.toFixed(1)}</span>
                                  <span style={{ color: 'var(--candao-text-muted)', fontWeight: 400, fontSize: 11 }}>
                                    ({item.reviewTotal})
                                  </span>
                                </span>
                              )}
                            </div>

                            <div
                              className="ranking-title"
                              title={displayTitle}
                              onClick={() => handleOpenExternal(item.work.url)}
                            >
                              {displayTitle}
                            </div>

                            {item.work.actressesZh.length > 0 && (
                              <div className="ranking-actresses">
                                {item.work.actressesZh.slice(0, 4).map((name, i) => (
                                  <span key={`${name}-${i}`} className="ranking-actress-tag">
                                    {name}
                                  </span>
                                ))}
                                {item.work.actressesZh.length > 4 && (
                                  <span className="ranking-actress-tag">+{item.work.actressesZh.length - 4}</span>
                                )}
                              </div>
                            )}

                            {item.work.genresZh.length > 0 && (
                              <div className="ranking-genres">
                                {item.work.genresZh.slice(0, 6).map((g, i) => (
                                  <span key={`${g}-${i}`} className="ranking-genre-tag">
                                    {g}
                                  </span>
                                ))}
                              </div>
                            )}

                            <div className="ranking-stats-footer">
                              <div className="ranking-metrics">
                                {renderWishlist(item.wishlist, item.wishlistDelta)}
                                {renderPrice(item.priceEffective, item.priceRegular)}
                              </div>
                              {renderLibraryAction(item.work)}
                            </div>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}

                {realtime.items.length > 40 && !keyword.trim() && (
                  <div className="ranking-show-all-wrap">
                    <button
                      type="button"
                      className="btn-succubus btn-succubus-secondary"
                      onClick={() => setShowAll100((v) => !v)}
                    >
                      {showAll100 ? '收起，仅显示前 40 名' : `展开显示全部 ${realtime.items.length} 名`}
                    </button>
                  </div>
                )}
              </section>
            )}
          </>
        ) : loading && !daily && !weekly ? (
          <div className="ranking-empty">
            <SyncOutlined spin style={{ fontSize: 28, color: '#FF6B9D' }} />
            <div>正在加载榜单数据...</div>
          </div>
        ) : tab === 'daily' ? (
          !daily || daily.snapshotCount === 0 ? (
            <div className="ranking-empty">
              <FireOutlined style={{ fontSize: 36, color: '#9B59B6' }} />
              <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--candao-text)' }}>暂无该日期的榜单数据</div>
              <div style={{ fontSize: 12 }}>
                {status?.syncing
                  ? '正在从中转服务器同步历史数据包，请稍候...'
                  : '可点击右上角「同步」拉取历史数据包，或等待本地每 10 分钟自动抓取'}
              </div>
              <button
                type="button"
                className="btn-succubus btn-succubus-primary"
                onClick={handleManualSync}
                disabled={syncing || status?.syncing}
              >
                立即同步历史数据
              </button>
            </div>
          ) : (
            <>
              {/* 第一节：总榜 */}
              <section id="sec-overall" className="ranking-section">
                <div className="ranking-section-header">
                  <div className="ranking-section-title">
                    <span className="ranking-section-accent" />
                    <span>日榜总榜（期间进过前 40）</span>
                  </div>
                  <div className="ranking-section-sub">
                    共 {filteredOverall.length} 部 · 按期间最高名次排序（并列比收藏增长）
                  </div>
                </div>

                {filteredOverall.length === 0 ? (
                  <div style={{ color: 'var(--candao-text-muted)', fontSize: 13 }}>无匹配搜索条件的作品</div>
                ) : (
                  <div className="ranking-card-grid">
                    {filteredOverall.map((item) => {
                      const displayTitle = item.work.titleZh || item.work.title
                      const latestText = item.latestRank === null ? '出' : String(item.latestRank)
                      return (
                        <div
                          key={item.work.id}
                          className={`ranking-card ${item.bestRank <= 3 ? `top-${item.bestRank}` : ''}`}
                        >
                          <RankingCover
                            work={item.work}
                            badgeText={`#${item.bestRank}`}
                            badgeRank={item.bestRank}
                            saleName={item.saleName}
                            onOpenExternal={handleOpenExternal}
                            onOpenVideo={onOpenVideo}
                          />

                          <div className="ranking-card-body">
                            <div className="ranking-notation-row">
                              <span className="ranking-notation-text" title={item.rankNotation}>
                                {item.bestRank}（{item.firstRank}→{item.bestRank}→{latestText}）
                              </span>
                              <span className={`ranking-trend-chip ${getTrendTone(item.trendLabel)}`}>
                                {item.trendLabel}
                              </span>
                            </div>

                            <div
                              className="ranking-title"
                              title={displayTitle}
                              onClick={() => handleOpenExternal(item.work.url)}
                            >
                              {displayTitle}
                            </div>

                            {item.work.actressesZh.length > 0 && (
                              <div className="ranking-actresses">
                                {item.work.actressesZh.slice(0, 4).map((name, i) => (
                                  <span key={`${name}-${i}`} className="ranking-actress-tag">
                                    {name}
                                  </span>
                                ))}
                                {item.work.actressesZh.length > 4 && (
                                  <span className="ranking-actress-tag">+{item.work.actressesZh.length - 4}</span>
                                )}
                              </div>
                            )}

                            {item.work.genresZh.length > 0 && (
                              <div className="ranking-genres">
                                {item.work.genresZh.slice(0, 6).map((g, i) => (
                                  <span key={`${g}-${i}`} className="ranking-genre-tag">
                                    {g}
                                  </span>
                                ))}
                              </div>
                            )}

                            <div className="ranking-stats-footer">
                              <div className="ranking-metrics">
                                {renderWishlist(item.wishlistLatest, item.wishlistDelta)}
                                {renderPrice(item.priceEffective, item.priceRegular)}
                              </div>
                              {renderLibraryAction(item.work)}
                            </div>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}
              </section>

              {/* 第二节：涨幅最大 TOP10 */}
              <section id="sec-risers" className="ranking-section">
                <div className="ranking-section-header">
                  <div className="ranking-section-title">
                    <span className="ranking-section-accent" />
                    <RiseOutlined style={{ color: '#22c55e' }} />
                    <span>涨幅最大 TOP10</span>
                  </div>
                  <div className="ranking-section-sub">首期名次 − 最高名次（未进前 100 按 101 计）</div>
                </div>

                {filteredRisers.length === 0 ? (
                  <div style={{ color: 'var(--candao-text-muted)', fontSize: 13 }}>暂无符合条件的涨幅记录</div>
                ) : (
                  <div className="ranking-compact-grid">
                    {filteredRisers.map((item, idx) => {
                      const displayTitle = item.work.titleZh || item.work.title
                      const startText = item.firstRank === null ? '出(101)' : String(item.firstRank)
                      return (
                        <div key={item.work.id} className="ranking-card">
                          <RankingCover
                            work={item.work}
                            badgeText={`▲ +${item.rise}`}
                            badgeRank={idx + 1}
                            onOpenExternal={handleOpenExternal}
                            onOpenVideo={onOpenVideo}
                          />
                          <div className="ranking-card-body">
                            <div className="ranking-notation-row">
                              <span className="ranking-notation-text">
                                {startText} → #{item.bestRank}
                              </span>
                              <span className="ranking-trend-chip up">飙升 {item.rise} 位</span>
                            </div>
                            <div
                              className="ranking-title"
                              title={displayTitle}
                              onClick={() => handleOpenExternal(item.work.url)}
                            >
                              {displayTitle}
                            </div>
                            {item.work.actressesZh.length > 0 && (
                              <div className="ranking-actresses">
                                {item.work.actressesZh.slice(0, 3).map((name, i) => (
                                  <span key={`${name}-${i}`} className="ranking-actress-tag">
                                    {name}
                                  </span>
                                ))}
                              </div>
                            )}
                            <div className="ranking-stats-footer">
                              <div className="ranking-metrics">
                                {renderWishlist(item.wishlistLatest, item.wishlistDelta)}
                              </div>
                              {renderLibraryAction(item.work)}
                            </div>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}
              </section>

              {/* 第三节：期间新进前40 */}
              <section id="sec-new40" className="ranking-section">
                <div className="ranking-section-header">
                  <div className="ranking-section-title">
                    <span className="ranking-section-accent" />
                    <FireOutlined style={{ color: '#FF6B9D' }} />
                    <span>期间新进前 40</span>
                  </div>
                  <div className="ranking-section-sub">共 {filteredNewTop40.length} 部 · 按首次进入前 40 时间排序</div>
                </div>

                {filteredNewTop40.length === 0 ? (
                  <div style={{ color: 'var(--candao-text-muted)', fontSize: 13 }}>本期无新进前 40 的作品</div>
                ) : (
                  <div className="ranking-compact-grid">
                    {filteredNewTop40.map((item) => {
                      const displayTitle = item.work.titleZh || item.work.title
                      return (
                        <div key={item.work.id} className="ranking-card">
                          <RankingCover
                            work={item.work}
                            badgeText={`#${item.firstTop40Rank}`}
                            badgeRank={item.bestRank}
                            onOpenExternal={handleOpenExternal}
                            onOpenVideo={onOpenVideo}
                          />
                          <div className="ranking-card-body">
                            <div className="ranking-notation-row">
                              <span className="ranking-notation-text">
                                {formatBjTimeHm(item.firstTop40AtUtc)} 首进 #{item.firstTop40Rank}
                              </span>
                              <span className="ranking-trend-chip new">最高 #{item.bestRank}</span>
                            </div>
                            <div
                              className="ranking-title"
                              title={displayTitle}
                              onClick={() => handleOpenExternal(item.work.url)}
                            >
                              {displayTitle}
                            </div>
                            {item.work.actressesZh.length > 0 && (
                              <div className="ranking-actresses">
                                {item.work.actressesZh.slice(0, 3).map((name, i) => (
                                  <span key={`${name}-${i}`} className="ranking-actress-tag">
                                    {name}
                                  </span>
                                ))}
                              </div>
                            )}
                            <div className="ranking-stats-footer">
                              <div className="ranking-metrics">
                                {renderWishlist(item.wishlistLatest, item.wishlistDelta)}
                              </div>
                              {renderLibraryAction(item.work)}
                            </div>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}
              </section>

              {/* 第四节：掉出前40 */}
              <section id="sec-dropped" className="ranking-section">
                <div className="ranking-section-header">
                  <div className="ranking-section-title">
                    <span className="ranking-section-accent" />
                    <FallOutlined style={{ color: '#f87171' }} />
                    <span>掉出前 40</span>
                  </div>
                  <div className="ranking-section-sub">共 {filteredDropped.length} 部 · 上一期在前 40，最新一期不在前 40</div>
                </div>

                {filteredDropped.length === 0 ? (
                  <div style={{ color: 'var(--candao-text-muted)', fontSize: 13 }}>暂无掉出前 40 的作品</div>
                ) : (
                  <div className="ranking-compact-grid">
                    {filteredDropped.map((item) => {
                      const displayTitle = item.work.titleZh || item.work.title
                      const latestText = item.latestRank === null ? '出' : `#${item.latestRank}`
                      return (
                        <div key={item.work.id} className="ranking-card">
                          <RankingCover
                            work={item.work}
                            badgeText={`#${item.prevRank}→${latestText}`}
                            badgeRank={99}
                            onOpenExternal={handleOpenExternal}
                            onOpenVideo={onOpenVideo}
                          />
                          <div className="ranking-card-body">
                            <div className="ranking-notation-row">
                              <span className="ranking-notation-text">
                                上期 #{item.prevRank} → 最新 {latestText}
                              </span>
                              <span className="ranking-trend-chip down">掉出前40</span>
                            </div>
                            <div
                              className="ranking-title"
                              title={displayTitle}
                              onClick={() => handleOpenExternal(item.work.url)}
                            >
                              {displayTitle}
                            </div>
                            {item.work.actressesZh.length > 0 && (
                              <div className="ranking-actresses">
                                {item.work.actressesZh.slice(0, 3).map((name, i) => (
                                  <span key={`${name}-${i}`} className="ranking-actress-tag">
                                    {name}
                                  </span>
                                ))}
                              </div>
                            )}
                            <div className="ranking-stats-footer">
                              <div className="ranking-metrics">
                                {renderWishlist(item.wishlistLatest, item.wishlistDelta)}
                              </div>
                              {renderLibraryAction(item.work)}
                            </div>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}
              </section>
            </>
          )
        ) : /* 周榜 TOP30 */ !weekly || weekly.snapshotCount === 0 ? (
          <div className="ranking-empty">
            <TrophyOutlined style={{ fontSize: 36, color: '#9B59B6' }} />
            <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--candao-text)' }}>暂无该周的榜单数据</div>
          </div>
        ) : (
          <section className="ranking-section">
            <div className="ranking-section-header">
              <div className="ranking-section-title">
                <span className="ranking-section-accent" />
                <TrophyOutlined style={{ color: '#fbbf24' }} />
                <span>周榜 TOP30（积分制）</span>
              </div>
              <div className="ranking-section-sub">
                每期进前 40 按 (41 − 名次) 累加积分 · 并列比最高名次、收藏增长
              </div>
            </div>

            {filteredWeekly.length === 0 ? (
              <div style={{ color: 'var(--candao-text-muted)', fontSize: 13 }}>无匹配搜索条件的作品</div>
            ) : (
              <div className="ranking-card-grid">
                {filteredWeekly.map((item) => {
                  const displayTitle = item.work.titleZh || item.work.title
                  return (
                    <div
                      key={item.work.id}
                      className={`ranking-card ${item.weekRank <= 3 ? `top-${item.weekRank}` : ''}`}
                    >
                      <RankingCover
                        work={item.work}
                        badgeText={`TOP ${item.weekRank}`}
                        badgeRank={item.weekRank}
                        saleName={item.saleName}
                        onOpenExternal={handleOpenExternal}
                        onOpenVideo={onOpenVideo}
                      />

                      <div className="ranking-card-body">
                        <div className="ranking-week-stats">
                          <div>
                            <div className="ranking-week-stat-val accent">{item.score.toLocaleString()}</div>
                            <div className="ranking-week-stat-lbl">总积分</div>
                          </div>
                          <div>
                            <div className="ranking-week-stat-val">#{item.bestRank}</div>
                            <div className="ranking-week-stat-lbl">最高名次</div>
                          </div>
                          <div>
                            <div className="ranking-week-stat-val">{item.top10Count}</div>
                            <div className="ranking-week-stat-lbl">前10期数</div>
                          </div>
                          <div>
                            <div className="ranking-week-stat-val">{item.top40Count}</div>
                            <div className="ranking-week-stat-lbl">在榜期数</div>
                          </div>
                        </div>

                        <div
                          className="ranking-title"
                          title={displayTitle}
                          onClick={() => handleOpenExternal(item.work.url)}
                        >
                          {displayTitle}
                        </div>

                        {item.work.actressesZh.length > 0 && (
                          <div className="ranking-actresses">
                            {item.work.actressesZh.slice(0, 4).map((name, i) => (
                              <span key={`${name}-${i}`} className="ranking-actress-tag">
                                {name}
                              </span>
                            ))}
                          </div>
                        )}

                        <div className="ranking-stats-footer">
                          <div className="ranking-metrics">
                            {renderWishlist(item.wishlistLatest, item.wishlistDelta)}
                            {renderPrice(item.priceEffective, item.priceRegular)}
                          </div>
                          {renderLibraryAction(item.work)}
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </section>
        )}
      </div>
    </div>
  )
}
