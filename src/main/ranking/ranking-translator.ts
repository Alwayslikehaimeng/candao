import axios from 'axios'
import * as OpenCC from 'opencc-js'
import {
  getApiBase,
  getApiKey,
  getModel,
  isAiConfigured,
  isLocalEndpoint,
  getAiUseProxy
} from '../utils/ai-translate'
import { getActiveProxy } from '../utils/proxy'
import {
  saveRankingTranslations,
  type MissingTranslations,
  type TranslationKind
} from '../database/ranking-db'

const jpToCn = OpenCC.Converter({ from: 'jp', to: 'cn' })
const HIRAGANA_KATAKANA_RE = /[\u3040-\u309F\u30A0-\u30FF\uFF66-\uFF9F]/

type NotifyCallback = () => void

interface PendingItem {
  kind: TranslationKind
  sourceText: string
}

class RankingTranslator {
  private queue: PendingItem[] = []
  private queuedKeys = new Set<string>()
  private failedKeys = new Set<string>()
  private running = false
  private stopped = false
  private onTranslated: NotifyCallback | null = null

  setOnTranslated(cb: NotifyCallback): void {
    this.onTranslated = cb
  }

  stop(): void {
    this.stopped = true
    this.queue = []
    this.queuedKeys.clear()
  }

  /** 将缺失的译文条目加入后台异步补译队列（不阻塞 UI） */
  enqueueMissing(missing: MissingTranslations): void {
    if (this.stopped) return

    // 1. 纯汉字（不含假名）的演员名直接用 OpenCC 日文汉字转简体，瞬间落库不耗模型
    const instantEntries: { kind: TranslationKind; sourceText: string; zhText: string }[] = []
    const remainingActresses: string[] = []
    for (const name of missing.actresses) {
      if (!name) continue
      if (!HIRAGANA_KATAKANA_RE.test(name)) {
        const simplified = jpToCn(name).trim()
        if (simplified) {
          instantEntries.push({ kind: 'actress', sourceText: name, zhText: simplified })
          continue
        }
      }
      remainingActresses.push(name)
    }

    if (instantEntries.length > 0) {
      try {
        saveRankingTranslations(instantEntries)
        this.onTranslated?.()
      } catch {}
    }

    const pushItem = (kind: TranslationKind, sourceText: string) => {
      if (!sourceText) return
      const key = `${kind}:${sourceText}`
      if (this.queuedKeys.has(key) || this.failedKeys.has(key)) return
      this.queuedKeys.add(key)
      this.queue.push({ kind, sourceText })
    }

    // 优先补译演员与类型，再补译标题
    remainingActresses.forEach((t) => pushItem('actress', t))
    missing.genres.forEach((t) => pushItem('genre', t))
    missing.titles.forEach((t) => pushItem('title', t))

    if (this.queue.length > 0 && !this.running) {
      this.processQueue().catch((err) => {
        console.warn('[榜单翻译] 后台队列异常:', err?.message || err)
      })
    }
  }

  /** 探测当前翻译模型是否在线（本地 Ollama 未开启时静默跳过，不强行拉起） */
  private async isModelAvailable(): Promise<boolean> {
    if (!isAiConfigured()) return false
    const base = getApiBase()
    if (isLocalEndpoint(base)) {
      try {
        const origin = new URL(base).origin
        const res = await axios.get(`${origin}/api/tags`, { timeout: 1500, proxy: false })
        return res.status >= 200 && res.status < 300
      } catch {
        return false
      }
    }
    return true
  }

