import { useEffect, useState, useRef } from 'react'
import { message, Rate, Input, Modal } from 'antd'
import {
  ArrowLeftOutlined,
  PlayCircleOutlined,
  SyncOutlined,
  DeleteOutlined,
  GlobalOutlined,
  LinkOutlined,
  SearchOutlined,
  ThunderboltOutlined,
  VideoCameraOutlined,
  EditOutlined,
  WarningOutlined,
  PauseCircleOutlined,
  ClockCircleOutlined,
  LoadingOutlined,
  SaveOutlined,
  LockOutlined
} from '@ant-design/icons'
import StarRating from '../components/StarRating'
import DeleteVideoModal from '../components/DeleteVideoModal'
import { useWorkflowStore, selectActiveTaskForVideo } from '../stores/workflowStore'
import { toFileUrl } from '../utils/format'
import type { Video } from '../../shared/types'

interface Props {
  videoId: number
  onBack: () => void
}

export default function DetailPage({ videoId, onBack }: Props) {
  const [video, setVideo] = useState<Video | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [fetching, setFetching] = useState(false)
  const [editing, setEditing] = useState(false)
  const [previewImg, setPreviewImg] = useState<string | null>(null)

  const [code, setCode] = useState('')
  const [category, setCategory] = useState('')
  const [title, setTitle] = useState('')
  const [rating, setRating] = useState<number>(0)
  const [releaseDate, setReleaseDate] = useState('')
  const [durationHours, setDurationHours] = useState('')
  const [durationMins, setDurationMins] = useState('')
  const [maker, setMaker] = useState('')
  const [director, setDirector] = useState('')
  const [actors, setActors] = useState('')
  const [tags, setTags] = useState('')
  const [description, setDescription] = useState('')
  const [fanzaUrl, setFanzaUrl] = useState('')
  const [duration, setDuration] = useState('')
  const [series, setSeries] = useState('')
  const [label, setLabel] = useState('')
  const [videoType, setVideoType] = useState('')
  const [productCode, setProductCode] = useState('')
  const [showFallback, setShowFallback] = useState(false)
  const [customUrl, setCustomUrl] = useState('')
  const thumbBarRef = useRef<HTMLDivElement>(null)
  const [uploading, setUploading] = useState(false)
  const [deleteModalOpen, setDeleteModalOpen] = useState(false)
  const [hasLocalSubtitle, setHasLocalSubtitle] = useState(false)
  const activeTask = useWorkflowStore((s) => selectActiveTaskForVideo(s.tasks, videoId))
  const enqueueWorkflow = useWorkflowStore((s) => s.enqueue)

  const loadSeqRef = useRef(0)

  const refreshLocalSubtitle = async (fp?: string, seq?: number) => {
    const target = fp || video?.file_path
    if (!target) {
      if (seq === undefined || seq === loadSeqRef.current) setHasLocalSubtitle(false)
      return
    }
    try {
      const st = await window.api.checkSubtitle(target)
      if (seq === undefined || seq === loadSeqRef.current) {
        setHasLocalSubtitle(st.exists)
      }
    } catch {
      if (seq === undefined || seq === loadSeqRef.current) {
        setHasLocalSubtitle(false)
      }
    }
  }

  const handleEnqueue = async (forceYiMu = false) => {
    try {
      const res = await enqueueWorkflow([videoId], forceYiMu ? { forceYiMu: true } : undefined)
      if (forceYiMu) {
        message.success('已跳过迅雷预检，加入喰译强制重制队列')
      } else if (res.skippedExistingCount > 0 && res.enqueuedCount === 0) {
        message.info('当前视频已存在本地字幕，如需重制请点击「强制喰译重制」')
        await refreshLocalSubtitle()
      } else {
        message.success('已加入后台字幕队列（优先迅雷严苛预检）')
      }
    } catch (e: any) {
      message.error('入队失败: ' + (e?.message || e))
    }
  }

  useEffect(() => { loadVideo() }, [videoId])

  useEffect(() => {
    const unsub = window.api.onWorkflowVideoUpdated((updatedId) => {
      if (updatedId === videoId) {
        refreshLocalSubtitle()
      }
    })
    return () => unsub()
  }, [videoId, video?.file_path])

  const loadVideo = async () => {
    const seq = ++loadSeqRef.current
    setLoading(true)
    setHasLocalSubtitle(false)
    try {
      const v = await window.api.getVideo(videoId)
      if (seq !== loadSeqRef.current) return
      if (!v) {
        setVideo(null)
        return
      }
      setVideo(v)
      refreshLocalSubtitle(v.file_path, seq)
      setCode(v.code || '')
      setCategory(v.category || '')
      setTitle(v.title || '')
      setRating(v.rating || 0)
      setReleaseDate(v.release_date || '')
      if (v.duration) {
        setDuration(String(v.duration))
        setDurationHours(String(Math.floor(v.duration / 3600)))
        setDurationMins(String(Math.floor((v.duration % 3600) / 60)))
      } else {
        setDuration(''); setDurationHours(''); setDurationMins('')
      }
      setMaker(v.maker || '')
      setDirector(v.director || '')
      setActors(v.actors?.map((a) => a.name).join(', ') || '')
      setTags(v.tags?.map((t) => t.name).join(', ') || '')
      setDescription(v.description || '')
      setFanzaUrl(v.fanza_url || '')
      setSeries(v.series || '')
      setLabel(v.label || '')
      setVideoType(v.video_type || '')
      setProductCode(v.product_code || '')
      const firstImg = toFileUrl(v.cover_path) || toFileUrl(v.sample_images?.[0]?.local_path)
      setPreviewImg(firstImg || null)
    } catch (e: any) {
      if (seq === loadSeqRef.current) {
        message.error('加载视频详情失败: ' + (e?.message || e))
      }
    } finally {
      if (seq === loadSeqRef.current) {
        setLoading(false)
      }
    }
  }

  const updateDurationFromHM = (h: string, m: string) => {
    setDuration(String((parseInt(h) || 0) * 3600 + (parseInt(m) || 0) * 60))
  }

  const handleSave = async () => {
    setSaving(true)
    try {
      await window.api.updateVideo(videoId, {
        code, category, title, rating,
        release_date: releaseDate,
        duration: duration ? parseInt(duration) : undefined,
        maker, director, description, fanza_url: fanzaUrl,
        series, label, video_type: videoType, product_code: productCode,
        actors: actors.split(',').map((s) => s.trim()).filter(Boolean),
        tags: tags.split(',').map((s) => s.trim()).filter(Boolean)
      })
      message.success('保存成功')
      setEditing(false)
      await loadVideo()
    } catch { message.error('保存失败') }
    finally { setSaving(false) }
  }

  const applyResult = async (result: { success: boolean; data?: any; error?: string }) => {
    if (result.success && result.data) {
      const d = result.data
      await window.api.updateVideo(videoId, {
        title: d.title || video?.code, rating: d.rating || undefined,
        release_date: d.release_date || undefined, duration: d.duration || undefined,
        maker: d.maker || undefined, director: d.director || undefined,
        description: d.description || undefined, fanza_url: d.fanza_url || undefined,
        series: d.series || undefined, label: d.label || undefined,
        video_type: d.video_type || undefined, product_code: d.product_code || undefined,
        actors: d.actors, tags: d.tags, source: d.source || undefined
      })
      if (d.javbus_url) {
        await window.api.updateVideo(videoId, { fanza_url: d.javbus_url })
      }
      if (d.cover_url) await window.api.downloadImages(videoId, d.cover_url, d.sample_image_urls)
      await loadVideo()
      setShowFallback(false)
      message.success(`抓取成功（${d.source || '未知'}）`)
      return true
    } else {
      message.error(result.error || '抓取失败')
      return false
    }
  }

  const handleFetch = async () => {
    if (!video) return
    setFetching(true)
    setShowFallback(false)
    try {
      const result = video.category === 'fc2'
        ? await window.api.fetchFc2(video.code)
        : await window.api.fetchAv(video.code)
      if (!await applyResult(result)) {
        setShowFallback(true)
      }
    } catch (e: any) { message.error('抓取失败: ' + e.message); setShowFallback(true) }
    finally { setFetching(false) }
  }

  const handleFetchJavbus = async () => {
    if (!video) return
    setFetching(true)
    try {
      const result = await window.api.fetchJavbus(video.code)
      await applyResult(result)
    } catch (e: any) { message.error('JavBus 抓取失败: ' + e.message) }
    finally { setFetching(false) }
  }

  const handleFetchFromUrl = async () => {
    if (!video || !customUrl.trim() || fetching) return
    setFetching(true)
    try {
      const result = await window.api.fetchFromUrl(customUrl.trim())
      await applyResult(result)
    } catch (e: any) { message.error('URL 抓取失败: ' + e.message) }
    finally { setFetching(false) }
  }

  // 封面滚轮翻页
  const handleCoverWheel = (e: React.WheelEvent) => {
    if (allImages.length <= 1) return
    e.preventDefault()
    const currentIndex = allImages.findIndex(i => i.src === previewImg)
    const next = e.deltaY > 0
      ? Math.min(currentIndex + 1, allImages.length - 1)
      : Math.max(currentIndex - 1, 0)
    if (next !== currentIndex) {
      setPreviewImg(allImages[next].src)
      const thumbEl = thumbBarRef.current?.children[next] as HTMLElement
      thumbEl?.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' })
    }
  }

  // 删除示例图（直接传原始 localPath，规避 URL 编码反解错位，并用非阻塞 confirmModal 替代原生 confirm）
  const handleDeleteSampleImage = (src: string, localPath: string) => {
    if (!video || !localPath) return
    Modal.confirm({
      title: '删除预览图',
      content: '确定删除这张预览图吗？',
      okText: '删除',
      cancelText: '取消',
      okButtonProps: { danger: true },
      onOk: async () => {
        try {
          await window.api.deleteSampleImage(videoId, localPath)
          if (previewImg === src) setPreviewImg(null)
          await loadVideo()
          message.success('已删除')
        } catch (e: any) {
          message.error('删除失败: ' + e.message)
        }
      }
    })
  }

  // 上传预览图
  const handleUploadImage = async () => {
    const filePath = await window.api.openFileDialog(true)
    if (!filePath || !video) return
    setUploading(true)
    try {
      const result = await window.api.uploadImage(videoId, filePath)
      if (result.success) {
        await loadVideo()
        message.success('上传成功')
      } else {
        message.error(result.error || '上传失败')
      }
    } catch (e: any) {
      message.error('上传失败: ' + e.message)
    } finally {
      setUploading(false)
    }
  }

  const handleDelete = () => {
    setDeleteModalOpen(true)
  }

  if (loading) {
    return (
      <div style={{ padding: 24 }}>
        <div className="skeleton" style={{ height: 36, width: 120, marginBottom: 24 }} />
        <div style={{ display: 'flex', gap: 32 }}>
          <div className="skeleton" style={{ width: 480, height: 270, borderRadius: 16 }} />
          <div style={{ flex: 1 }}>
            <div className="skeleton" style={{ height: 28, width: '60%', marginBottom: 16 }} />
            <div className="skeleton" style={{ height: 36, width: '100%', marginBottom: 12 }} />
            <div className="skeleton" style={{ height: 36, width: '100%', marginBottom: 12 }} />
            <div className="skeleton" style={{ height: 36, width: '100%', marginBottom: 12 }} />
          </div>
        </div>
      </div>
    )
  }

  if (!video) return <div className="empty-state">视频不存在</div>

  const categoryColors: Record<string, string> = { av: '#FF8FB1', fc2: '#9B59B6', other: '#4ECDC4' }

  const allImages = [
    ...(video.cover_path ? [{ src: toFileUrl(video.cover_path), localPath: video.cover_path, type: 'cover' as const }] : []),
    ...(video.sample_images
      ?.filter((img) => Boolean(img.local_path))
      .map((img) => ({ src: toFileUrl(img.local_path), localPath: img.local_path as string, type: 'sample' as const })) || [])
  ]

  return (
    <div className="detail-page animate-fade-in">
      {/* 顶部栏 */}
      <div className="detail-topbar">
        <button className="detail-back-btn" onClick={onBack}>
          <ArrowLeftOutlined /> 返回
        </button>
        <span className="detail-topbar-badge" style={{
          background: categoryColors[video.category] + '20', color: categoryColors[video.category]
        }}>
          {video.category.toUpperCase()}
        </span>
        <span className="detail-topbar-code">{video.code}</span>
        {video.is_encrypted && (
          <span
            title={`已加密伪装保护\n原始文件：${video.original_filename || video.code}\n伪装路径：${video.file_path}\n加密字幕：${video.vault_subtitle_count || 0} 个`}
            className="detail-topbar-badge"
            style={{
              background: 'rgba(22,163,74,0.14)',
              color: '#16a34a',
              border: '1px solid rgba(22,163,74,0.28)'
            }}
          >
            <LockOutlined /> 已加密保护
          </span>
        )}
        <div className="detail-topbar-spacer" />
        <button
          className="detail-action-btn primary"
          onClick={async () => {
            try {
              await window.api.play(video.file_path)
              const now = new Date()
              const pad = (n: number) => String(n).padStart(2, '0')
              const localNow = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`
              setVideo((prev) => prev ? { ...prev, play_count: (prev.play_count || 0) + 1, last_played_at: localNow } : prev)
            } catch (err: any) {
              message.error(err?.message || '播放失败')
            }
          }}
        >
          <PlayCircleOutlined /> <span className="detail-action-btn-label">播放</span>
        </button>
        <button
          className="detail-action-btn"
          onClick={() => handleEnqueue(hasLocalSubtitle)}
          title={hasLocalSubtitle ? '跳过迅雷现成字幕，强制用本地喰译重新生成并覆盖' : '优先迅雷严苛预检，未达标自动转入喰译生成'}
        >
          <ThunderboltOutlined /> <span className="detail-action-btn-label">重译</span>
        </button>
        <button className="detail-action-btn" onClick={handleFetch} disabled={fetching}>
          <SyncOutlined spin={fetching} /> <span className="detail-action-btn-label">{fetching ? '抓取中' : '抓取'}</span>
        </button>
        {fanzaUrl && (
          <button className="detail-action-btn" onClick={() => window.api.openExternal(fanzaUrl!)}>
            <GlobalOutlined /> <span className="detail-action-btn-label">{video.source === 'JavBus' ? 'JavBus' : video.source === 'Caribbeancom' ? 'Caribbean' : 'FANZA'}</span>
          </button>
        )}
        <button className="detail-action-btn" onClick={() => setEditing(!editing)}>
          {editing
            ? <span className="detail-action-btn-label">取消</span>
            : <><EditOutlined /> <span className="detail-action-btn-label">编辑</span></>}
        </button>
        <button className="detail-action-btn detail-action-btn-icon danger" onClick={handleDelete}>
          <DeleteOutlined />
        </button>
      </div>

      {/* 抓取失败时的备选方案 */}
      {activeTask && (
        <div
          style={{
            margin: '0 24px 12px',
            padding: '10px 16px',
            borderRadius: 10,
            background: activeTask.overall_status === 'failed' ? 'rgba(255,77,79,0.1)' : 'rgba(255,143,177,0.1)',
            border: `1px solid ${activeTask.overall_status === 'failed' ? 'rgba(255,77,79,0.3)' : 'rgba(255,143,177,0.3)'}`,
            fontSize: 13
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: activeTask.overall_status === 'running' ? 6 : 0 }}>
            <span>
              {activeTask.overall_status === 'running'
                ? <><ThunderboltOutlined /> 正在生成字幕：{activeTask.status_message || '处理中...'}</>
                : activeTask.online_status === 'running'
                  ? <><ThunderboltOutlined /> 正在迅雷字幕库严苛检索与 5 层质检...</>
                  : activeTask.overall_status === 'failed'
                    ? <><WarningOutlined /> 字幕生成失败：{activeTask.error_message || activeTask.status_message}</>
                    : activeTask.overall_status === 'paused'
                      ? <><PauseCircleOutlined /> 字幕队列已暂停（等待恢复）</>
                      : <><ClockCircleOutlined /> 已在后台字幕队列中等待执行</>}
            </span>
            {activeTask.overall_status === 'running' && (
              <strong style={{ color: 'var(--candao-pink)' }}>
                {activeTask.progress}%
              </strong>
            )}
          </div>
          {activeTask.overall_status === 'running' && (
            <div style={{ height: 6, borderRadius: 4, background: 'rgba(255,255,255,0.1)', overflow: 'hidden' }}>
              <div style={{ width: `${activeTask.progress}%`, height: '100%', background: 'var(--candao-pink)', transition: 'width 0.3s' }} />
            </div>
          )}
        </div>
      )}
      {showFallback && (
        <div style={{
          display: 'flex', gap: 12, alignItems: 'center', padding: '12px 24px',
          background: 'rgba(255,150,50,0.08)', borderRadius: 12, margin: '0 24px 12px',
          border: '1px solid rgba(255,150,50,0.2)', flexWrap: 'wrap'
        }}>
          <span style={{ color: '#ff9800', fontSize: 13 }}>自动抓取失败，试试：</span>
          <button className="detail-action-btn" onClick={handleFetchJavbus} disabled={fetching} style={{ fontSize: 13 }}>
            <SearchOutlined /> JavBus 抓取
          </button>
          <span style={{ color: '#888', fontSize: 12 }}>或</span>
          <Input
            size="small"
            placeholder="粘贴 FANZA / JavBus / DMM 网址"
            value={customUrl}
            onChange={e => setCustomUrl(e.target.value)}
            onPressEnter={handleFetchFromUrl}
            style={{ width: 320, fontSize: 13 }}
            prefix={<LinkOutlined style={{ color: '#888' }} />}
            suffix={
              <SyncOutlined
                onClick={handleFetchFromUrl}
                spin={fetching}
                style={{ cursor: 'pointer', color: fetching ? '#ccc' : '#1890ff' }}
              />
            }
          />
        </div>
      )}

      {/* 主体 */}
      <div className="detail-body">
        {/* 左侧图片 */}
        <div className="detail-left">
          <div className="detail-cover" onWheel={handleCoverWheel}>
            {previewImg ? (
              <img src={previewImg} alt={video.title || video.code} />
            ) : (
              <div className="detail-cover-empty"><VideoCameraOutlined style={{ fontSize: 48, opacity: 0.25 }} /></div>
            )}
          </div>
          <div
            className="detail-thumbs"
            ref={thumbBarRef}
            onWheel={(e) => {
              const el = e.currentTarget
              el.scrollLeft += e.deltaY > 0 ? 100 : -100
            }}
          >
            {allImages.map((img, i) => (
              <div
                key={i}
                className={`detail-thumb ${previewImg === img.src ? 'active' : ''}`}
                onClick={() => setPreviewImg(img.src)}
              >
                <img src={img.src} alt="" />
                {editing && img.type === 'sample' && (
                  <div className="detail-thumb-delete" onClick={(e) => { e.stopPropagation(); handleDeleteSampleImage(img.src, img.localPath) }}>✕</div>
                )}
              </div>
            ))}
            {editing && (
              <div
                className="detail-thumb detail-thumb-upload"
                onClick={handleUploadImage}
                title="上传预览图"
              >
                {uploading ? <LoadingOutlined /> : '＋'}
              </div>
            )}
          </div>
          {/* 完整标题在预览图下方 */}
          <div className="detail-title-below">
            {title || video.code}
          </div>

          {/* 文件信息 */}
          {!editing && (
            <div className="detail-file-info">
              {[
                { label: '大小', value: video.file_size ? (video.file_size > 1073741824 ? `${(video.file_size / 1073741824).toFixed(2)} GB` : `${(video.file_size / 1048576).toFixed(1)} MB`) : '—' },
                { label: '时长', value: duration ? `${Math.floor(parseInt(duration) / 3600).toString().padStart(2, '0')}:${Math.floor((parseInt(duration) % 3600) / 60).toString().padStart(2, '0')}:${(parseInt(duration) % 60).toString().padStart(2, '0')}` : '—' },
                { label: '分辨率', value: video.resolution || '—' },
                { label: '帧率', value: video.frame_rate ? `${video.frame_rate} fps` : '—' },
                { label: '播放次数', value: video.play_count ? `${video.play_count} 次` : '未看过' },
                { label: '上次观看', value: video.last_played_at ? video.last_played_at.slice(0, 16) : '—' },
                { label: '修改日期', value: video.updated_at?.split('T')[0] || video.updated_at?.split(' ')[0] || '—' },
              ].map((item, i) => (
                <div key={i} className="detail-file-info-row">
                  <span className="detail-file-info-label">{item.label}</span>
                  <span className="detail-file-info-value">{item.value}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* 右侧信息 */}
        <div className="detail-right">
          {/* 标题只读显示 */}
          <div style={{
            fontSize: 18, fontWeight: 600, color: 'var(--candao-text)',
            marginBottom: 16, lineHeight: 1.5
          }}>
            {editing ? (
              <input
                className="detail-title-input"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="输入标题..."
              />
            ) : (
              title || video.code
            )}
          </div>

          <div className="detail-meta-grid">
            <div className="detail-meta-item">
              <span className="detail-meta-label">评分</span>
              {editing ? (
                <Rate allowHalf allowClear value={rating} onChange={setRating} />
              ) : (
                <StarRating score={rating} size="md" />
              )}
            </div>

            {!editing && (
              <div className="detail-meta-item">
                <span className="detail-meta-label">观看记录</span>
                <span style={{ fontSize: 13 }}>
                  {video.play_count
                    ? `已看 ${video.play_count} 次${video.last_played_at ? ` · ${video.last_played_at.slice(0, 16)}` : ''}`
                    : '未看过'}
                </span>
              </div>
            )}

            <div className="detail-meta-item">
              <span className="detail-meta-label">演员</span>
              {editing ? (
                <input className="detail-meta-input" value={actors} onChange={(e) => setActors(e.target.value)} placeholder="逗号分隔" />
              ) : (
                <span style={{ fontSize: 14 }}>{actors || '-'}</span>
              )}
            </div>
            <div className="detail-meta-item">
              <span className="detail-meta-label">产品编号</span>
              {editing ? (
                <input className="detail-meta-input" value={productCode} onChange={(e) => setProductCode(e.target.value)} />
              ) : (
                <span style={{ fontSize: 14 }}>{productCode || '-'}</span>
              )}
            </div>

            <div className="detail-meta-item">
              <span className="detail-meta-label">发行日期</span>
              {editing ? (
                <input className="detail-meta-input" value={releaseDate} onChange={(e) => setReleaseDate(e.target.value)} placeholder="YYYY-MM-DD" />
              ) : (
                <span style={{ fontSize: 14 }}>{releaseDate || '-'}</span>
              )}
            </div>
            <div className="detail-meta-item">
              <span className="detail-meta-label">片长</span>
              {editing ? (
                <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <input className="detail-meta-input" type="number" style={{ width: 70 }} value={durationHours}
                    onChange={(e) => { setDurationHours(e.target.value); updateDurationFromHM(e.target.value, durationMins) }} />
                  <span style={{ color: '#999', fontSize: 12 }}>时</span>
                  <input className="detail-meta-input" type="number" style={{ width: 70 }} value={durationMins}
                    onChange={(e) => { setDurationMins(e.target.value); updateDurationFromHM(durationHours, e.target.value) }} />
                  <span style={{ color: '#999', fontSize: 12 }}>分</span>
                </div>
              ) : (
                <span style={{ fontSize: 14 }}>{duration ? `${Math.floor(parseInt(duration) / 3600)}h${Math.floor((parseInt(duration) % 3600) / 60)}m` : '-'}</span>
              )}
            </div>

            <div className="detail-meta-item">
              <span className="detail-meta-label">系列</span>
              {editing ? (
                <input className="detail-meta-input" value={series} onChange={(e) => setSeries(e.target.value)} />
              ) : (
                <span style={{ fontSize: 14 }}>{series || '-'}</span>
              )}
            </div>
            <div className="detail-meta-item">
              <span className="detail-meta-label">导演</span>
              {editing ? (
                <input className="detail-meta-input" value={director} onChange={(e) => setDirector(e.target.value)} />
              ) : (
                <span style={{ fontSize: 14 }}>{director || '-'}</span>
              )}
            </div>

            <div className="detail-meta-item">
              <span className="detail-meta-label">制造商</span>
              {editing ? (
                <input className="detail-meta-input" value={maker} onChange={(e) => setMaker(e.target.value)} />
              ) : (
                <span style={{ fontSize: 14 }}>{maker || '-'}</span>
              )}
            </div>
            <div className="detail-meta-item">
              <span className="detail-meta-label">唱片公司</span>
              {editing ? (
                <input className="detail-meta-input" value={label} onChange={(e) => setLabel(e.target.value)} />
              ) : (
                <span style={{ fontSize: 14 }}>{label || '-'}</span>
              )}
            </div>
          </div>

          <div className="detail-section">
            <div className="detail-section-label">类型</div>
            {editing ? (
              <input className="detail-section-input" value={videoType} onChange={(e) => setVideoType(e.target.value)} placeholder="逗号分隔" />
            ) : (
              <span style={{ fontSize: 14 }}>{videoType || '-'}</span>
            )}
          </div>

          <div className="detail-section">
            <div className="detail-section-label">标签</div>
            {editing ? (
              <input className="detail-section-input" value={tags} onChange={(e) => setTags(e.target.value)} placeholder="逗号分隔" />
            ) : (
              <span style={{ fontSize: 14 }}>{tags || '-'}</span>
            )}
          </div>

          <div className="detail-section" style={{ flex: 1 }}>
            <div className="detail-section-label">简介</div>
            {editing ? (
              <textarea className="detail-section-textarea" style={{ minHeight: 120 }} value={description} onChange={(e) => setDescription(e.target.value)} />
            ) : (
              <span style={{ fontSize: 14, lineHeight: 1.6 }}>{description || '-'}</span>
            )}
          </div>
        </div>
      </div>

      {/* 底部保存栏 - 仅编辑模式显示 */}
      {editing && (
        <div className="detail-save-bar">
          <button className="detail-save-btn" onClick={handleSave} disabled={saving}>
            {saving ? '保存中...' : <><SaveOutlined /> 保存修改</>}
          </button>
        </div>
      )}
      <DeleteVideoModal
        video={video}
        open={deleteModalOpen}
        onCancel={() => setDeleteModalOpen(false)}
        onDeleted={() => {
          setDeleteModalOpen(false)
          onBack()
        }}
      />
    </div>
  )
}
