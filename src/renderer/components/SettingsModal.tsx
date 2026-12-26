import { useEffect, useRef, useState } from 'react'
import { message } from 'antd'
import { VideoCameraOutlined, EyeOutlined, EyeInvisibleOutlined } from '@ant-design/icons'
import { useThemeStore } from '../stores/themeStore'
import { useBgStore, type WallpaperItem } from '../stores/bgStore'
import { useImmersiveStore } from '../stores/immersiveStore'
import { GRID_COLUMN_OPTIONS, useLayoutStore, type GridColumnOption } from '../stores/layoutStore'
import YiMuSettingsPanel from './settings/YiMuSettingsPanel'
import PaceSettingsPanel from './settings/PaceSettingsPanel'
import RankingSettingsPanel from './settings/RankingSettingsPanel'
import VaultSettingsPanel from './settings/VaultSettingsPanel'
import type {
  ProxyConfig,
  WorkflowGeneralConfig,
  YiMuConfig,
  YiMuCapabilities,
  BossKeyConfig,
  MpvPaceConfig,
  MpvPaceStatus,
  AiPromptMode,
  AiTestResult,
  RankingConfig,
  RankingSyncStatus,
  VaultConfig
} from '../../shared/types'

const BOSS_KEY_PRESETS = ['Alt+Q', 'Alt+W', 'Control+Shift+H', 'F9']

function keyEventToAccelerator(e: KeyboardEvent): string | null {
  const parts: string[] = []
  if (e.ctrlKey) parts.push('Control')
  if (e.altKey) parts.push('Alt')
  if (e.shiftKey) parts.push('Shift')
  if (e.metaKey) parts.push('Super')

  const code = e.code
  if (['ControlLeft', 'ControlRight', 'AltLeft', 'AltRight', 'ShiftLeft', 'ShiftRight', 'MetaLeft', 'MetaRight'].includes(code)) {
    return null
  }

  let mainKey = ''
  if (/^Key[A-Z]$/.test(code)) {
    mainKey = code.slice(3)
  } else if (/^Digit[0-9]$/.test(code)) {
    mainKey = code.slice(5)
  } else if (/^F([1-9]|1[0-2])$/.test(code)) {
    mainKey = code
  } else if (code === 'Space') {
    mainKey = 'Space'
  } else if (code === 'Backquote') {
    mainKey = '`'
  } else if (code === 'Minus') {
    mainKey = '-'
  } else if (code === 'Equal') {
    mainKey = '='
  } else if (['Tab', 'Backspace', 'Delete', 'Insert', 'Home', 'End', 'PageUp', 'PageDown'].includes(code)) {
    mainKey = code
  } else if (code.startsWith('Arrow')) {
    mainKey = code.replace('Arrow', '')
  } else {
    return null
  }

  if (parts.length === 0 && !/^F([1-9]|1[0-2])$/.test(mainKey)) {
    return null
  }
  return [...parts, mainKey].join('+')
}

interface Props {
  open: boolean
  onClose: () => void
}

type SettingsTab = 'basic' | 'vault' | 'ranking' | 'pace' | 'yimu' | 'queue'

interface BasicAiProfile {
  apiBase: string
  modelName: string
  apiKey: string
  promptMode: AiPromptMode
  useProxy: boolean
}

const BASIC_PROVIDER_PRESETS: Record<
  string,
  {
    label: string
    base_url: string
    model: string
    models: string[]
    api_key?: string
    promptMode: AiPromptMode
  }
> = {
  ollama: {
    label: '本地 Ollama',
    base_url: 'http://127.0.0.1:11434/v1',
    api_key: '',
    model: 'qwen3.5-4b:latest',
    models: [],
    promptMode: 'auto'
  },
  deepseek: {
    label: 'DeepSeek',
    base_url: 'https://api.deepseek.com',
    model: 'deepseek-flash',
    models: ['deepseek-flash', 'deepseek-v4-pro'],
    promptMode: 'general'
  },
  glm: {
    label: 'GLM / 智谱',
    base_url: 'https://open.bigmodel.cn/api/paas/v4',
    model: 'glm-5.3-flash',
    models: ['glm-5.4', 'glm-5.3', 'glm-5.3-flash', 'glm-5.3-flashx', 'glm-5-turbo'],
    promptMode: 'general'
  },
  doubao: {
    label: '豆包 / 火山方舟',
    base_url: 'https://ark.cn-beijing.volces.com/api/v3',
    model: 'doubao-seed-2-1-lite-260915',
    models: [
      'doubao-seed-2-1-pro-260915',
      'doubao-seed-2-1-lite-260915',
      'doubao-seed-2-1-turbo-260628',
      'doubao-seed-evolving',
      'doubao-seed-character-251128'
    ],
    promptMode: 'general'
  },
  openai: {
    label: 'OpenAI',
    base_url: 'https://api.openai.com/v1',
    model: 'gpt-5.1',
    models: ['gpt-5.2', 'gpt-5.1', 'gpt-5'],
    promptMode: 'general'
  }
}

function detectBasicAiProvider(url: string): string {
  const u = (url || '').trim().toLowerCase()
  if (u.includes('127.0.0.1:11434') || u.includes('localhost:11434')) return 'ollama'
  if (u.includes('deepseek.com')) return 'deepseek'
  if (u.includes('bigmodel.cn')) return 'glm'
  if (u.includes('volces.com')) return 'doubao'
  if (u.includes('openai.com')) return 'openai'
  return ''
}