  private async callModel(systemPrompt: string, userPrompt: string, maxTokens = 256): Promise<string> {
    const base = getApiBase()
    const model = getModel()
    const key = getApiKey()
    const isLocal = isLocalEndpoint(base)

    const config: Record<string, any> = {
      timeout: isLocal ? 45000 : 30000,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key || 'ollama'}`
      }
    }
    if (!isLocal && getAiUseProxy()) {
      const proxy = getActiveProxy()
      if (proxy && proxy.protocol !== 'socks5') {
        config.proxy = { protocol: proxy.protocol, host: proxy.host, port: proxy.port }
      }
    } else {
      config.proxy = false
    }

    const messages = [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt }
    ]

    // 本地 Ollama 优先走 /api/chat 并关闭 think
    try {
      const u = new URL(base)
      if (isLocal && u.port === '11434') {
        const res = await axios.post(
          `${u.origin}/api/chat`,
          {
            model,
            messages,
            stream: false,
            think: false,
            options: { temperature: 0.1, num_predict: maxTokens }
          },
          config
        )
        const content = String(res.data?.message?.content || '')
          .replace(/<think>[\s\S]*?<\/think>/gi, '')
          .trim()
        if (content) return content
      }
    } catch {
      // 回退到 /chat/completions
    }

    const res = await axios.post(
      `${base}/chat/completions`,
      {
        model,
        messages,
        max_tokens: maxTokens,
        temperature: 0.1
      },
      config
    )
    return String(res.data?.choices?.[0]?.message?.content || '')
      .replace(/<think>[\s\S]*?<\/think>/gi, '')
      .trim()
  }

  private async translateOne(item: PendingItem): Promise<string | null> {
    if (item.kind === 'title') {
      const sys =
        '你是一个专业的日语影视标题翻译助手。请将日文作品标题翻译为自然流畅的简体中文，标题末尾的日本演员名请转为简体中文写法（假名名音译为常见中文汉字）。只输出译文，不要解释或加引号。'
      const raw = await this.callModel(sys, `将下面日文标题译为简体中文：\n${item.sourceText}`, 256)
      const cleaned = raw.split(/\r?\n/)[0].replace(/^["「『]+|["」』]+$/g, '').trim()
      return cleaned || null
    }

    if (item.kind === 'actress') {
      const sys =
        '你是日本女优人名中文化助手。将日文演员名转为简体中文：汉字部分转为简体中文，假名部分音译为自然常见的中文女性人名汉字（例如：瀬戸環奈→瀬户环奈、桐谷エマ→桐谷艾玛）。只输出中文人名本身，不要任何解释。'
      const raw = await this.callModel(sys, item.sourceText, 64)
      const cleaned = raw.split(/\r?\n/)[0].replace(/^["「『]+|["」』]+$/g, '').trim()
      return cleaned || null
    }

    // genre
    const sys =
      '你是日语影视类型标签翻译助手。请将日文类型名翻译为简洁的简体中文标签（2~8个字）。只输出译文，不要解释。'
    const raw = await this.callModel(sys, item.sourceText, 64)
    const cleaned = raw.split(/\r?\n/)[0].replace(/^["「『]+|["」』]+$/g, '').trim()
    return cleaned || null
  }

  private async processQueue(): Promise<void> {
    if (this.running || this.stopped) return
    this.running = true
    try {
      const online = await this.isModelAvailable()
      if (!online) {
        // 本地模型没开时静默跳过，清空当前排队（下次刷新榜单时若模型开了会再补）
        this.queue = []
        this.queuedKeys.clear()
        return
      }

      let batchCount = 0
      const pendingSave: { kind: TranslationKind; sourceText: string; zhText: string }[] = []

      while (this.queue.length > 0 && !this.stopped) {
        const item = this.queue.shift()!
        const key = `${item.kind}:${item.sourceText}`
        try {
          const zh = await this.translateOne(item)
          if (zh) {
            pendingSave.push({ kind: item.kind, sourceText: item.sourceText, zhText: zh })
            batchCount++
          } else {
            this.failedKeys.add(key)
          }
        } catch (err: any) {
          // 若连接被拒或超时，直接结束本轮，避免连续超时卡住
          const code = err?.code || ''
          if (code === 'ECONNREFUSED' || code === 'ECONNRESET') {
            this.queue = []
            this.queuedKeys.clear()
            break
          }
          this.failedKeys.add(key)
        } finally {
          this.queuedKeys.delete(key)
        }

        // 每 5 条落盘并通知 UI 刷新一次
        if (pendingSave.length >= 5) {
          saveRankingTranslations(pendingSave.splice(0, pendingSave.length))
          this.onTranslated?.()
        }

        // 单轮最多补译 30 条，避免长时间占满本地模型
        if (batchCount >= 30) break
      }

      if (pendingSave.length > 0) {
        saveRankingTranslations(pendingSave)
        this.onTranslated?.()
      }
    } finally {
      this.running = false
    }
  }
}

export const rankingTranslator = new RankingTranslator()
