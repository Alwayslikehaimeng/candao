import { useEffect, useRef, useState } from 'react'
import { message, Input } from 'antd'
import { SearchOutlined, LinkOutlined, SyncOutlined, FolderOpenOutlined, ThunderboltOutlined } from '@ant-design/icons'
import { useAddQueueStore, type AddQueueTask } from '../stores/addQueueStore'

function hasChineseSubtitleOrAudioMarker(fileName: string): boolean {
  const stem = fileName.replace(/\.[^.]+$/, '')
  return /(?:[-_.\s\[]c(?=[-_.\s\]]|$)|中字|中文字幕|国语|國語|中文配音)/i.test(stem)
}

interface Props {
  open: boolean
  onClose: () => void
  onRefresh: () => void
  initialCode?: string
  initialUrl?: string
  initialDraft?: AddQueueTask | null
}

export default function AddVideoModal({ open, onClose, initialCode, initialUrl, initialDraft }: Props) {
  const [category, setCategory] = useState<'av' | 'fc2' | 'other'>('av')
  const [code, setCode] = useState('')
  const [filePath, setFilePath] = useState('')

  // 手动编辑字段
  const [title, setTitle] = useState('')
  const [actors, setActors] = useState('')
  const [tags, setTags] = useState('')

  // 是否跳过自动抓取
  const [skipFetch, setSkipFetch] = useState(false)
  // 备选方案
  const [showFallback, setShowFallback] = useState(false)
  const [customUrl, setCustomUrl] = useState('')
  const [fetchingFallback, setFetchingFallback] = useState(false)
  // 用户自定义抓取网址
  const [sourceUrl, setSourceUrl] = useState('')
  // 入库后自动生成中文字幕选项
  const [defaultAutoSubtitle, setDefaultAutoSubtitle] = useState(true)
  const [autoSubtitle, setAutoSubtitle] = useState(true)
  const [autoSkipReason, setAutoSkipReason] = useState<string | null>(null)
  const enqueueAddTask = useAddQueueStore((s) => s.enqueue)
  const mouseDownOnOverlay = useRef(false)

  useEffect(() => {
    if (open) {
      if (initialDraft) {
        setCategory(initialDraft.category)
        setCode(initialDraft.code)
        setFilePath(initialDraft.filePath)
        setSourceUrl(initialDraft.sourceUrl || '')
        setTitle(initialDraft.title || '')
        setActors(initialDraft.actors.join(', '))
        setTags(initialDraft.tags.join(', '))
        setAutoSubtitle(initialDraft.autoSubtitle)
        setAutoSkipReason(null)
        setShowFallback(Boolean(initialDraft.needsFallback))
        setSkipFetch(Boolean(initialDraft.needsFallback || initialDraft.skipFetch))
        setCustomUrl(initialDraft.sourceUrl || '')
        return
      }

      const nextCat = initialCode ? 'av' : category
      if (initialCode) {
        setCategory('av')
        setCode(initialCode)
        setSkipFetch(false)
      }
      if (initialUrl) {
        setSourceUrl(initialUrl)
      }
      window.api
        .getWorkflowGeneralConfig()
        .then((cfg) => {
          setDefaultAutoSubtitle(cfg.default_check_subtitle)
          if (nextCat === 'other') {
            setAutoSubtitle(false)
            setAutoSkipReason('「其他」分类默认关闭，如需日语转译可手动勾选')
          } else {
            setAutoSubtitle(cfg.default_check_subtitle)
            setAutoSkipReason(null)
          }
        })
        .catch(() => {})
    }
  }, [open, initialCode, initialUrl, initialDraft])

  if (!open) return null

  const handleSelectCategory = (nextCat: 'av' | 'fc2' | 'other') => {
    setCategory(nextCat)
    setSkipFetch(false)
    if (nextCat === 'other') {
      setAutoSubtitle(false)
      setAutoSkipReason('「其他」分类默认关闭，如需日语转译可手动勾选')
      return
    }
    const fileName = filePath.split(/[/\\]/).pop() || ''
    if (fileName && hasChineseSubtitleOrAudioMarker(fileName)) {
      setAutoSubtitle(false)
      setAutoSkipReason('检测到文件名含中字/国语标识，已自动取消勾选')
    } else {
      setAutoSubtitle(defaultAutoSubtitle)
      setAutoSkipReason(null)
    }
  }

  const handleSelectFile = async () => {
    const path = await window.api.openFileDialog()
    if (path) {
      setFilePath(path)
      const fileName = path.split(/[/\\]/).pop() || ''
      if (category !== 'other' && hasChineseSubtitleOrAudioMarker(fileName)) {
        setAutoSubtitle(false)
        setAutoSkipReason('检测到文件名含中字/国语标识，已自动取消勾选')
      }
      const parsed = await window.api.parseCode(fileName)
      if (parsed && !code) {
        setCode(parsed)
      }
    }
  }

  const handleFetchJavbus = async () => {
    if (!code.trim()) return
    setFetchingFallback(true)
    try {
      message.loading({ content: '正在用 JavBus 抓取...', key: 'crawl' })
      const result = await window.api.fetchJavbus(code.trim())
      if (result.success && result.data) {
        const d = result.data
        setTitle(d.title || '')
        setActors(d.actors?.join(', ') || '')
        setTags(d.tags?.join(', ') || '')
        setSkipFetch(true)
        setShowFallback(false)
        message.success({ content: 'JavBus 抓取成功，请继续填写文件并添加', key: 'crawl' })
      } else {
        message.error({ content: result.error || 'JavBus 抓取失败', key: 'crawl' })
      }
    } catch (e: any) {
      message.error({ content: 'JavBus 抓取失败: ' + e.message, key: 'crawl' })
    } finally {
      setFetchingFallback(false)
    }
  }

  const handleFetchFromUrl = async () => {
    if (!customUrl.trim() || fetchingFallback) return
    setFetchingFallback(true)
    try {
      message.loading({ content: '正在从 URL 抓取...', key: 'crawl' })
      const result = await window.api.fetchFromUrl(customUrl.trim())
      if (result.success && result.data) {
        const d = result.data
        setTitle(d.title || '')
        setActors(d.actors?.join(', ') || '')
        setTags(d.tags?.join(', ') || '')
        setSkipFetch(true)
        setShowFallback(false)
        message.success({ content: 'URL 抓取成功，请继续填写文件并添加', key: 'crawl' })
      } else {
        message.error({ content: result.error || 'URL 抓取失败', key: 'crawl' })
      }
    } catch (e: any) {
      message.error({ content: 'URL 抓取失败: ' + e.message, key: 'crawl' })
    } finally {
      setFetchingFallback(false)
    }
  }

  const splitStr = (s: string) => s ? s.split(',').map(i => i.trim()).filter(Boolean) : []

  const resetForm = () => {
    setCode(''); setFilePath(''); setTitle(''); setActors(''); setTags(''); setSourceUrl('')
    setSkipFetch(false); setShowFallback(false); setCustomUrl('')
  }

  const submitToQueue = (keepOpen: boolean) => {
    if (!code.trim()) {
      message.warning('请输入番号')
      return
    }
    if (!filePath.trim()) {
      message.warning('请选择视频文件')
      return
    }

    const added = enqueueAddTask({
      category,
      code: code.trim(),
      filePath: filePath.trim(),
      sourceUrl: sourceUrl.trim(),
      skipFetch,
      title: title.trim(),
      actors: splitStr(actors),
      tags: splitStr(tags),
      autoSubtitle
    })

    if (!added) return

    message.info(`${code.trim()} 已加入后台入库队列`)
    resetForm()
    if (!keepOpen) {
      onClose()
    }
  }

  const handleClose = () => {
    resetForm()
    onClose()
  }

  return (
    <div
      className="modal-overlay"
      onMouseDown={(e) => {
        mouseDownOnOverlay.current = e.target === e.currentTarget
      }}
      onClick={(e) => {
        if (mouseDownOnOverlay.current && e.target === e.currentTarget) handleClose()
        mouseDownOnOverlay.current = false
      }}
    >
      <div className="modal-content" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="modal-title">添加视频</div>
          <button className="modal-close" onClick={handleClose}>✕</button>
        </div>
        <div className="modal-body">
          {/* 分类选择 */}
          <div className="form-group">
            <label className="form-label">分类</label>
            <div className="filter-chips" style={{ padding: 0 }}>
              <span className={`filter-chip ${category === 'av' ? 'active' : ''}`} onClick={() => handleSelectCategory('av')}>AV</span>
              <span className={`filter-chip ${category === 'fc2' ? 'active' : ''}`} onClick={() => handleSelectCategory('fc2')}>FC2</span>
              <span className={`filter-chip ${category === 'other' ? 'active' : ''}`} onClick={() => handleSelectCategory('other')}>其他</span>
            </div>
          </div>

          {/* 番号 */}
          <div className="form-group">
            <label className="form-label">番号</label>
            <input
              className="form-input"
              placeholder={category === 'fc2' ? '如 FC2-PPV-1234567' : '如 JUR-258'}
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
          </div>

          {/* 抓取网址（可选） */}
          <div className="form-group">
            <label className="form-label">抓取网址 <span style={{ color: '#888', fontWeight: 400 }}>(可选)</span></label>
            <input
              className="form-input"
              placeholder="粘贴 FANZA / JavBus / DMM 网址，留空则自动抓取"
              value={sourceUrl}
              onChange={(e) => setSourceUrl(e.target.value)}
            />
          </div>

          {/* 视频文件 */}
          <div className="form-group">
            <label className="form-label">视频文件</label>
            <div style={{ display: 'flex', gap: 8 }}>
              <input className="form-input" placeholder="点击右侧按钮选择文件" value={filePath} readOnly style={{ flex: 1 }} />
              <button className="btn-succubus btn-succubus-secondary" onClick={handleSelectFile}><FolderOpenOutlined /> 选择</button>
            </div>
          </div>

          {/* 抓取失败备选方案 */}
          {showFallback && (
            <div style={{
              display: 'flex', gap: 8, alignItems: 'center', padding: '10px 12px',
              background: 'rgba(255,150,50,0.08)', borderRadius: 8, marginTop: 8,
              border: '1px solid rgba(255,150,50,0.2)', flexWrap: 'wrap'
            }}>
              <span style={{ color: '#ff9800', fontSize: 12 }}>试试：</span>
              <button
                className="btn-succubus btn-succubus-secondary"
                onClick={handleFetchJavbus}
                disabled={fetchingFallback}
                style={{ fontSize: 12, padding: '4px 12px' }}
              >
                <SearchOutlined /> JavBus 抓取
              </button>
              <span style={{ color: '#888', fontSize: 11 }}>或</span>
              <Input
                size="small"
                placeholder="粘贴 FANZA / JavBus / DMM 网址"
                value={customUrl}
                onChange={e => setCustomUrl(e.target.value)}
                onPressEnter={handleFetchFromUrl}
                style={{ flex: 1, minWidth: 200, fontSize: 12 }}
                prefix={<LinkOutlined style={{ color: '#888' }} />}
                suffix={
                  <SyncOutlined
                    onClick={handleFetchFromUrl}
                    spin={fetchingFallback}
                    style={{ cursor: 'pointer', color: fetchingFallback ? '#ccc' : '#1890ff' }}
                  />
                }
              />
            </div>
          )}

          {/* 手动填写区域（抓取失败后显示，或其他分类） */}
          {(skipFetch || category === 'other') && (
            <>
              <div className="succubus-divider" style={{ margin: '16px 0' }}></div>
              <div className="form-group">
                <label className="form-label">标题</label>
                <input className="form-input" value={title} onChange={(e) => setTitle(e.target.value)} />
              </div>
              <div className="form-group">
                <label className="form-label">演员（逗号分隔）</label>
                <input className="form-input" placeholder="演员A, 演员B" value={actors} onChange={(e) => setActors(e.target.value)} />
              </div>
              <div className="form-group">
                <label className="form-label">标签（逗号分隔）</label>
                <input className="form-input" placeholder="标签1, 标签2" value={tags} onChange={(e) => setTags(e.target.value)} />
              </div>
            </>
          )}
          {/* 入库后自动字幕队列选项 */}
          <div
            style={{
              marginTop: 14,
              padding: '10px 12px',
              borderRadius: 10,
              background: 'rgba(255,143,177,0.06)',
              border: '1px solid rgba(255,143,177,0.18)'
            }}
          >
            <div style={{ fontSize: 12, fontWeight: 600, color: '#f3f4f6', marginBottom: 8 }}>
              <ThunderboltOutlined /> 入库后自动后台字幕（单通道 GPU 串行）
            </div>
            <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap', color: '#e5e7eb' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontSize: 13 }}>
                <input
                  type="checkbox"
                  checked={autoSubtitle}
                  onChange={(e) => {
                    const checked = e.target.checked
                    setAutoSubtitle(checked)
                    if (checked) setAutoSkipReason(null)
                  }}
                  style={{ accentColor: 'var(--candao-pink)', width: 15, height: 15 }}
                />
                <span>自动生成中文字幕（喰译）</span>
              </label>
            </div>
            {!autoSubtitle && autoSkipReason && (
              <div style={{ fontSize: 11, color: '#9ca3af', marginTop: 6 }}>
                {autoSkipReason}
              </div>
            )}
          </div>
        </div>
        <div className="modal-footer">
          <button className="btn-succubus btn-succubus-ghost" onClick={handleClose}>取消</button>
          <button
            className="btn-succubus btn-succubus-secondary"
            onClick={() => submitToQueue(true)}
            title="加入后台队列后清空表单，方便继续添加下一部"
          >
            添加并继续
          </button>
          <button className="btn-succubus btn-succubus-primary" onClick={() => submitToQueue(false)}>
            {skipFetch ? '跳过抓取，后台添加' : '后台添加'}
          </button>
        </div>
      </div>
    </div>
  )
}