export default function SettingsModal({ open, onClose }: Props) {
  const { mode: themeMode, setMode: setThemeMode, darkStart, darkEnd, setDarkTime } = useThemeStore()
  const bg = useBgStore()
  const { windowColumns, fullscreenColumns, setWindowColumns, setFullscreenColumns } = useLayoutStore()
  const { enabled: immersiveEnabled, setEnabled: setImmersiveEnabled } = useImmersiveStore()

  const [activeTab, setActiveTab] = useState<SettingsTab>('basic')
  const [config, setConfig] = useState<ProxyConfig>({ enabled: false, protocol: 'http', host: '', port: 0 })
  const [apiKey, setApiKey] = useState('')
  const [apiBase, setApiBase] = useState('http://127.0.0.1:11434/v1')
  const [modelName, setModelName] = useState('Sakura-14B-Qwen2.5-v1.0-GGUF:Q4_K_M')
  const [aiPromptMode, setAiPromptMode] = useState<AiPromptMode>('auto')
  const [aiUseProxy, setAiUseProxy] = useState(false)
  const [aiProfiles, setAiProfiles] = useState<Record<string, BasicAiProfile>>({})
  const [basicAiPreset, setBasicAiPreset] = useState('')
  const [testingAi, setTestingAi] = useState(false)
  const [aiTestResult, setAiTestResult] = useState<AiTestResult | null>(null)

  // 工作流独立配置
  const [wfGeneral, setWfGeneral] = useState<WorkflowGeneralConfig | null>(null)
  const [yimuCfg, setYimuCfg] = useState<YiMuConfig | null>(null)
  const [yimuCaps, setYimuCaps] = useState<YiMuCapabilities | null>(null)
  const [probingYiMu, setProbingYiMu] = useState(false)

  // 全局老板键
  const [bossKey, setBossKey] = useState<BossKeyConfig>({
    enabled: true,
    shortcut: 'Alt+Q',
    muteSystem: true,
    minimizeForeground: true
  })
  const [bossKeyRegistered, setBossKeyRegistered] = useState(false)
  const [recordingShortcut, setRecordingShortcut] = useState(false)

  // MPV 延时控节奏
  const [mpvPaceCfg, setMpvPaceCfg] = useState<MpvPaceConfig | null>(null)
  const [mpvPaceStatus, setMpvPaceStatus] = useState<MpvPaceStatus | null>(null)

  // 榜单同步设置
  const [rankingCfg, setRankingCfg] = useState<RankingConfig | null>(null)
  const [rankingStatus, setRankingStatus] = useState<RankingSyncStatus | null>(null)

  // 媒体保险库设置
  const [vaultCfg, setVaultCfg] = useState<VaultConfig | null>(null)

  const [saving, setSaving] = useState(false)
  const [showApiKey, setShowApiKey] = useState(false)
  const mouseDownOnOverlay = useRef(false)

  useEffect(() => {
    if (!recordingShortcut) return
    window.api.setBossKeySuspended(true).catch(() => {})
    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault()
      e.stopPropagation()
      if (e.code === 'Escape') {
        setRecordingShortcut(false)
        return
      }
      const acc = keyEventToAccelerator(e)
      if (acc) {
        setBossKey((prev) => ({ ...prev, shortcut: acc }))
        setBossKeyRegistered(false)
        setRecordingShortcut(false)
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      window.api.setBossKeySuspended(false).catch(() => {})
    }
  }, [recordingShortcut])

  useEffect(() => {
    if (!open) {
      setRecordingShortcut(false)
      return
    }
    Promise.all([
      window.api.getProxy().then(setConfig),
      window.api.getApiKey().then(setApiKey),
      window.api.getApiBase().then((base) => {
        setApiBase(base)
        setBasicAiPreset(detectBasicAiProvider(base))
      }),
      window.api.getModel().then(setModelName),
      window.api.getSetting('ai_prompt_mode').then((v) => setAiPromptMode((v === 'sakura' || v === 'general' ? v : 'auto'))),
      window.api.getSetting('ai_use_proxy').then((v) => setAiUseProxy(v === 'true')),
      window.api.getSetting('ai_provider_profiles').then((raw) => {
        if (!raw) { setAiProfiles({}); return }
        try { setAiProfiles(JSON.parse(raw) || {}) } catch { setAiProfiles({}) }
      }),
      window.api.getWorkflowGeneralConfig().then(setWfGeneral),
      window.api.getYiMuConfig().then(setYimuCfg),
      window.api.getBossKeyConfig().then((res) => {
        setBossKey(res.config)
        setBossKeyRegistered(res.registered)
      }),
      window.api.getMpvPaceStatus().then((st) => {
        setMpvPaceStatus(st)
        setMpvPaceCfg(st.config)
      }),
      window.api.getRankingStatus().then((st) => {
        setRankingStatus(st)
        setRankingCfg(st.config)
      }),
      window.api.getVaultConfig().then(setVaultCfg)
    ]).catch((err) => console.error('[SettingsModal] 加载设置失败:', err))

    const unsubPace = window.api.onMpvPaceStatusChanged((st) => {
      setMpvPaceStatus(st)
    })
    const unsubRanking = window.api.onRankingUpdated((st) => {
      setRankingStatus(st)
    })
    return () => {
      unsubPace()
      unsubRanking()
    }
  }, [open])

  useEffect(() => {
    if (open && (activeTab === 'yimu' || (activeTab === 'basic' && basicAiPreset === 'ollama')) && wfGeneral && !yimuCaps && !probingYiMu) {
      handleProbeYiMu()
    }
  }, [open, activeTab, basicAiPreset, wfGeneral])

  if (!open) return null

  const handleProbeYiMu = async () => {
    if (!wfGeneral) return
    setProbingYiMu(true)
    try {
      const caps = await window.api.probeYiMu(wfGeneral.yimu_dir, wfGeneral.yimu_python_path)
      setYimuCaps(caps)
    } finally {
      setProbingYiMu(false)
    }
  }

  const handleSave = async () => {
    setSaving(true)
    try {
      await window.api.setProxy(config)
      await window.api.setApiKey(apiKey)
      await window.api.setApiBase(apiBase)
      await window.api.setModel(modelName)
      await window.api.setSetting('ai_prompt_mode', aiPromptMode)
      await window.api.setSetting('ai_use_proxy', aiUseProxy ? 'true' : 'false')
      const curProvider = detectBasicAiProvider(apiBase) || 'custom'
      const nextProfiles: Record<string, BasicAiProfile> = {
        ...aiProfiles,
        [curProvider]: { apiBase, modelName, apiKey, promptMode: aiPromptMode, useProxy: aiUseProxy }
      }
      setAiProfiles(nextProfiles)
      await window.api.setSetting('ai_provider_profiles', JSON.stringify(nextProfiles))
      if (wfGeneral) await window.api.saveWorkflowGeneralConfig(wfGeneral)
      if (yimuCfg) {
        const detectYiMuProv = (url?: string) => {
          const u = (url || '').trim().toLowerCase()
          if (u.includes('127.0.0.1:11434') || u.includes('localhost:11434')) return 'ollama'
          if (u.includes('deepseek.com')) return 'deepseek'
          if (u.includes('bigmodel.cn')) return 'glm'
          if (u.includes('volces.com')) return 'doubao'
          if (u.includes('openai.com')) return 'openai'
          return 'custom'
        }
        const existingProfiles = (yimuCfg.provider_profiles && typeof yimuCfg.provider_profiles === 'object'
          ? yimuCfg.provider_profiles
          : {}) as Record<string, Record<string, any>>
        const tKey = detectYiMuProv(yimuCfg.translation_base_url)
        const aKey = detectYiMuProv(yimuCfg.analysis_base_url)
        const syncedYimuCfg: YiMuConfig = {
          ...yimuCfg,
          provider_profiles: {
            ...existingProfiles,
            translation: {
              ...(existingProfiles.translation || {}),
              [tKey]: {
                base_url: yimuCfg.translation_base_url || '',
                api_key: yimuCfg.translation_api_key || '',
                model: yimuCfg.translation_model || '',
                extra_headers: yimuCfg.translation_extra_headers || '{}',
                extra_body: yimuCfg.translation_extra_body || '{}',
                batch_size: yimuCfg.batch_size,
                parallel_batches: yimuCfg.parallel_batches
              }
            },
            analysis: {
              ...(existingProfiles.analysis || {}),
              [aKey]: {
                base_url: yimuCfg.analysis_base_url || '',
                api_key: yimuCfg.analysis_api_key || '',
                model: yimuCfg.analysis_model || '',
                extra_headers: yimuCfg.analysis_extra_headers || '{}',
                extra_body: yimuCfg.analysis_extra_body || '{}'
              }
            }
          }
        }
        setYimuCfg(syncedYimuCfg)
        await window.api.saveYiMuConfig(syncedYimuCfg)
      }
      const bossRes = await window.api.saveBossKeyConfig(bossKey)
      setBossKeyRegistered(bossRes.registered)
      let paceError: string | undefined
      if (mpvPaceCfg) {
        const paceRes = await window.api.saveMpvPaceConfig(mpvPaceCfg)
        setMpvPaceStatus(paceRes.status)
        setMpvPaceCfg(paceRes.status.config)
        paceError = paceRes.error
      }
      if (rankingCfg) {
        const nextRankingSt = await window.api.saveRankingConfig(rankingCfg)
        setRankingStatus(nextRankingSt)
        setRankingCfg(nextRankingSt.config)
      }
      if (vaultCfg) {
        const nextVaultCfg = await window.api.saveVaultConfig(vaultCfg)
        setVaultCfg(nextVaultCfg)
      }
      if (bossRes.error || paceError) {
        message.warning(bossRes.error || paceError)
      } else {
        message.success('设置已保存')
      }
      onClose()
    } catch (e: any) {
      message.error('保存失败: ' + (e?.message || e))
    } finally {
      setSaving(false)
    }
  }

  const handleAddWallpaper = async (type: 'image' | 'video') => {
    const path = await window.api.openFileDialog(type === 'image')
    if (!path) return
    const name = path.split(/[/\\]/).pop() || path
    if (type === 'image') bg.addImage(path, name)
    else bg.addVideo(path, name)
    message.success('已添加')
  }

  const currentList: WallpaperItem[] =
    bg.mode === 'image' ? bg.imageWallpapers : bg.mode === 'video' ? bg.videoWallpapers : []
  const currentId = bg.mode === 'image' ? bg.currentImageId : bg.mode === 'video' ? bg.currentVideoId : null
  const setCurrent = bg.mode === 'image' ? bg.setCurrentImage : bg.setCurrentVideo
  const removeItem = bg.mode === 'image' ? bg.removeImage : bg.removeVideo

  const tabs: { key: SettingsTab; label: string }[] = [
    { key: 'basic', label: '喰导基础' },
    { key: 'vault', label: '媒体保险库' },
    { key: 'ranking', label: '榜单同步' },
    { key: 'pace', label: 'MPV 节奏' },
    { key: 'yimu', label: '喰译字幕' },
    { key: 'queue', label: '队列与托盘' }
  ]

  return (
    <div
      className="modal-overlay"
      onMouseDown={(e) => {
        mouseDownOnOverlay.current = e.target === e.currentTarget
      }}
      onClick={(e) => {
        if (mouseDownOnOverlay.current && e.target === e.currentTarget) onClose()
        mouseDownOnOverlay.current = false
      }}
    >
      <div
        className="modal-content settings-container"
        style={{ maxWidth: 780, width: '92vw', maxHeight: '88vh', display: 'flex', flexDirection: 'column' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div className="modal-title">设置</div>
          <button className="modal-close" onClick={onClose}>
            ✕
          </button>
        </div>

        {/* 顶部 4 页签 */}
        <div
          style={{
            display: 'flex',
            gap: 8,
            padding: '10px 24px',
            borderBottom: '1px solid #e5e7eb',
            flexShrink: 0
          }}
        >
          {tabs.map((t) => (
            <button
              key={t.key}
              onClick={() => setActiveTab(t.key)}
              style={{
                padding: '7px 14px',
                borderRadius: 8,
                border:
                  activeTab === t.key
                    ? '1px solid var(--candao-pink)'
                    : '1px solid #e5e7eb',
                background: activeTab === t.key ? 'rgba(255,143,177,0.14)' : 'transparent',
                color: activeTab === t.key ? 'var(--candao-pink)' : '#374151',
                fontSize: 13,
                fontWeight: activeTab === t.key ? 600 : 400,
                cursor: 'pointer'
              }}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="modal-body" style={{ flex: 1, overflowY: 'auto' }}>
          {/* ==================== Tab 1: 喰导基础设置 ==================== */}
          {activeTab === 'basic' && (
            <>
              <div className="settings-section-title">卡片排列（每行列数）</div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginBottom: 20 }}>
                <div>
                  <label className="form-label">窗口模式每行列数</label>
                  <select
                    className="form-input"
                    value={windowColumns}
                    onChange={(e) => setWindowColumns(Number(e.target.value) as GridColumnOption)}
                  >
                    {GRID_COLUMN_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="form-label">全屏 / 最大化每行列数</label>
                  <select
                    className="form-input"
                    value={fullscreenColumns}
                    onChange={(e) => setFullscreenColumns(Number(e.target.value) as GridColumnOption)}
                  >
                    {GRID_COLUMN_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="settings-section-title">全局老板键</div>
              <div style={{ marginBottom: 20 }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', marginBottom: 10 }}>
                  <input
                    type="checkbox"
                    checked={bossKey.enabled}
                    onChange={(e) => setBossKey({ ...bossKey, enabled: e.target.checked })}
                    style={{ accentColor: 'var(--candao-pink)', width: 16, height: 16 }}
                  />
                  <span style={{ color: 'var(--candao-text)', fontSize: 13 }}>启用全局老板键</span>
                  {bossKey.enabled && (
                    <span style={{ fontSize: 11, color: bossKeyRegistered ? '#16a34a' : '#d97706' }}>
                      {bossKeyRegistered ? '已生效' : '保存后生效'}
                    </span>
                  )}
                </label>
                {bossKey.enabled && (
                  <>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10, flexWrap: 'wrap' }}>
                      <label className="form-label" style={{ marginBottom: 0, whiteSpace: 'nowrap' }}>快捷键</label>
                      <button
                        type="button"
                        onClick={() => setRecordingShortcut((v) => !v)}
                        style={{
                          minWidth: 210,
                          height: 36,
                          padding: '0 12px',
                          borderRadius: 8,
                          border: recordingShortcut ? '1.5px solid var(--candao-pink)' : '1px solid #d1d5db',
                          background: recordingShortcut ? 'rgba(255,143,177,0.12)' : '#fff',
                          color: recordingShortcut ? 'var(--candao-pink)' : '#111827',
                          fontSize: 13,
                          fontWeight: 600,
                          cursor: 'pointer',
                          textAlign: 'left'
                        }}
                      >
                        {recordingShortcut ? '请按下组合键（Esc 取消）...' : bossKey.shortcut}
                      </button>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        {BOSS_KEY_PRESETS.map((preset) => (
                          <button
                            key={preset}
                            type="button"
                            onClick={() => {
                              setRecordingShortcut(false)
                              setBossKey({ ...bossKey, shortcut: preset })
                              setBossKeyRegistered(false)
                            }}
                            style={{
                              padding: '4px 9px',
                              borderRadius: 6,
                              border: bossKey.shortcut === preset ? '1px solid var(--candao-pink)' : '1px solid #e5e7eb',
                              background: bossKey.shortcut === preset ? 'rgba(255,143,177,0.12)' : '#f9fafb',
                              color: bossKey.shortcut === preset ? 'var(--candao-pink)' : '#4b5563',
                              fontSize: 12,
                              cursor: 'pointer'
                            }}
                          >
                            {preset}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 20, flexWrap: 'wrap' }}>
                      <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 13 }}>
                        <input
                          type="checkbox"
                          checked={bossKey.muteSystem}
                          onChange={(e) => setBossKey({ ...bossKey, muteSystem: e.target.checked })}
                          style={{ accentColor: 'var(--candao-pink)', width: 15, height: 15 }}
                        />
                        <span>同时系统静音</span>
                      </label>
                      <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 13 }}>
                        <input
                          type="checkbox"
                          checked={bossKey.minimizeForeground}
                          onChange={(e) => setBossKey({ ...bossKey, minimizeForeground: e.target.checked })}
                          style={{ accentColor: 'var(--candao-pink)', width: 15, height: 15 }}
                        />
                        <span>同时最小化当前前台窗口</span>
                      </label>
                    </div>
                  </>
                )}
              </div>

              <div className="settings-section-title">壁纸库</div>
              <div style={{ display: 'flex', gap: 10, marginBottom: 16 }}>
                {(
                  [
                    { key: 'none' as const, label: '无背景' },
                    { key: 'image' as const, label: '图片壁纸' },
                    { key: 'video' as const, label: '视频壁纸' }
                  ]
                ).map((m) => (
                  <div
                    key={m.key}
                    onClick={() => bg.setMode(m.key)}
                    className={`settings-card ${bg.mode === m.key ? 'active' : ''}`}
                    style={{ flex: 1, textAlign: 'center' }}
                  >
                    <div
                      style={{
                        fontSize: 13,
                        fontWeight: 600,
                        color: bg.mode === m.key ? 'var(--candao-pink)' : 'var(--candao-text)'
                      }}
                    >
                      {m.label}
                    </div>
                  </div>
                ))}
              </div>

              {bg.mode !== 'none' && (
                <>
                  <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
                    <button
                      className="btn-succubus btn-succubus-secondary"
                      onClick={() => handleAddWallpaper(bg.mode === 'image' ? 'image' : 'video')}
                    >
                      + 添加{bg.mode === 'image' ? '图片' : '视频'}
                    </button>
                    {currentList.length > 1 && (
                      <>
                        <button className="btn-succubus btn-succubus-ghost" onClick={bg.prevWallpaper}>
                          ◀ 上一张
                        </button>
                        <button className="btn-succubus btn-succubus-ghost" onClick={bg.nextWallpaper}>
                          下一张 ▶
                        </button>
                      </>
                    )}
                  </div>

                  {currentList.length > 0 ? (
                    <div style={{ maxHeight: 200, overflowY: 'auto', marginBottom: 16 }}>
                      {currentList.map((wp) => (
                        <div
                          key={wp.id}
                          onClick={() => setCurrent(wp.id)}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 12,
                            padding: '8px 12px',
                            marginBottom: 4,
                            borderRadius: 8,
                            cursor: 'pointer',
                            background: currentId === wp.id ? 'rgba(255,143,177,0.1)' : 'transparent',
                            border: `1px solid ${currentId === wp.id ? 'var(--candao-pink)' : 'rgba(255,255,255,0.05)'}`
                          }}
                        >
                          <div
                            style={{
                              width: 48,
                              height: 32,
                              borderRadius: 4,
                              overflow: 'hidden',
                              background: 'var(--candao-bg)',
                              flexShrink: 0
                            }}
                          >
                            {bg.mode === 'image' ? (
                              <img src={`file://${wp.path}`} style={{ width: '100%', height: '100%', objectFit: 'cover' }} alt="" />
                            ) : (
                              <div style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 16 }}>
                                <VideoCameraOutlined style={{ fontSize: 22 }} />
                              </div>
                            )}
                          </div>
                          <div style={{ flex: 1, fontSize: 13, color: 'var(--candao-text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {wp.name}
                          </div>
                          <button
                            onClick={(e) => {
                              e.stopPropagation()
                              removeItem(wp.id)
                            }}
                            style={{
                              width: 24,
                              height: 24,
                              borderRadius: '50%',
                              border: 'none',
                              background: 'transparent',
                              color: 'var(--candao-text-muted)',
                              cursor: 'pointer',
                              fontSize: 14
                            }}
                          >
                            ✕
                          </button>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div style={{ color: 'var(--candao-text-muted)', fontSize: 13, marginBottom: 16 }}>
                      暂无{bg.mode === 'image' ? '图片' : '视频'}壁纸
                    </div>
                  )}

                  <div style={{ marginBottom: 16 }}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', marginBottom: 10 }}>
                      <input
                        type="checkbox"
                        checked={bg.rotationEnabled}
                        onChange={(e) => bg.setRotationEnabled(e.target.checked)}
                        style={{ accentColor: 'var(--candao-pink)' }}
                      />
                      <span style={{ color: 'var(--candao-text)', fontSize: 13 }}>自动轮播</span>
                    </label>
                    {bg.rotationEnabled && (
                      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                        <span style={{ fontSize: 12, color: 'var(--candao-text-muted)' }}>间隔</span>
                        <input
                          type="number"
                          className="form-input"
                          style={{ width: 80, height: 30, fontSize: 12 }}
                          value={bg.rotationInterval}
                          onChange={(e) => bg.setRotationInterval(parseInt(e.target.value) || 300)}
                        />
                        <span style={{ fontSize: 12, color: 'var(--candao-text-muted)' }}>秒</span>
                      </div>
                    )}
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                    <div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                        <span className="form-label" style={{ margin: 0 }}>模糊</span>
                        <span style={{ fontSize: 12, color: 'var(--candao-text-muted)' }}>{bg.blur}px</span>
                      </div>
                      <input type="range" min="0" max="50" value={bg.blur} onChange={(e) => bg.setBlur(parseInt(e.target.value))} style={{ width: '100%', accentColor: 'var(--candao-pink)' }} />
                    </div>
                    <div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                        <span className="form-label" style={{ margin: 0 }}>亮度</span>
                        <span style={{ fontSize: 12, color: 'var(--candao-text-muted)' }}>{bg.brightness}%</span>
                      </div>
                      <input type="range" min="10" max="100" value={bg.brightness} onChange={(e) => bg.setBrightness(parseInt(e.target.value))} style={{ width: '100%', accentColor: 'var(--candao-pink)' }} />
                    </div>
                    <div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                        <span className="form-label" style={{ margin: 0 }}>饱和度</span>
                        <span style={{ fontSize: 12, color: 'var(--candao-text-muted)' }}>{bg.saturation}%</span>
                      </div>
                      <input type="range" min="50" max="150" value={bg.saturation} onChange={(e) => bg.setSaturation(parseInt(e.target.value))} style={{ width: '100%', accentColor: 'var(--candao-pink)' }} />
                    </div>
                  </div>
                </>
              )}

              <div className="settings-divider" />

              <div className="settings-section-title">沉浸模式</div>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', marginBottom: 16 }}>
                <input
                  type="checkbox"
                  checked={immersiveEnabled}
                  onChange={(e) => setImmersiveEnabled(e.target.checked)}
                  style={{ accentColor: 'var(--candao-pink)', width: 16, height: 16 }}
                />
                <div>
                  <span style={{ color: 'var(--candao-text)', fontSize: 13 }}>启用沉浸模式</span>
                  <div style={{ fontSize: 11, color: 'var(--candao-text-muted)', marginTop: 2 }}>无操作时自动收缩侧边栏</div>
                </div>
              </label>

              <div className="settings-divider" />

              <div className="settings-section-title">外观主题</div>
              <div style={{ display: 'flex', gap: 10, marginBottom: 12 }}>
                {(['light', 'dark', 'auto'] as const).map((m) => (
                  <div
                    key={m}
                    onClick={() => setThemeMode(m)}
                    className={`settings-card ${themeMode === m ? 'active' : ''}`}
                    style={{ flex: 1, textAlign: 'center' }}
                  >
                    <div style={{ fontSize: 13, fontWeight: 600, color: themeMode === m ? 'var(--candao-pink)' : 'var(--candao-text)' }}>
                      {m === 'light' ? '浅色' : m === 'dark' ? '深色' : '定时'}
                    </div>
                  </div>
                ))}
              </div>
              {themeMode === 'auto' && (
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 8 }}>
                  <span style={{ fontSize: 12, color: 'var(--candao-text-muted)' }}>深色时间：</span>
                  <select className="form-input" style={{ width: 70, height: 30, fontSize: 12 }} value={darkStart} onChange={(e) => setDarkTime(parseInt(e.target.value), darkEnd)}>
                    {Array.from({ length: 24 }, (_, i) => (
                      <option key={i} value={i}>
                        {i}:00
                      </option>
                    ))}
                  </select>
                  <span style={{ color: 'var(--candao-text-muted)', fontSize: 12 }}>至</span>
                  <select className="form-input" style={{ width: 70, height: 30, fontSize: 12 }} value={darkEnd} onChange={(e) => setDarkTime(darkStart, parseInt(e.target.value))}>
                    {Array.from({ length: 24 }, (_, i) => (
                      <option key={i} value={i}>
                        {i}:00
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="settings-divider" />

              <div className="settings-section-title">元数据 AI 翻译（标题 / 简介 / 标签刮削用）</div>
              <div className="form-row">
                <div className="form-group">
                  <label className="form-label">服务供应商</label>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <select
                      className="form-input"
                      value={basicAiPreset}
                      onChange={(e) => {
                        const v = e.target.value
                        setBasicAiPreset(v)
                        if (v === 'ollama' && (!yimuCaps || yimuCaps.ollama_models.length === 0) && !probingYiMu) {
                          handleProbeYiMu()
                        }
                      }}
                      style={{ flex: 1 }}
                    >
                      <option value="">手动配置</option>
                      <option value="ollama">本地 Ollama</option>
                      <option value="deepseek">DeepSeek</option>
                      <option value="glm">GLM / 智谱</option>
                      <option value="doubao">豆包 / 火山方舟</option>
                      <option value="openai">OpenAI</option>
                    </select>
                    <button
                      type="button"
                      className="btn-succubus btn-succubus-secondary"
                      onClick={() => {
                        const p = BASIC_PROVIDER_PRESETS[basicAiPreset]
                        if (!p) return
                        const curKey = detectBasicAiProvider(apiBase) || 'custom'
                        const nextProfiles: Record<string, BasicAiProfile> = {
                          ...aiProfiles,
                          [curKey]: { apiBase, modelName, apiKey, promptMode: aiPromptMode, useProxy: aiUseProxy }
                        }
                        setAiProfiles(nextProfiles)
                        const saved = nextProfiles[basicAiPreset]
                        const ollamaList = yimuCaps?.ollama_models || []
                        const defaultModel =
                          basicAiPreset === 'ollama' && ollamaList.length > 0 ? ollamaList[0].name : p.model
                        setApiBase(saved?.apiBase || p.base_url)
                        setModelName(saved?.modelName || defaultModel)
                        setApiKey(saved ? (saved.apiKey ?? '') : (p.api_key || ''))
                        setAiPromptMode(saved?.promptMode || p.promptMode)
                        setAiUseProxy(saved ? Boolean(saved.useProxy) : false)
                        setAiTestResult(null)
                        message.success(`已套用 ${p.label} 预设`)
                      }}
                    >
                      套用配置
                    </button>
                  </div>
                </div>
                <div className="form-group">
                  <label className="form-label">模型名称</label>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input
                      className="form-input"
                      placeholder="Sakura-14B-Qwen2.5-v1.0-GGUF:Q4_K_M"
                      value={modelName}
                      onChange={(e) => setModelName(e.target.value)}
                      style={{ flex: 1 }}
                    />
                    {basicAiPreset && (
                      <select
                        className="form-input"
                        style={{ maxWidth: 210 }}
                        value=""
                        onChange={(e) => {
                          if (e.target.value) setModelName(e.target.value)
                        }}
                      >
                        <option value="">
                          {basicAiPreset === 'ollama'
                            ? (yimuCaps?.ollama_models?.length || 0) > 0
                              ? '选择本机模型...'
                              : probingYiMu
                                ? '扫描中...'
                                : '未检测到本机模型'
                            : `选择 ${BASIC_PROVIDER_PRESETS[basicAiPreset]?.label} 模型...`}
                        </option>
                        {(basicAiPreset === 'ollama'
                          ? (yimuCaps?.ollama_models || []).map((m) => ({
                              value: m.name,
                              label: m.size ? `${m.name} (${m.size})` : m.name
                            }))
                          : (BASIC_PROVIDER_PRESETS[basicAiPreset]?.models || []).map((m) => ({
                              value: m,
                              label: m
                            }))
                        ).map((m) => (
                          <option key={m.value} value={m.value}>
                            {m.label}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                </div>
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label className="form-label">Base URL</label>
                  <input
                    className="form-input"
                    placeholder="http://127.0.0.1:11434/v1"
                    value={apiBase}
                    onChange={(e) => setApiBase(e.target.value)}
                  />
                </div>
                <div className="form-group">
                  <label className="form-label">API Key（本地 Ollama 可留空）</label>
                  <div style={{ position: 'relative' }}>
                    <input
                      className="form-input"
                      type={showApiKey ? 'text' : 'password'}
                      style={{ paddingRight: 36 }}
                      placeholder="本地 Ollama 无需填写；远程 API 填 sk-..."
                      value={apiKey}
                      onChange={(e) => setApiKey(e.target.value)}
                    />
                    <button
                      type="button"
                      onClick={() => setShowApiKey((v) => !v)}
                      title={showApiKey ? '隐藏 API Key' : '查看 API Key'}
                      style={{
                        position: 'absolute',
                        right: 8,
                        top: '50%',
                        transform: 'translateY(-50%)',
                        border: 'none',
                        background: 'transparent',
                        color: '#6b7280',
                        cursor: 'pointer',
                        padding: 4,
                        display: 'flex',
                        alignItems: 'center'
                      }}
                    >
                      {showApiKey ? <EyeInvisibleOutlined /> : <EyeOutlined />}
                    </button>
                  </div>
                </div>
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label className="form-label">Prompt 模式</label>
                  <select
                    className="form-input"
                    value={aiPromptMode}
                    onChange={(e) => setAiPromptMode(e.target.value as AiPromptMode)}
                  >
                    <option value="auto">自动识别（模型名含 Sakura 自动切换）</option>
                    <option value="sakura">Sakura 专用极简直译模式</option>
                    <option value="general">通用大模型单次 JSON 模式</option>
                  </select>
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 10, flexWrap: 'wrap' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 12, color: 'var(--candao-text-muted)' }}>
                  <input
                    type="checkbox"
                    checked={aiUseProxy}
                    onChange={(e) => setAiUseProxy(e.target.checked)}
                    style={{ accentColor: 'var(--candao-pink)', width: 15, height: 15 }}
                  />
                  <span>远程 API 请求走下方代理（本地 Ollama 始终直连）</span>
                </label>
                <button
                  type="button"
                  className="btn-succubus btn-succubus-secondary"
                  disabled={testingAi}
                  style={{ fontSize: 12, padding: '5px 12px' }}
                  onClick={async () => {
                    setTestingAi(true)
                    setAiTestResult(null)
                    try {
                      const res = await window.api.testAiTranslation({
                        apiKey,
                        apiBase,
                        modelName,
                        promptMode: aiPromptMode,
                        useProxy: aiUseProxy
                      })
                      setAiTestResult(res)
                    } catch (e: any) {
                      setAiTestResult({
                        success: false,
                        mode: 'sakura',
                        latencyMs: 0,
                        error: e?.message || String(e)
                      })
                    } finally {
                      setTestingAi(false)
                    }
                  }}
                >
                  {testingAi ? '测试中...' : '测试翻译连通性'}
                </button>
              </div>
              {aiTestResult && (
                <div
                  style={{
                    fontSize: 12,
                    padding: '8px 12px',
                    borderRadius: 8,
                    marginBottom: 12,
                    background: aiTestResult.success ? 'rgba(22,163,74,0.1)' : 'rgba(220,38,38,0.1)',
                    border: `1px solid ${aiTestResult.success ? 'rgba(22,163,74,0.35)' : 'rgba(220,38,38,0.35)'}`,
                    color: aiTestResult.success ? '#15803d' : '#b91c1c'
                  }}
                >
                  {aiTestResult.success
                    ? `连通成功（${aiTestResult.mode === 'sakura' ? 'Sakura 模式' : '通用 JSON 模式'}，耗时 ${aiTestResult.latencyMs}ms）：${aiTestResult.translated}`
                    : `连通失败：${aiTestResult.error}`}
                </div>
              )}

              <div className="settings-divider" />

              <div className="settings-section-title">代理设置</div>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', marginBottom: 12 }}>
                <input
                  type="checkbox"
                  checked={config.enabled}
                  onChange={(e) => setConfig({ ...config, enabled: e.target.checked })}
                  style={{ accentColor: 'var(--candao-pink)', width: 16, height: 16 }}
                />
                <span style={{ color: 'var(--candao-text)', fontSize: 13 }}>启用代理</span>
              </label>
              {config.enabled && (
                <div className="form-row">
                  <div className="form-group">
                    <label className="form-label">协议</label>
                    <select className="form-input" value={config.protocol} onChange={(e) => setConfig({ ...config, protocol: e.target.value as 'http' | 'socks5' })}>
                      <option value="http">HTTP</option>
                      <option value="socks5">SOCKS5</option>
                    </select>
                  </div>
                  <div className="form-group">
                    <label className="form-label">主机</label>
                    <input className="form-input" placeholder="127.0.0.1" value={config.host} onChange={(e) => setConfig({ ...config, host: e.target.value })} />
                  </div>
                  <div className="form-group">
                    <label className="form-label">端口</label>
                    <input className="form-input" type="number" placeholder="7897" value={config.port || ''} onChange={(e) => setConfig({ ...config, port: parseInt(e.target.value) || 0 })} />
                  </div>
                </div>
              )}
            </>
          )}

          {/* ==================== Tab: 榜单同步 ==================== */}
          {activeTab === 'ranking' && rankingCfg && (
            <RankingSettingsPanel
              cfg={rankingCfg}
              status={rankingStatus}
              onChange={(patch) => setRankingCfg((prev) => (prev ? { ...prev, ...patch } : prev))}
              onStatusChange={setRankingStatus}
            />
          )}

          {/* ==================== Tab 2: MPV 延时控节奏 ==================== */}
          {activeTab === 'pace' && mpvPaceCfg && (
            <PaceSettingsPanel
              cfg={mpvPaceCfg}
              status={mpvPaceStatus}
              onChange={(patch) => setMpvPaceCfg((prev) => (prev ? { ...prev, ...patch } : prev))}
              onRefreshStatus={() => {
                window.api.getMpvPaceStatus().then(setMpvPaceStatus).catch(() => {})
              }}
            />
          )}

          {/* ==================== Tab 3: 喰译字幕独立设置 ==================== */}
          {activeTab === 'yimu' && wfGeneral && yimuCfg && (
            <YiMuSettingsPanel
              general={wfGeneral}
              onChangeGeneral={(patch) => setWfGeneral({ ...wfGeneral, ...patch })}
              cfg={yimuCfg}
              onChangeCfg={(patch) => setYimuCfg({ ...yimuCfg, ...patch })}
              caps={yimuCaps}
              probing={probingYiMu}
              onProbe={handleProbeYiMu}
            />
          )}

          {/* ==================== Tab: 媒体保险库 ==================== */}
          {activeTab === 'vault' && vaultCfg && (
            <VaultSettingsPanel
              config={vaultCfg}
              onChange={setVaultCfg}
            />
          )}

          {/* ==================== Tab 4: 队列与托盘 ==================== */}
          {activeTab === 'queue' && wfGeneral && (
            <div>
              <div className="settings-section-title">添加视频时的默认字幕勾选</div>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', marginBottom: 14, fontSize: 13 }}>
                <input
                  type="checkbox"
                  checked={wfGeneral.default_check_subtitle}
                  onChange={(e) => setWfGeneral({ ...wfGeneral, default_check_subtitle: e.target.checked })}
                  style={{ accentColor: 'var(--candao-pink)', width: 16, height: 16 }}
                />
                <span>添加视频弹窗默认勾选「自动生成中文字幕（喰译）」</span>
              </label>

              <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', marginBottom: 20, fontSize: 13 }}>
                <input
                  type="checkbox"
                  checked={wfGeneral.enable_xunlei_precheck !== false}
                  onChange={(e) => setWfGeneral({ ...wfGeneral, enable_xunlei_precheck: e.target.checked })}
                  style={{ accentColor: 'var(--candao-pink)', width: 16, height: 16 }}
                />
                <div>
                  <span>生成字幕前优先检索迅雷现成字幕（严苛时长 ≤1s + 5 层质检）</span>
                  <div style={{ fontSize: 11, color: '#6b7280', marginTop: 2 }}>
                    0 显存快通道并发预检：命中同源/精确时长且通过质检的字幕直接净化转简落盘并跳过 GPU，未达标自动转入喰译
                  </div>
                </div>
              </label>

              <div className="settings-divider" />

              <div className="settings-section-title">后台驻留与关闭行为</div>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', marginBottom: 12, fontSize: 13 }}>
                <input
                  type="checkbox"
                  checked={wfGeneral.close_to_tray_when_busy}
                  onChange={(e) => setWfGeneral({ ...wfGeneral, close_to_tray_when_busy: e.target.checked })}
                  style={{ accentColor: 'var(--candao-pink)', width: 16, height: 16 }}
                />
                <div>
                  <span>有任务运行时点击关闭 ✕ 自动缩到右下角系统托盘继续跑</span>
                  <div style={{ fontSize: 11, color: '#6b7280', marginTop: 2 }}>
                    防止误关窗口打断喰译 (WhisperJAV + Sakura-14B) 字幕进度；随时可在托盘右键「暂停释放显卡」或「彻底退出」
                  </div>
                </div>
              </label>
            </div>
          )}
        </div>

        <div className="modal-footer">
          <button className="btn-succubus btn-succubus-ghost" onClick={onClose}>
            取消
          </button>
          <button className="btn-succubus btn-succubus-primary" onClick={handleSave} disabled={saving}>
            {saving ? '保存中...' : '保存全部设置'}
          </button>
        </div>
      </div>
    </div>
  )
}
