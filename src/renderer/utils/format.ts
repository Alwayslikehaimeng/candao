/**
 * 安全将本地文件路径转为 file:// URL（完整转义 #、?、%、空格与非 ASCII 字符，null/空值返回空串）
 */
export function toFileUrl(localPath: string | null | undefined): string {
  if (!localPath) return ''
  const trimmed = String(localPath).trim()
  if (!trimmed) return ''
  if (/^https?:\/\//i.test(trimmed)) return trimmed
  if (/^file:\/\//i.test(trimmed)) return trimmed

  const normalized = trimmed.replace(/\\/g, '/')
  // Windows 盘符路径（如 C:/foo/#bar/a?b.jpg）：保留盘符 C:，对后续每一路径段逐段 encodeURIComponent
  const driveMatch = /^([a-zA-Z]:)\/(.*)$/.exec(normalized)
  if (driveMatch) {
    const encodedRest = driveMatch[2]
      .split('/')
      .map((seg) => encodeURIComponent(seg))
      .join('/')
    return `file:///${driveMatch[1]}/${encodedRest}`
  }

  const encoded = normalized
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/')
  return normalized.startsWith('/') ? `file://${encoded}` : `file:///${encoded}`
}

/** 统一时长格式化（秒 -> HH:MM:SS 或 MM:SS） */
export function formatDuration(seconds: number | null | undefined): string {
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return ''
  const total = Math.floor(seconds)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
  }
  return `${m}:${String(s).padStart(2, '0')}`
}

/** 统一键盘事件转 Electron Accelerator 快捷键字符串 */
export function keyEventToAccelerator(e: KeyboardEvent): string | null {
  const mods: string[] = []
  if (e.ctrlKey) mods.push('CommandOrControl')
  if (e.altKey) mods.push('Alt')
  if (e.shiftKey) mods.push('Shift')
  if (e.metaKey) mods.push('Super')

  const code = e.code
  const key = e.key
  if (['Control', 'Alt', 'Shift', 'Meta', 'OS'].includes(key)) return null

  let mainKey = ''
  if (/^Key[A-Z]$/.test(code)) mainKey = code.slice(3)
  else if (/^Digit[0-9]$/.test(code)) mainKey = code.slice(5)
  else if (/^F([1-9]|1[0-2])$/.test(code)) mainKey = code
  else if (code === 'Space') mainKey = 'Space'
  else if (code === 'Backquote') mainKey = '`'
  else if (code === 'Minus') mainKey = '-'
  else if (code === 'Equal') mainKey = '='
  else if (code === 'BracketLeft') mainKey = '['
  else if (code === 'BracketRight') mainKey = ']'
  else if (code === 'Backslash') mainKey = '\\'
  else if (code === 'Semicolon') mainKey = ';'
  else if (code === 'Quote') mainKey = "'"
  else if (code === 'Comma') mainKey = ','
  else if (code === 'Period') mainKey = '.'
  else if (code === 'Slash') mainKey = '/'
  else if (code === 'Tab') mainKey = 'Tab'
  else if (code === 'Backspace') mainKey = 'Backspace'
  else if (code === 'Delete') mainKey = 'Delete'
  else if (code === 'Insert') mainKey = 'Insert'
  else if (code === 'Home') mainKey = 'Home'
  else if (code === 'End') mainKey = 'End'
  else if (code === 'PageUp') mainKey = 'PageUp'
  else if (code === 'PageDown') mainKey = 'PageDown'
  else if (code.startsWith('Arrow')) mainKey = code.slice(5)
  else if (key && key.length === 1) mainKey = key.toUpperCase()

  if (!mainKey) return null
  if (mods.length === 0 && !/^F([1-9]|1[0-2])$/.test(mainKey)) return null
  return [...mods, mainKey].join('+')
}

/** 异步请求代数守卫（C-INV-3：晚到的旧异步响应绝不覆盖最新状态） */
export interface RequestGuard {
  next(): number
  isLatest(token: number): boolean
  invalidate(): void
}

export function createRequestGuard(): RequestGuard {
  let seq = 0
  return {
    next: () => ++seq,
    isLatest: (token: number) => token === seq,
    invalidate: () => {
      seq++
    }
  }
}

export interface AiProviderPreset {
  id: string
  name: string
  baseUrl: string
  defaultModel: string
  needsKey: boolean
}

export const AI_PROVIDER_PRESETS: AiProviderPreset[] = [
  { id: 'ollama', name: '本地 Ollama (Sakura)', baseUrl: 'http://127.0.0.1:11434/v1', defaultModel: 'Sakura-14B-Qwen2.5-v1.0-GGUF:Q4_K_M', needsKey: false },
  { id: 'deepseek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', defaultModel: 'deepseek-chat', needsKey: true },
  { id: 'siliconflow', name: '硅基流动', baseUrl: 'https://api.siliconflow.cn/v1', defaultModel: 'Qwen/Qwen2.5-14B-Instruct', needsKey: true },
  { id: 'zhipu', name: '智谱 AI', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', defaultModel: 'glm-4-flash', needsKey: true },
  { id: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', defaultModel: 'gpt-4o-mini', needsKey: true },
  { id: 'custom', name: '自定义', baseUrl: '', defaultModel: '', needsKey: true }
]

export function detectAiProvider(baseUrl: string): string {
  const u = (baseUrl || '').toLowerCase()
  if (u.includes('11434') || u.includes('127.0.0.1') || u.includes('localhost')) return 'ollama'
  if (u.includes('deepseek')) return 'deepseek'
  if (u.includes('siliconflow')) return 'siliconflow'
  if (u.includes('bigmodel')) return 'zhipu'
  if (u.includes('openai.com')) return 'openai'
  return 'custom'
}
