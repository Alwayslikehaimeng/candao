import { useState } from 'react'
import { message } from 'antd'
import { FolderOpenOutlined, SearchOutlined, CheckCircleOutlined, CloseCircleOutlined, ReloadOutlined, EyeOutlined, EyeInvisibleOutlined } from '@ant-design/icons'
import type { YiMuConfig, YiMuCapabilities, WorkflowGeneralConfig, WhisperJavPreset } from '../../../shared/types'

interface Props {
  general: WorkflowGeneralConfig
  onChangeGeneral: (patch: Partial<WorkflowGeneralConfig>) => void
  cfg: YiMuConfig
  onChangeCfg: (patch: Partial<YiMuConfig>) => void
  caps: YiMuCapabilities | null
  probing: boolean
  onProbe: () => void
}

const SOURCE_LANGUAGE_OPTIONS = [
  { code: 'ja', label: '日本語 (ja)' },
  { code: 'auto', label: '自动检测 (auto)' },
  { code: 'en', label: 'English (en)' },
  { code: 'zh', label: '中文 (zh)' },
  { code: 'ko', label: '한국어 (ko)' },
  { code: 'yue', label: '粤语 (yue)' },
  { code: 'fr', label: 'Français (fr)' },
  { code: 'de', label: 'Deutsch (de)' },
  { code: 'es', label: 'Español (es)' },
  { code: 'ru', label: 'Русский (ru)' }
]

const TARGET_LANGUAGE_OPTIONS = [
  { code: 'zh-Hans', label: '简体中文' },
  { code: 'zh-Hant', label: '繁体中文' },
  { code: 'en', label: '英语' },
  { code: 'ja', label: '日语' },
  { code: 'yue', label: '粤语' },
  { code: 'ko', label: '韩语' },
  { code: 'fr', label: '法语' },
  { code: 'de', label: '德语' },
  { code: 'es', label: '西班牙语' },
  { code: 'pt', label: '葡萄牙语' },
  { code: 'it', label: '意大利语' },
  { code: 'nl', label: '荷兰语' },
  { code: 'tr', label: '土耳其语' },
  { code: 'id', label: '印尼语' },
  { code: 'vi', label: '越南语' },
  { code: 'sv', label: '瑞典语' },
  { code: 'ru', label: '俄语' },
  { code: 'ar', label: '阿拉伯语' },
  { code: 'hi', label: '印地语' },
  { code: 'th', label: '泰语' }
]
const PROVIDER_PRESETS: Record<
  string,
  {
    label: string
    base_url: string
    model: string
    models: string[]
    api_key?: string
    batch_size: number
    parallel_batches: number
  }
> = {
  ollama: {
    label: '本地 Ollama',
    base_url: 'http://127.0.0.1:11434/v1',
    api_key: 'ollama',
    model: 'sakura-14b-qwen2.5-v1.0:q4km',
    models: [],
    batch_size: 20,
    parallel_batches: 1
  },
  deepseek: {
    label: 'DeepSeek',
    base_url: 'https://api.deepseek.com',
    model: 'deepseek-flash',
    models: ['deepseek-flash', 'deepseek-v4-pro'],
    batch_size: 100,
    parallel_batches: 3
  },
  glm: {
    label: 'GLM / 智谱',
    base_url: 'https://open.bigmodel.cn/api/paas/v4',
    model: 'glm-5.3-flash',
    models: ['glm-5.4', 'glm-5.3', 'glm-5.3-flash', 'glm-5.3-flashx', 'glm-5-turbo'],
    batch_size: 100,
    parallel_batches: 3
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
    batch_size: 100,
    parallel_batches: 3
  },
  openai: {
    label: 'OpenAI',
    base_url: 'https://api.openai.com/v1',
    model: 'gpt-5.1',
    models: ['gpt-5.2', 'gpt-5.1', 'gpt-5'],
    batch_size: 100,
    parallel_batches: 3
  }
}

function detectProviderFromUrl(url: string): string {
  const u = (url || '').toLowerCase()
  if (u.includes('127.0.0.1:11434') || u.includes('localhost:11434')) return 'ollama'
  if (u.includes('deepseek.com')) return 'deepseek'
  if (u.includes('bigmodel.cn')) return 'glm'
  if (u.includes('volces.com')) return 'doubao'
  if (u.includes('openai.com')) return 'openai'
  return ''
}

function parseGlossary(raw: string): { src: string; tgt: string }[] {
  if (!raw) return []
  return raw
    .split(/\r?\n/)
    .map((ln) => ln.trim())
    .filter(Boolean)
    .map((ln) => {
      const m = ln.split(/\s*(?:->|→|=|:)\s*/)
      return { src: (m[0] || '').trim(), tgt: (m.slice(1).join(' ') || '').trim() }
    })
    .filter((item) => item.src && item.tgt)
}

