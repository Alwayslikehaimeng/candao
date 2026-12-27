import { httpPostJson, type HttpRequestOptions } from './http'
import { getActiveProxy } from './proxy'
import { acquireOllama } from './ollama-manager'
import { translateTagsSync, needsTranslation } from '../crawler/tag-dict'
import type { CrawlResult } from '../../shared/types'

export type AiPromptMode = 'auto' | 'sakura' | 'general'

// 默认指向本地 Ollama + Sakura-14B (Qwen3 v2.0beta1)
export const DEFAULT_AI_BASE = 'http://127.0.0.1:11434/v1'
export const DEFAULT_AI_MODEL = 'sakura-14b-qwen3-v2.0beta1:q4km'

let apiKey = ''
let apiBase = DEFAULT_AI_BASE
let modelName = DEFAULT_AI_MODEL
let promptMode: AiPromptMode = 'auto'
let aiUseProxy = false

export function setApiKey(key: string): void {
  apiKey = (key || '').trim()
}

export function setApiBase(base: string): void {
  const cleaned = (base || '').trim().replace(/\/chat\/completions\/?$/, '').replace(/\/+$/, '')
  apiBase = cleaned || DEFAULT_AI_BASE
}

export function getApiKey(): string {
  return apiKey
}

export function getApiBase(): string {
  return apiBase
}

export function setModel(model: string): void {
  modelName = (model || '').trim() || DEFAULT_AI_MODEL
}

export function getModel(): string {
  return modelName
}

export function setPromptMode(mode: AiPromptMode): void {
  promptMode = mode === 'sakura' || mode === 'general' ? mode : 'auto'
}

export function getPromptMode(): AiPromptMode {
  return promptMode
}

export function setAiUseProxy(useProxy: boolean): void {
  aiUseProxy = !!useProxy
}

export function getAiUseProxy(): boolean {
  return aiUseProxy
}