function serializeGlossary(items: { src: string; tgt: string }[]): string {
  return items.map((it) => `${it.src} -> ${it.tgt}`).join('\n')
}

export default function YiMuSettingsPanel({
  general,
  onChangeGeneral,
  cfg,
  onChangeCfg,
  caps,
  probing,
  onProbe
}: Props) {
  const [glossarySrc, setGlossarySrc] = useState('')
  const [glossaryTgt, setGlossaryTgt] = useState('')
  const [transPreset, setTransPreset] = useState(() => detectProviderFromUrl(cfg.translation_base_url))
  const [analysisPreset, setAnalysisPreset] = useState(() => detectProviderFromUrl(cfg.analysis_base_url))
  const [showTransKey, setShowTransKey] = useState(false)
  const [showAnalysisKey, setShowAnalysisKey] = useState(false)

  const glossaryItems = parseGlossary(cfg.custom_glossary || '')
  const ollamaModels = caps?.ollama_models || []

  const handleAddGlossary = () => {
    const s = glossarySrc.trim()
    const t = glossaryTgt.trim()
    if (!s || !t) {
      message.warning('请填写原文和译文')
      return
    }
    const next = [...glossaryItems.filter((it) => it.src !== s), { src: s, tgt: t }]
    onChangeCfg({ custom_glossary: serializeGlossary(next) })
    setGlossarySrc('')
    setGlossaryTgt('')
  }

  const handleRemoveGlossary = (src: string) => {
    const next = glossaryItems.filter((it) => it.src !== src)
    onChangeCfg({ custom_glossary: serializeGlossary(next) })
  }

  const applyPreset = (target: 'translation' | 'analysis', presetKey: string) => {
    const p = PROVIDER_PRESETS[presetKey]
    if (!p) return
    const existingProfiles = (cfg.provider_profiles && typeof cfg.provider_profiles === 'object'
      ? cfg.provider_profiles
      : {}) as Record<string, Record<string, any>>
    const targetProfiles: Record<string, any> = { ...(existingProfiles[target] || {}) }

    const preferredOllama =
      ollamaModels.find((m) => m.name.toLowerCase().includes('sakura'))?.name ||
      ollamaModels[0]?.name ||
      p.model
    const defaultModel = presetKey === 'ollama' ? preferredOllama : p.model

    if (target === 'translation') {
      const curKey = detectProviderFromUrl(cfg.translation_base_url) || 'custom'
      targetProfiles[curKey] = {
        base_url: cfg.translation_base_url || '',
        api_key: cfg.translation_api_key || '',
        model: cfg.translation_model || '',
        extra_headers: cfg.translation_extra_headers || '{}',
        extra_body: cfg.translation_extra_body || '{}',
        batch_size: cfg.batch_size,
        parallel_batches: cfg.parallel_batches
      }
      const saved = targetProfiles[presetKey]
      const patch: Partial<YiMuConfig> = {
        translation_base_url: saved?.base_url || p.base_url,
        translation_api_key: saved ? (saved.api_key ?? '') : (p.api_key || ''),
        translation_model: saved?.model || defaultModel || '',
        translation_extra_headers: saved?.extra_headers || '{}',
        translation_extra_body: saved?.extra_body || '{}',
        batch_size: saved?.batch_size ?? p.batch_size,
        parallel_batches: saved?.parallel_batches ?? p.parallel_batches,
        provider_profiles: { ...existingProfiles, translation: targetProfiles }
      }
      onChangeCfg(patch)
    } else {
      const curKey = detectProviderFromUrl(cfg.analysis_base_url) || 'custom'
      targetProfiles[curKey] = {
        base_url: cfg.analysis_base_url || '',
        api_key: cfg.analysis_api_key || '',
        model: cfg.analysis_model || '',
        extra_headers: cfg.analysis_extra_headers || '{}',
        extra_body: cfg.analysis_extra_body || '{}'
      }
      const saved = targetProfiles[presetKey]
      const patch: Partial<YiMuConfig> = {
        analysis_base_url: saved?.base_url || p.base_url,
        analysis_api_key: saved ? (saved.api_key ?? '') : (p.api_key || ''),
        analysis_model: saved?.model || defaultModel || '',
        analysis_extra_headers: saved?.extra_headers || '{}',
        analysis_extra_body: saved?.extra_body || '{}',
        provider_profiles: { ...existingProfiles, analysis: targetProfiles }
      }
      onChangeCfg(patch)
    }
    message.success(`已套用 ${p.label} 预设`)
  }

  const getModelChoices = (presetKey: string): { value: string; label: string }[] => {
    if (presetKey === 'ollama') {
      return ollamaModels.map((m) => ({
        value: m.name,
        label: m.size ? `${m.name} (${m.size})` : m.name
      }))
    }
    const list = PROVIDER_PRESETS[presetKey]?.models || []
    return list.map((m) => ({ value: m, label: m }))
  }

  const pickFolder = async (cb: (dir: string) => void) => {
    const dir = await window.api.openFolderDialog()
    if (dir) cb(dir)
  }

  const pickExe = async (cb: (file: string) => void) => {
    const file = await window.api.openExecutableDialog()
    if (file) cb(file)
  }

  const isOllamaUsed =
    /127\.0\.0\.1:11434|localhost:11434/i.test(cfg.translation_base_url || '') ||
    /127\.0\.0\.1:11434|localhost:11434/i.test(cfg.analysis_base_url || '')

  const activeWhisperEngine = cfg.whisper_engine || 'whisperjav'
  const isWhisperJav = activeWhisperEngine === 'whisperjav'

  return (
    <div>
      {/* 0. 引擎路径与状态 */}
      <div className="settings-section-title">喰译 (CanYi) 引擎设置（实时同步 config.json）</div>
      <div className="form-group">
        <label className="form-label">喰译项目目录</label>
        <div style={{ display: 'flex', gap: 8 }}>
          <input
            className="form-input"
            value={general.yimu_dir}
            onChange={(e) => onChangeGeneral({ yimu_dir: e.target.value })}
            style={{ flex: 1 }}
          />
          <button className="btn-succubus btn-succubus-secondary" onClick={() => pickFolder((d) => onChangeGeneral({ yimu_dir: d }))}>
            <FolderOpenOutlined /> 浏览
          </button>
        </div>
      </div>
      <div className="form-group">
        <label className="form-label">Python 解释器路径（.venv）</label>
        <div style={{ display: 'flex', gap: 8 }}>
          <input
            className="form-input"
            value={general.yimu_python_path}
            onChange={(e) => onChangeGeneral({ yimu_python_path: e.target.value })}
            style={{ flex: 1 }}
          />
          <button className="btn-succubus btn-succubus-secondary" onClick={() => pickExe((f) => onChangeGeneral({ yimu_python_path: f }))}>
            <FolderOpenOutlined /> 选择
          </button>
          <button className="btn-succubus btn-succubus-secondary" onClick={onProbe} disabled={probing}>
            {probing ? '检测中...' : <><SearchOutlined /> 检测环境</>}
          </button>
        </div>
      </div>
      {caps && (
        <div
          style={{
            fontSize: 12,
            padding: '8px 12px',
            borderRadius: 8,
            marginBottom: 14,
            background: caps.error ? 'rgba(255,77,79,0.1)' : 'rgba(82,196,26,0.1)',
            color: caps.error ? '#ff4d4f' : '#111827'
          }}
        >
          {caps.error ? (
            <span><CloseCircleOutlined /> {caps.error}</span>
          ) : (
            <span>
              <CheckCircleOutlined /> WhisperJAV 双通引擎: {caps.whisperjav_available ? '可用' : '未找到'} ｜ CUDA:{' '}
              {caps.cuda_available ? '可用' : '否'} ｜ 本机 Ollama: {caps.ollama_models.length} 个模型
              {caps.ollama_models.some((m) => m.name.toLowerCase().includes('sakura')) ? '（Sakura-14B 已就绪）' : ''}
              {caps.cli_available ? ' ｜ Faster-Whisper CLI: 可用' : ''}
            </span>
          )}
        </div>
      )}

      <div className="settings-divider" />

      {/* 1. 语音转录参数 */}
      <div className="settings-section-title">01 / 语音转录参数</div>
      <div className="form-row">
        <div className="form-group">
          <label className="form-label">转录引擎</label>
          <select
            className="form-input"
            value={activeWhisperEngine}
            onChange={(e) => onChangeCfg({ whisper_engine: e.target.value as YiMuConfig['whisper_engine'] })}
          >
            <option value="whisperjav">WhisperJAV（双通高精 + 强制对齐，推荐）</option>
            <option value="auto">自动（优先 Faster-Whisper CLI）</option>
            <option value="cli">Faster-Whisper CLI</option>
            <option value="py">Python faster-whisper</option>
          </select>
        </div>
        {isWhisperJav ? (
          <div className="form-group">
            <label className="form-label">WhisperJAV 质量档位</label>
            <select
              className="form-input"
              value={cfg.whisperjav_preset || 'ensemble_max'}
              onChange={(e) => onChangeCfg({ whisperjav_preset: e.target.value as WhisperJavPreset })}
            >
              <option value="ensemble_max">双通旗舰 Qwen3+Anime+强制对齐（推荐）</option>
              <option value="anime_single">单通精听 Anime-Whisper（快速灵敏）</option>
              <option value="fidelity_single">单通深挖 Fidelity（复杂背景音备选）</option>
            </select>
          </div>
        ) : (
          <>
            <div className="form-group">
              <label className="form-label">Whisper 模型</label>
              <select
                className="form-input"
                value={cfg.whisper_model}
                onChange={(e) => onChangeCfg({ whisper_model: e.target.value })}
              >
                {['tiny', 'base', 'small', 'medium', 'large-v1', 'large-v2', 'large-v3', 'large-v3-turbo'].map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </div>
            <div className="form-group">
              <label className="form-label">运行设备</label>
              <select
                className="form-input"
                value={cfg.whisper_device}
                onChange={(e) => onChangeCfg({ whisper_device: e.target.value })}
              >
                <option value="auto">自动检测</option>
                <option value="cuda">CUDA (GPU)</option>
                <option value="cpu">CPU</option>
              </select>
            </div>
            <div className="form-group">
              <label className="form-label">音频源语言</label>
              <select
                className="form-input"
                value={cfg.whisper_language}
                onChange={(e) => onChangeCfg({ whisper_language: e.target.value })}
              >
                {SOURCE_LANGUAGE_OPTIONS.map((opt) => (
                  <option key={opt.code} value={opt.code}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </>
        )}
      </div>

      {isWhisperJav ? (
        <>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', marginBottom: 12, fontSize: 13 }}>
            <input
              type="checkbox"
              checked={cfg.whisperjav_use_cache !== false}
              onChange={(e) => onChangeCfg({ whisperjav_use_cache: e.target.checked })}
              style={{ accentColor: 'var(--candao-pink)' }}
            />
            <span>启用日文原稿断点缓存（同片重翻 0 秒跳过听写，自动缓存于 L:\WhisperJAV\cache）</span>
          </label>
          <details style={{ marginBottom: 12 }}>
            <summary style={{ cursor: 'pointer', fontSize: 12, color: '#6b7280' }}>
              WhisperJAV 高级路径
            </summary>
            <div style={{ paddingTop: 10 }}>
              <div className="form-group">
                <label className="form-label">whisperjav.exe 路径（留空自动探测 L:\WhisperJAV）</label>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input
                    className="form-input"
                    value={cfg.whisperjav_exe || ''}
                    placeholder="L:\WhisperJAV\repo\.venv\Scripts\whisperjav.exe"
                    onChange={(e) => onChangeCfg({ whisperjav_exe: e.target.value })}
                    style={{ flex: 1 }}
                  />
                  <button className="btn-succubus btn-succubus-secondary" onClick={() => pickExe((f) => onChangeCfg({ whisperjav_exe: f }))}>
                    选择
                  </button>
                </div>
              </div>
            </div>
          </details>
        </>
      ) : (
        <>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, marginBottom: 12 }}>
            {(
              [
                ['whisper_vad_filter', 'VAD 静音过滤'],
                ['whisper_condition_on_prev', '依赖前文上下文'],
                ['whisper_ff_mdx_kim2', 'MDX-Net 人声分离（仅 CLI）'],
                ['whisper_word_timestamps', '单字时间戳']
              ] as const
            ).map(([key, label]) => (
              <label key={key} style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontSize: 13 }}>
                <input
                  type="checkbox"
                  checked={Boolean(cfg[key])}
                  onChange={(e) => onChangeCfg({ [key]: e.target.checked })}
                  style={{ accentColor: 'var(--candao-pink)' }}
                />
                <span>{label}</span>
              </label>
            ))}
          </div>

          <div className="form-row">
            <div className="form-group">
              <label className="form-label">VAD 阈值：{Number(cfg.whisper_vad_threshold ?? 0.35).toFixed(2)}</label>
              <input
                type="range"
                min="0"
                max="1"
                step="0.05"
                value={cfg.whisper_vad_threshold ?? 0.35}
                onChange={(e) => onChangeCfg({ whisper_vad_threshold: parseFloat(e.target.value) })}
                style={{ width: '100%', accentColor: 'var(--candao-pink)' }}
              />
            </div>
            <div className="form-group">
              <label className="form-label">最小静音 (ms)</label>
              <input
                type="number"
                className="form-input"
                min={50}
                max={2000}
                step={50}
                value={cfg.whisper_min_silence_ms ?? 300}
                onChange={(e) => onChangeCfg({ whisper_min_silence_ms: parseInt(e.target.value) || 300 })}
              />
            </div>
            <div className="form-group">
              <label className="form-label">Beam Size：{cfg.whisper_beam_size ?? 5}</label>
              <input
                type="range"
                min="1"
                max="10"
                step="1"
                value={cfg.whisper_beam_size ?? 5}
                onChange={(e) => onChangeCfg({ whisper_beam_size: parseInt(e.target.value) })}
                style={{ width: '100%', accentColor: 'var(--candao-pink)' }}
              />
            </div>
          </div>

          <details style={{ marginBottom: 12 }}>
            <summary style={{ cursor: 'pointer', fontSize: 12, color: '#6b7280' }}>
              Whisper 高级路径
            </summary>
            <div style={{ paddingTop: 10 }}>
              <div className="form-group">
                <label className="form-label">faster-whisper-xxl.exe 路径</label>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input
                    className="form-input"
                    value={cfg.whisper_cli_exe || ''}
                    onChange={(e) => onChangeCfg({ whisper_cli_exe: e.target.value })}
                    style={{ flex: 1 }}
                  />
                  <button className="btn-succubus btn-succubus-secondary" onClick={() => pickExe((f) => onChangeCfg({ whisper_cli_exe: f }))}>
                    选择
                  </button>
                </div>
              </div>
              <div className="form-group">
                <label className="form-label">CLI 模型目录</label>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input
                    className="form-input"
                    value={cfg.whisper_cli_model_dir || ''}
                    onChange={(e) => onChangeCfg({ whisper_cli_model_dir: e.target.value })}
                    style={{ flex: 1 }}
                  />
                  <button className="btn-succubus btn-succubus-secondary" onClick={() => pickFolder((d) => onChangeCfg({ whisper_cli_model_dir: d }))}>
                    选择
                  </button>
                </div>
              </div>
            </div>
          </details>
        </>
      )}

      <div className="settings-divider" />

      {/* 2. 流水线行为与导出格式 */}
      <div className="settings-section-title">02 / 自动化流水线与字幕导出格式</div>
      <div className="form-row">
        <div className="form-group">
          <label className="form-label">导出字幕格式</label>
          <select
            className="form-input"
            value={cfg.export_mode || 'zh_only'}
            onChange={(e) => onChangeCfg({ export_mode: e.target.value as YiMuConfig['export_mode'] })}
          >
            <option value="zh_only">纯中文字幕（推荐）</option>
            <option value="target_on_top">中上日下（双语）</option>
            <option value="source_on_top">日上中下（双语）</option>
          </select>
        </div>
        <div className="form-group">
          <label className="form-label">短句合并最大字数：{cfg.merge_max_chars ?? 4}</label>
          <input
            type="range"
            min="2"
            max="30"
            step="1"
            value={cfg.merge_max_chars ?? 4}
            onChange={(e) => onChangeCfg({ merge_max_chars: parseInt(e.target.value) })}
            style={{ width: '100%', accentColor: 'var(--candao-pink)' }}
          />
        </div>
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, marginBottom: 12 }}>
        <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontSize: 13 }}>
          <input
            type="checkbox"
            checked={cfg.merge_enabled !== false}
            onChange={(e) => onChangeCfg({ merge_enabled: e.target.checked })}
            style={{ accentColor: 'var(--candao-pink)' }}
          />
          <span>自动合并极短碎片字幕</span>
        </label>
        <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontSize: 13 }}>
          <input
            type="checkbox"
            checked={Boolean(cfg.enable_auto_asr_correction)}
            onChange={(e) => onChangeCfg({ enable_auto_asr_correction: e.target.checked })}
            style={{ accentColor: 'var(--candao-pink)' }}
          />
          <span>翻译前额外执行一轮 AI 语音误识别自动纠错</span>
        </label>
      </div>

      <div className="settings-divider" />

      {/* 3. 翻译模型 */}
      <div className="settings-section-title">03 / 翻译模型</div>
      <div className="form-row">
        <div className="form-group">
          <label className="form-label">服务供应商</label>
          <div style={{ display: 'flex', gap: 6 }}>
            <select
              className="form-input"
              value={transPreset}
              onChange={(e) => {
                const v = e.target.value
                setTransPreset(v)
                if (v === 'ollama' && ollamaModels.length === 0 && !probing) onProbe()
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
            <button className="btn-succubus btn-succubus-secondary" onClick={() => applyPreset('translation', transPreset)}>
              套用配置
            </button>
          </div>
        </div>
        <div className="form-group">
          <label className="form-label">模型名称</label>
          <div style={{ display: 'flex', gap: 6 }}>
            <input
              className="form-input"
              value={cfg.translation_model || ''}
              onChange={(e) => onChangeCfg({ translation_model: e.target.value })}
              style={{ flex: 1 }}
            />
            {transPreset && (
              <select
                className="form-input"
                style={{ maxWidth: 210 }}
                value=""
                onChange={(e) => {
                  if (e.target.value) onChangeCfg({ translation_model: e.target.value })
                }}
              >
                <option value="">
                  {transPreset === 'ollama'
                    ? ollamaModels.length > 0
                      ? '选择本机模型...'
                      : probing
                        ? '扫描中...'
                        : '未检测到本机模型'
                    : `选择 ${PROVIDER_PRESETS[transPreset]?.label} 模型...`}
                </option>
                {getModelChoices(transPreset).map((m) => (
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
            value={cfg.translation_base_url || ''}
            onChange={(e) => onChangeCfg({ translation_base_url: e.target.value })}
          />
        </div>
        <div className="form-group">
          <label className="form-label">API Key</label>
          <div style={{ position: 'relative' }}>
            <input
              type={showTransKey ? 'text' : 'password'}
              className="form-input"
              style={{ paddingRight: 36 }}
              value={cfg.translation_api_key || ''}
              onChange={(e) => onChangeCfg({ translation_api_key: e.target.value })}
            />
            <button
              type="button"
              onClick={() => setShowTransKey((v) => !v)}
              title={showTransKey ? '隐藏 API Key' : '查看 API Key'}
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
              {showTransKey ? <EyeInvisibleOutlined /> : <EyeOutlined />}
            </button>
          </div>
        </div>
      </div>
      <details style={{ marginBottom: 12 }}>
        <summary style={{ cursor: 'pointer', fontSize: 12, color: '#6b7280' }}>翻译模型高级扩展 JSON</summary>
        <div className="form-row" style={{ paddingTop: 8 }}>
          <div className="form-group">
            <label className="form-label">Extra Headers (JSON)</label>
            <textarea
              className="form-input"
              rows={2}
              value={cfg.translation_extra_headers || '{}'}
              onChange={(e) => onChangeCfg({ translation_extra_headers: e.target.value })}
            />
          </div>
          <div className="form-group">
            <label className="form-label">Extra Body (JSON)</label>
            <textarea
              className="form-input"
              rows={2}
              value={cfg.translation_extra_body || '{}'}
              onChange={(e) => onChangeCfg({ translation_extra_body: e.target.value })}
            />
          </div>
        </div>
      </details>

      {/* 4. 分析模型 */}
      <div className="settings-section-title">04 / 分析模型（术语与称呼提取）</div>
      <div className="form-row">
        <div className="form-group">
          <label className="form-label">服务供应商</label>
          <div style={{ display: 'flex', gap: 6 }}>
            <select
              className="form-input"
              value={analysisPreset}
              onChange={(e) => {
                const v = e.target.value
                setAnalysisPreset(v)
                if (v === 'ollama' && ollamaModels.length === 0 && !probing) onProbe()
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
            <button className="btn-succubus btn-succubus-secondary" onClick={() => applyPreset('analysis', analysisPreset)}>
              套用配置
            </button>
          </div>
        </div>
        <div className="form-group">
          <label className="form-label">模型名称</label>
          <div style={{ display: 'flex', gap: 6 }}>
            <input
              className="form-input"
              value={cfg.analysis_model || ''}
              onChange={(e) => onChangeCfg({ analysis_model: e.target.value })}
              style={{ flex: 1 }}
            />
            {analysisPreset && (
              <select
                className="form-input"
                style={{ maxWidth: 210 }}
                value=""
                onChange={(e) => {
                  if (e.target.value) onChangeCfg({ analysis_model: e.target.value })
                }}
              >
                <option value="">
                  {analysisPreset === 'ollama'
                    ? ollamaModels.length > 0
                      ? '选择本机模型...'
                      : probing
                        ? '扫描中...'
                        : '未检测到本机模型'
                    : `选择 ${PROVIDER_PRESETS[analysisPreset]?.label} 模型...`}
                </option>
                {getModelChoices(analysisPreset).map((m) => (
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
            value={cfg.analysis_base_url || ''}
            onChange={(e) => onChangeCfg({ analysis_base_url: e.target.value })}
          />
        </div>
        <div className="form-group">
          <label className="form-label">API Key</label>
          <div style={{ position: 'relative' }}>
            <input
              type={showAnalysisKey ? 'text' : 'password'}
              className="form-input"
              style={{ paddingRight: 36 }}
              value={cfg.analysis_api_key || ''}
              onChange={(e) => onChangeCfg({ analysis_api_key: e.target.value })}
            />
            <button
              type="button"
              onClick={() => setShowAnalysisKey((v) => !v)}
              title={showAnalysisKey ? '隐藏 API Key' : '查看 API Key'}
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
              {showAnalysisKey ? <EyeInvisibleOutlined /> : <EyeOutlined />}
            </button>
          </div>
        </div>
      </div>
      <details style={{ marginBottom: 12 }}>
        <summary style={{ cursor: 'pointer', fontSize: 12, color: '#6b7280' }}>分析模型高级扩展 JSON</summary>
        <div className="form-row" style={{ paddingTop: 8 }}>
          <div className="form-group">
            <label className="form-label">Extra Headers (JSON)</label>
            <textarea
              className="form-input"
              rows={2}
              value={cfg.analysis_extra_headers || '{}'}
              onChange={(e) => onChangeCfg({ analysis_extra_headers: e.target.value })}
            />
          </div>
          <div className="form-group">
            <label className="form-label">Extra Body (JSON)</label>
            <textarea
              className="form-input"
              rows={2}
              value={cfg.analysis_extra_body || '{}'}
              onChange={(e) => onChangeCfg({ analysis_extra_body: e.target.value })}
            />
          </div>
        </div>
      </details>

      {/* 本地 Ollama 托管 */}
      <details open={isOllamaUsed} style={{ marginBottom: 12 }}>
        <summary style={{ cursor: 'pointer', fontSize: 13, fontWeight: 600, color: '#111827' }}>
          本地 Ollama 显存托管 & Sakura 模式
        </summary>
        <div style={{ paddingTop: 10 }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', marginBottom: 10, fontSize: 13 }}>
            <input
              type="checkbox"
              checked={cfg.ollama_auto_manage !== false}
              onChange={(e) => onChangeCfg({ ollama_auto_manage: e.target.checked })}
              style={{ accentColor: 'var(--candao-pink)' }}
            />
            <span>启用按需静默启停（翻译完自动关闭释放显存，避免与 WhisperJAV 抢显存）</span>
          </label>
          <div className="form-row">
            <div className="form-group">
              <label className="form-label">空闲自动回收 (秒)</label>
              <input
                type="number"
                className="form-input"
                min={10}
                max={600}
                value={cfg.ollama_idle_timeout ?? 60}
                onChange={(e) => onChangeCfg({ ollama_idle_timeout: parseInt(e.target.value) || 60 })}
              />
            </div>
            <div className="form-group">
              <label className="form-label">Sakura 专用模式</label>
              <select
                className="form-input"
                value={cfg.sakura_mode || 'auto'}
                onChange={(e) => onChangeCfg({ sakura_mode: e.target.value as YiMuConfig['sakura_mode'] })}
              >
                <option value="auto">自动识别</option>
                <option value="on">强制开启</option>
                <option value="off">关闭</option>
              </select>
            </div>
            <div className="form-group">
              <label className="form-label">ollama.exe 路径</label>
              <input
                className="form-input"
                value={cfg.ollama_exe || ''}
                onChange={(e) => onChangeCfg({ ollama_exe: e.target.value })}
                placeholder="留空自动探测"
              />
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 4 }}>
            <button className="btn-succubus btn-succubus-secondary" onClick={onProbe} disabled={probing}>
              {probing ? '扫描中...' : <><ReloadOutlined /> 刷新本机 Ollama 模型</>}
            </button>
            <span style={{ fontSize: 12, color: '#6b7280' }}>
              {ollamaModels.length > 0
                ? `已发现 ${ollamaModels.length} 个本机模型：${ollamaModels.map((m) => m.name).join('、')}`
                : '点击扫描本机已下载的 Ollama 模型'}
            </span>
          </div>
        </div>
      </details>

      <div className="settings-divider" />

      {/* 5. 翻译批次与质量参数 */}
      <div className="settings-section-title">05 / 批次、上下文与质量检测参数</div>
      <div className="form-row">
        <div className="form-group">
          <label className="form-label">目标语言</label>
          <select
            className="form-input"
            value={cfg.target_language || 'zh-Hans'}
            onChange={(e) => onChangeCfg({ target_language: e.target.value })}
          >
            {TARGET_LANGUAGE_OPTIONS.map((opt) => (
              <option key={opt.code} value={opt.code}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>
        <div className="form-group">
          <label className="form-label">每批条数</label>
          <input
            type="number"
            className="form-input"
            min={5}
            max={200}
            value={cfg.batch_size ?? 20}
            onChange={(e) => onChangeCfg({ batch_size: parseInt(e.target.value) || 20 })}
          />
        </div>
        <div className="form-group">
          <label className="form-label">并行批次数</label>
          <input
            type="number"
            className="form-input"
            min={1}
            max={10}
            value={cfg.parallel_batches ?? 1}
            onChange={(e) => onChangeCfg({ parallel_batches: parseInt(e.target.value) || 1 })}
          />
        </div>
        <div className="form-group">
          <label className="form-label">滑动上下文</label>
          <input
            type="number"
            className="form-input"
            min={0}
            max={15}
            value={cfg.context_window ?? 5}
            onChange={(e) => onChangeCfg({ context_window: parseInt(e.target.value) || 5 })}
          />
        </div>
      </div>
      <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', marginBottom: 14, fontSize: 13 }}>
        <input
          type="checkbox"
          checked={cfg.enable_content_analysis !== false}
          onChange={(e) => onChangeCfg({ enable_content_analysis: e.target.checked })}
          style={{ accentColor: 'var(--candao-pink)' }}
        />
        <span>翻译前自动提取人物称呼与术语表（自动结合喰导刮削到的标题、女优和简介）</span>
      </label>

      <details style={{ marginBottom: 14 }}>
        <summary style={{ cursor: 'pointer', fontSize: 12, color: '#6b7280' }}>
          质量检测与去重阈值（高级）
        </summary>
        <div className="form-row" style={{ paddingTop: 10 }}>
          <div className="form-group">
            <label className="form-label">译文最少字符数</label>
            <input
              type="number"
              className="form-input"
              min={1}
              max={50}
              value={cfg.min_chinese_chars ?? 5}
              onChange={(e) => onChangeCfg({ min_chinese_chars: parseInt(e.target.value) || 5 })}
            />
          </div>
          <div className="form-group">
            <label className="form-label">最短持续时间 (秒)</label>
            <input
              type="number"
              className="form-input"
              min={0.1}
              max={10}
              step={0.1}
              value={cfg.min_duration ?? 0.5}
              onChange={(e) => onChangeCfg({ min_duration: parseFloat(e.target.value) || 0.5 })}
            />
          </div>
          <div className="form-group">
            <label className="form-label">重复前缀去重最小重叠字数</label>
            <input
              type="number"
              className="form-input"
              min={2}
              max={50}
              value={cfg.dedup_min_overlap ?? 8}
              onChange={(e) => onChangeCfg({ dedup_min_overlap: parseInt(e.target.value) || 8 })}
            />
          </div>
        </div>
      </details>

      {/* 6. 个人习惯词表 */}
      <div className="settings-section-title">06 / 个人习惯词表</div>
      <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
        <input
          className="form-input"
          placeholder="原文（如 イク）"
          value={glossarySrc}
          onChange={(e) => setGlossarySrc(e.target.value)}
          style={{ flex: 1 }}
        />
        <span style={{ alignSelf: 'center', color: '#6b7280' }}>→</span>
        <input
          className="form-input"
          placeholder="译文（如 要去了）"
          value={glossaryTgt}
          onChange={(e) => setGlossaryTgt(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              handleAddGlossary()
            }
          }}
          style={{ flex: 1 }}
        />
        <button className="btn-succubus btn-succubus-secondary" onClick={handleAddGlossary}>
          + 添加
        </button>
      </div>
      {glossaryItems.length > 0 ? (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 14 }}>
          {glossaryItems.map((it) => (
            <span
              key={it.src}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '3px 10px',
                borderRadius: 6,
                fontSize: 12,
                background: 'rgba(255,143,177,0.12)',
                border: '1px solid rgba(255,143,177,0.25)'
              }}
            >
              <span>
                {it.src} → {it.tgt}
              </span>
              <button
                onClick={() => handleRemoveGlossary(it.src)}
                style={{ border: 'none', background: 'transparent', color: '#6b7280', cursor: 'pointer', padding: 0 }}
              >
                ✕
              </button>
            </span>
          ))}
        </div>
      ) : (
        <div style={{ fontSize: 12, color: '#6b7280', marginBottom: 14 }}>暂无自定义词条</div>
      )}

      {/* 7. 提示词 */}
      <div className="settings-section-title">07 / 翻译风格提示词</div>
      <div className="form-group">
        <label className="form-label">翻译提示词</label>
        <textarea
          className="form-input"
          rows={6}
          style={{ fontFamily: 'inherit', lineHeight: 1.5 }}
          value={cfg.translation_prompt || ''}
          onChange={(e) => onChangeCfg({ translation_prompt: e.target.value })}
        />
      </div>
      <details>
        <summary style={{ cursor: 'pointer', fontSize: 12, color: '#6b7280' }}>ASR 语音纠错提示词</summary>
        <div className="form-group" style={{ paddingTop: 8 }}>
          <textarea
            className="form-input"
            rows={4}
            value={cfg.default_prompt || ''}
            onChange={(e) => onChangeCfg({ default_prompt: e.target.value })}
          />
        </div>
      </details>
    </div>
  )
}