/** 判断是否为本地或内网地址（Ollama / LM Studio / llama.cpp 等） */
export function isLocalEndpoint(base: string): boolean {
  try {
    const u = new URL(base)
    const host = u.hostname.toLowerCase()
    return (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '0.0.0.0' ||
      host.startsWith('192.168.') ||
      host.startsWith('10.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    )
  } catch {
    return false
  }
}

/** 当前是否实际使用 Sakura 专用模式 */
export function isSakuraMode(): boolean {
  if (promptMode === 'sakura') return true
  if (promptMode === 'general') return false
  return /sakura/i.test(modelName)
}

/** 当前是否具备可调用的 AI 配置（本地 Ollama 无需填 API Key） */
export function isAiConfigured(): boolean {
  if (!apiBase || !modelName) return false
  if (isLocalEndpoint(apiBase)) return true
  return !!apiKey
}

function buildRequestConfig(timeoutMs: number): HttpRequestOptions {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${apiKey || 'ollama'}`
  }

  const config: HttpRequestOptions = {
    timeoutMs,
    headers,
    proxy: false
  }

  // 本地服务强制直连；远程服务仅在用户显式开启 aiUseProxy 时走代理（原生支持 HTTP + SOCKS5）
  if (!isLocalEndpoint(apiBase) && aiUseProxy) {
    const proxy = getActiveProxy()
    if (proxy) config.proxy = proxy
  }

  return config
}

/** 清理译文中的常见广告残留与多余空白（简介保留自然段落换行） */
function cleanTranslatedText(text: string, preserveNewlines = false): string {
  const cleaned = text
    .replace(/点击此处了解更多详情/g, '')
    .replace(/请点击此处/g, '')
    .replace(/详情请点击/g, '')
    .replace(/本产品.*?购买。?/g, '')
    .replace(/便利店.*?自提。?/g, '')

  if (preserveNewlines) {
    return cleaned
      .replace(/\r\n/g, '\n')
      .replace(/[ \t]+/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .split('\n')
      .map((line) => line.trim())
      .join('\n')
      .trim()
  }
  return cleaned.replace(/\s+/g, ' ').trim()
}

/** 从模型输出中健壮提取 JSON（兼容 Markdown 代码块与前后杂音） */
function extractJsonObject(raw: string): Record<string, any> | null {
  const trimmed = raw.trim()
  // 去掉 ```json ... ``` 或 ``` ... ```
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const candidate = fenceMatch ? fenceMatch[1].trim() : trimmed

  try {
    const parsed = JSON.parse(candidate)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
  } catch {}

  const start = candidate.indexOf('{')
  const end = candidate.lastIndexOf('}')
  if (start !== -1 && end > start) {
    try {
      const parsed = JSON.parse(candidate.slice(start, end + 1))
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
    } catch {}
  }

  return null
}

/** 判断是否为本地 Ollama 端点（默认端口 11434） */
function isLocalOllamaEndpoint(base: string): boolean {
  try {
    const u = new URL(base)
    const host = u.hostname.toLowerCase()
    const isLocal = host === 'localhost' || host === '127.0.0.1' || host === '::1'
    return isLocal && u.port === '11434'
  } catch {
    return false
  }
}

/** 去除模型可能夹带的 <think>...</think> 思考标签 */
function stripThinkBlocks(text: string): string {
  return text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim()
}

/** 底层 OpenAI 兼容 /chat/completions 调用（本地 Ollama 自动走原生 /api/chat + think:false 避免推理模型耗尽 token 返回空） */
async function callChatCompletion(
  messages: { role: 'system' | 'user'; content: string }[],
  options: {
    maxTokens: number
    temperature: number
    topP?: number
    frequencyPenalty?: number
    timeoutMs?: number
    retryOnLength?: boolean
  }
): Promise<string> {
  const timeoutMs = options.timeoutMs ?? (isLocalEndpoint(apiBase) ? 90000 : 45000)

  if (isLocalOllamaEndpoint(apiBase)) {
    try {
      const origin = new URL(apiBase).origin
      const ollamaOptions: Record<string, any> = {
        temperature: options.temperature,
        num_predict: options.maxTokens
      }
      if (options.topP !== undefined) ollamaOptions.top_p = options.topP
      const res = await httpPostJson(
        `${origin}/api/chat`,
        {
          model: modelName,
          messages,
          stream: false,
          think: false,
          options: ollamaOptions
        },
        buildRequestConfig(timeoutMs)
      )
      const content = stripThinkBlocks(String(res.data?.message?.content || ''))
      if (content) return content
    } catch (e: any) {
      console.warn('[AI翻译] Ollama /api/chat 调用回退至 /v1/chat/completions:', e?.message || e)
    }
  }

  const doPost = async (maxTokens: number) => {
    const body: Record<string, any> = {
      model: modelName,
      messages,
      max_tokens: maxTokens,
      temperature: options.temperature
    }
    if (options.topP !== undefined) body.top_p = options.topP
    if (options.frequencyPenalty !== undefined) body.frequency_penalty = options.frequencyPenalty

    const res = await httpPostJson(`${apiBase}/chat/completions`, body, buildRequestConfig(timeoutMs))
    const choice = res.data?.choices?.[0]
    const content: string = stripThinkBlocks(choice?.message?.content || '')
    return { content, finishReason: choice?.finish_reason as string | undefined }
  }

  let { content, finishReason } = await doPost(options.maxTokens)

  // 推理模型思考耗尽 max_tokens 时放大上限重试一次
  if (!content && finishReason === 'length' && options.retryOnLength) {
    console.log('[AI翻译] 思考耗尽 token，加大上限重试')
    const retried = await doPost(Math.max(options.maxTokens * 2, 3000))
    content = retried.content
  }

  if (!content) {
    throw new Error('模型返回内容为空')
  }
  return content
}

// ==================== Sakura-14B 专用翻译实现 ====================

const SAKURA_SYSTEM_PROMPT =
  '你是一个轻小说翻译模型，可以流畅通顺地以日本轻小说的风格将日文翻译成简体中文，并联系上下文正确使用人称代词，不擅自添加原文中没有的代词。'

// Sakura v1.0 官方动态术语表（仅当原文实际出现对应词条时才注入，避免无关词占用上下文）
const SAKURA_GLOSSARY: [string, string][] = [
  ['マジックミラー号', '魔镜巴士'],
  ['ラグジュTV', 'Luxury TV'],
  ['街角シロウトナンパ', '街头素人搭讪'],
  ['ナンパTV', '搭讪TV'],
  ['アヘ顔', '痴醉表情'],
  ['お潮', '潮吹'],
  ['潮吹き', '潮吹'],
  ['連続絶頂', '连续高潮'],
  ['中出し', '中出'],
  ['クンニ', '舔阴'],
  ['フェラチオ', '口交'],
  ['パイズリ', '乳交'],
  ['寝取られ', '被绿'],
  ['寝取り', '夺爱'],
  ['ハメ撮り', '自拍'],
  ['イク', '达到高潮']
]

function buildSakuraUserPrompt(text: string): string {
  const matched = SAKURA_GLOSSARY.filter(([src]) => text.includes(src))
  if (matched.length === 0) {
    return `将下面的日文文本翻译成中文：\n${text}`
  }
  const dictLines = matched.map(([src, dst]) => `${src}->${dst}`).join('\n')
  return `根据以下术语表（可以为空）：\n${dictLines}\n将下面的日文文本根据对应关系和备注翻译成中文：\n${text}`
}

function isSakuraV2Model(model: string): boolean {
  const m = (model || '').toLowerCase()
  return m.includes('sakura') && (m.includes('v2') || m.includes('qwen3'))
}

function buildSakuraMessages(userContent: string): { role: 'system' | 'user'; content: string }[] {
  // Sakura v2.0 (Qwen3) 官方 README 删除了 system prompt，仅保留 user/assistant 轮次
  if (isSakuraV2Model(modelName)) {
    return [{ role: 'user', content: userContent }]
  }
  return [
    { role: 'system', content: SAKURA_SYSTEM_PROMPT },
    { role: 'user', content: userContent }
  ]
}

async function sakuraTranslateText(text: string, maxTokens = 1024, preserveNewlines = false): Promise<string> {
  const result = await callChatCompletion(
    buildSakuraMessages(buildSakuraUserPrompt(text)),
    {
      maxTokens,
      temperature: 0.1,
      topP: 0.3,
      frequencyPenalty: 0.05,
      timeoutMs: isLocalEndpoint(apiBase) ? 120000 : 45000
    }
  )
  return cleanTranslatedText(result, preserveNewlines)
}

/** Sakura 批量逐行翻译短词（标签 / 系列 / 厂牌等），使用 Sakura 原生多行格式并校验行数 */
async function sakuraTranslateShortList(items: string[]): Promise<Record<string, string>> {
  const unique = Array.from(new Set(items.filter(Boolean)))
  if (unique.length === 0) return {}

  const map: Record<string, string> = {}

  // 使用 Sakura 原生多行翻译格式（比附加复杂格式指令更稳）
  try {
    const joined = unique.join('\n')
    const raw = await callChatCompletion(
      buildSakuraMessages(buildSakuraUserPrompt(joined)),
      {
        maxTokens: Math.min(1024, Math.max(256, unique.length * 40)),
        temperature: 0.1,
        topP: 0.3,
        frequencyPenalty: 0.05,
        timeoutMs: isLocalEndpoint(apiBase) ? 90000 : 45000
      }
    )

    const lines = raw
      .split(/\r?\n/)
      .map((l) => l.replace(/^\s*[-*•\d.、)\]]+\s*/, '').trim())
      .filter(Boolean)

    if (lines.length === unique.length) {
      unique.forEach((src, idx) => {
        map[src] = lines[idx] || src
      })
      return map
    }
    console.log(`[Sakura] 短词逐行翻译行数不一致（期望 ${unique.length}，实际 ${lines.length}），改为分批兜底`)
  } catch (e: any) {
    console.warn('[Sakura] 批量短词翻译失败:', e?.message || e)
  }

  // 行数不匹配时，仅对重要短词（最多 8 个）逐条保底，避免卡死
  for (const item of unique.slice(0, 8)) {
    try {
      const translated = await sakuraTranslateText(item, 128, false)
      if (translated) map[item] = translated.split(/\r?\n/)[0].trim()
    } catch {
      map[item] = item
    }
  }
  return map
}

// ==================== 通用大模型单次结构化 JSON 翻译 ====================

const GENERAL_JSON_SYSTEM_PROMPT = `你是一名专业的日语影视中文资源站编辑。
请将输入的 JSON 中的日文字段一次性翻译为自然流畅的简体中文，并严格输出同等结构的 JSON 对象。

翻译要求：
1. title（标题）：自然流畅、调整日语语序；保留演员名、番号、人数、时长、企划/场景/职业设定；删除纯宣传词（超豪華、超人気、話題作、永久保存版、BEST 等）；系列优先使用中文圈通用译名（如 マジックミラー号→魔镜巴士）。
2. description（简介）：忠实原文、客观自然、写完整中文句子而非关键词堆砌，保留自然段落换行；禁止网文腔、禁止自行扩写；不要把 イク 错译为射精（除非明确描述男性）；删除末尾便利店自提/点击详情等广告句。
3. series / label / video_type：译为简洁自然的中文专名或保留通用英文名，不要扩写成句子。
4. tags：输入是一个日文标签数组，请在输出中返回 "tags" 对象映射（key 为原日文标签，value 为简洁中文标签），每个输入标签都必须保留在映射中，不要漏掉。
5. 如果某个字段输入为空或无需翻译，请原样返回空字符串或原值。
6. 只输出合法 JSON，不要输出任何解释或 Markdown 标记。`

async function generalTranslateBundle(payload: {
  title?: string
  description?: string
  series?: string
  label?: string
  video_type?: string
  tags?: string[]
}): Promise<{
  title?: string
  description?: string
  series?: string
  label?: string
  video_type?: string
  tags?: Record<string, string>
}> {
  const raw = await callChatCompletion(
    [
      { role: 'system', content: GENERAL_JSON_SYSTEM_PROMPT },
      { role: 'user', content: JSON.stringify(payload) }
    ],
    {
      maxTokens: payload.description ? 1800 : 800,
      temperature: 0.25,
      retryOnLength: true
    }
  )

  const parsed = extractJsonObject(raw)
  if (!parsed) {
    throw new Error('模型未返回有效 JSON')
  }

  return {
    title: typeof parsed.title === 'string' ? cleanTranslatedText(parsed.title, false) : undefined,
    description: typeof parsed.description === 'string' ? cleanTranslatedText(parsed.description, true) : undefined,
    series: typeof parsed.series === 'string' ? parsed.series.trim() : undefined,
    label: typeof parsed.label === 'string' ? parsed.label.trim() : undefined,
    video_type: typeof parsed.video_type === 'string' ? parsed.video_type.trim() : undefined,
    tags: parsed.tags && typeof parsed.tags === 'object' && !Array.isArray(parsed.tags) ? parsed.tags : undefined
  }
}

// ==================== 统一后置翻译管线 ====================

/**
 * 统一翻译爬虫抓取结果：
 * 1. 标签先过本地词典（TAG_DICT），仅将未命中的日文标签交给 AI
 * 2. Sakura 模式：使用 Sakura 官方极简 Prompt 分别翻译标题、简介和未命中短词
 * 3. 通用 API 模式：单次结构化 JSON 请求一次翻完所有字段
 * 4. 失败时保留原文并记录明确错误，不静默崩溃
 */
export async function translateCrawlResult(raw: CrawlResult): Promise<CrawlResult> {
  // 1. 先用词典做确定性标签与类型清洗翻译（即使未配置 AI 也能翻掉大部分常见词）
  const dictTags = translateTagsSync(raw.tags || [], true)
  const rawVideoTypeList = (raw.video_type || '')
    .split(/[,、]/)
    .map((s) => s.trim())
    .filter(Boolean)
  const dictVideoTypeList = rawVideoTypeList.length > 0 ? translateTagsSync(rawVideoTypeList, true) : []
  const dictVideoType = dictVideoTypeList.length > 0 ? dictVideoTypeList.join(', ') : null

  const result: CrawlResult = {
    ...raw,
    tags: dictTags,
    video_type: dictVideoType
  }

  if (!isAiConfigured()) {
    console.log('[翻译管线] 未配置可用的 AI 地址或 Key，跳过 AI 翻译')
    return result
  }

  const needTitle = !!result.title && needsTranslation(result.title)
  const needDesc = !!result.description && needsTranslation(result.description)
  const needSeries = !!result.series && needsTranslation(result.series)
  const needLabel = !!result.label && needsTranslation(result.label)
  const untranslatedVideoTypes = dictVideoTypeList.filter((t) => needsTranslation(t))
  const needVideoType = untranslatedVideoTypes.length > 0
  const untranslatedTags = result.tags.filter((t) => needsTranslation(t))

  if (!needTitle && !needDesc && !needSeries && !needLabel && !needVideoType && untranslatedTags.length === 0) {
    return result
  }

  const sakura = isSakuraMode()
  console.log(
    `[翻译管线] 开始翻译 (${sakura ? 'Sakura模式' : '通用JSON模式'}) 模型=${modelName} 字段=[${[
      needTitle && '标题',
      needDesc && '简介',
      needSeries && '系列',
      needLabel && '厂牌',
      needVideoType && '类型',
      untranslatedTags.length > 0 && `标签(${untranslatedTags.length})`
    ]
      .filter(Boolean)
      .join(',')}]`
  )

  let releaseOllama = () => {}
  try {
    // 若使用本地 Ollama 且未启动，自动在后台静默拉起；结束后自动启动空闲关闭倒计时
    releaseOllama = await acquireOllama(apiBase, modelName)

    if (sakura) {
      // Sakura 顺序执行（本地单卡显存串行更稳，避免 Ollama 排队超时）
      if (needTitle) {
        result.title = await sakuraTranslateText(result.title, 256, false)
      }
      if (needDesc && result.description) {
        result.description = await sakuraTranslateText(result.description, 1500, true)
      }

      const shortList: string[] = Array.from(new Set([...untranslatedTags, ...untranslatedVideoTypes]))
      if (needSeries && result.series) shortList.push(result.series)
      if (needLabel && result.label) shortList.push(result.label)

      if (shortList.length > 0) {
        const translatedMap = await sakuraTranslateShortList(shortList)
        if (untranslatedTags.length > 0) {
          result.tags = Array.from(new Set(result.tags.map((t) => translatedMap[t] || t).filter(Boolean)))
        }
        if (needSeries && result.series && translatedMap[result.series]) {
          result.series = translatedMap[result.series]
        }
        if (needLabel && result.label && translatedMap[result.label]) {
          result.label = translatedMap[result.label]
        }
        if (needVideoType) {
          result.video_type = Array.from(
            new Set(dictVideoTypeList.map((t) => translatedMap[t] || t).filter(Boolean))
          ).join(', ')
        }
      }
    } else {
      // 通用大模型：1 次 JSON 请求全部翻完
      const bundleInput: Record<string, any> = {}
      if (needTitle) bundleInput.title = result.title
      if (needDesc && result.description) bundleInput.description = result.description
      if (needSeries && result.series) bundleInput.series = result.series
      if (needLabel && result.label) bundleInput.label = result.label
      const mergedShortTags = Array.from(new Set([...untranslatedTags, ...untranslatedVideoTypes]))
      if (mergedShortTags.length > 0) bundleInput.tags = mergedShortTags

      const translated = await generalTranslateBundle(bundleInput)
      if (translated.title) result.title = translated.title
      if (translated.description) result.description = translated.description
      if (translated.series) result.series = translated.series
      if (translated.label) result.label = translated.label
      if (translated.tags) {
        result.tags = Array.from(
          new Set(result.tags.map((t) => (translated.tags?.[t] || t).trim()).filter(Boolean))
        )
        if (needVideoType) {
          result.video_type = Array.from(
            new Set(dictVideoTypeList.map((t) => (translated.tags?.[t] || t).trim()).filter(Boolean))
          ).join(', ')
        }
      }
    }

    // 防止简介与标题重复
    if (result.description && result.title && result.description === result.title) {
      result.description = ''
    }

    console.log('[翻译管线] 完成:', result.title.substring(0, 45))
  } catch (e: any) {
    const status = e?.response?.status
    const detail = e?.response?.data ? JSON.stringify(e.response.data).substring(0, 180) : ''
    console.error('[翻译管线] 翻译失败（已保留原文）:', e?.message || e, status ? `HTTP ${status}` : '', detail)
    result.translation_warning = `翻译失败（已保留原文）：${e?.message || '未知错误'}`
  } finally {
    releaseOllama()
  }

  return result
}

/** 设置页「测试连通性」按钮调用 */
export async function testAiTranslation(override?: {
  apiKey?: string
  apiBase?: string
  modelName?: string
  promptMode?: AiPromptMode
  useProxy?: boolean
}): Promise<{ success: boolean; mode: 'sakura' | 'general'; translated?: string; latencyMs: number; error?: string }> {
  const prev = { apiKey, apiBase, modelName, promptMode, aiUseProxy }
  const start = Date.now()

  try {
    if (override?.apiKey !== undefined) setApiKey(override.apiKey)
    if (override?.apiBase !== undefined) setApiBase(override.apiBase)
    if (override?.modelName !== undefined) setModel(override.modelName)
    if (override?.promptMode !== undefined) setPromptMode(override.promptMode)
    if (override?.useProxy !== undefined) setAiUseProxy(override.useProxy)

    if (!isAiConfigured()) {
      return {
        success: false,
        mode: isSakuraMode() ? 'sakura' : 'general',
        latencyMs: Date.now() - start,
        error: '远程 API 需要填写 API Key（本地 Ollama 无需填 Key）'
      }
    }

    const sample = '夏の海辺で出会った美少女との特別な一日'
    const sakura = isSakuraMode()
    const releaseOllama = await acquireOllama(apiBase, modelName)
    let translated = ''
    try {
      translated = sakura
        ? await sakuraTranslateText(sample, 128, false)
        : (await generalTranslateBundle({ title: sample })).title || ''
    } finally {
      releaseOllama()
    }

    return {
      success: true,
      mode: sakura ? 'sakura' : 'general',
      translated,
      latencyMs: Date.now() - start
    }
  } catch (e: any) {
    const status = e?.response?.status
    const msg = e?.response?.data?.error?.message || e?.message || String(e)
    return {
      success: false,
      mode: isSakuraMode() ? 'sakura' : 'general',
      latencyMs: Date.now() - start,
      error: status ? `HTTP ${status}: ${msg}` : msg
    }
  } finally {
    apiKey = prev.apiKey
    apiBase = prev.apiBase
    modelName = prev.modelName
    promptMode = prev.promptMode
    aiUseProxy = prev.aiUseProxy
  }
}
