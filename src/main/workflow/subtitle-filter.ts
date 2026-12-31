import * as OpenCC from 'opencc-js/t2cn'

export interface ParsedCode {
  prefix: string
  num: number
  raw: string
}

export interface XunleiRawItem {
  cid: string
  url: string
  ext: 'srt' | 'ass'
  name: string
  durationSec: number | null
  languages: string[]
  matchType: 'cid' | 'name'
}

export interface SubtitleCue {
  startSec: number
  endSec: number
  text: string
}

export type FilterResult =
  | {
      ok: true
      score: number
      srtContent: string
      cueCount: number
      removedAdCount: number
      convertedTraditional: boolean
      durDiffSec: number | null
    }
  | {
      ok: false
      reason: string
    }

let tw2cnConverter: ((s: string) => string) | null = null
function getTw2Cn(): (s: string) => string {
  if (!tw2cnConverter) {
    tw2cnConverter = OpenCC.Converter({ from: 'tw', to: 'cn' })
  }
  return tw2cnConverter
}

const VIDEO_EXT_RE = /\.(mp4|mkv|avi|wmv|flv|webm|mov|ts|m2ts|rmvb|mpg|mpeg|m4v|vob|srt|ass|ssa)$/i
const QUALITY_TAG_RE = /(?:[_-](?:4k|2k|8k|2160p|1080p|720p|480p|360p|hd|fhd|uhd|sd|hq|60fps))+$/i
const LANG_SUFFIX_RE = /(?:[._-](?:chs|cht|zh[-_]?cn|zh[-_]?tw|zh[-_]?hk|zh|cn|tw|sc|tc|ch|c|uc|sub|subtitle|chi|zho))+$/i
const DOMAIN_PREFIX_RE = /^[a-z0-9.-]+\.[a-z]{2,6}@/i
const NON_CODE_PREFIXES = new Set([
  'HD', 'FHD', 'UHD', 'SD', 'HQ', 'CH', 'EP', 'PT', 'CD', 'NO', 'VR', 'AV', 'MP', 'MK', 'TS', 'FPS', 'AVC', 'HEVC', 'AAC', 'X264', 'X265', 'H264', 'H265'
])

// 高频日常简繁常用汉字集合（用于区分 GB18030 vs Big5 碰撞解码与拦截生僻字乱码）
const COMMON_CJK_SET = new Set(
  (
    '的一是不了人我在有他这为之大来以个中上们到说国和地也子时道出而要于就下得可你年生自会那后能对着事其里所去行过家十用发天如然作方成者多日都三小军二无同么经法当起与好看学进种将还分此心前面又定见只主没公从' +
    '把什好呢啊吧吗哦嗯呀哈嘿喂谁哪怎么这样那样别不要可以应该能够已经现在刚才马上立刻一起一直一定有点太很真真的非常特别其实所以因为但是如果虽然不过而且或者还是就是只有只要' +
    '来去回进出上下开关听看说问想觉得知道明白懂记得忘喜欢爱讨厌怕痛疼累困饿渴冷热快慢大小长短高低轻重多少早晚先后左右里外' +
    '我你他她它咱自己大家别人老师哥哥姐姐弟弟妹妹妈妈爸爸老公老婆主人大叔先生小姐宝贝亲爱朋友同学同事老板' +
    '手脚头脸眼嘴口耳鼻腰腿胸背身子身体衣服裤子裙子鞋头发声音气味表情眼神动作感觉舒服难受害羞紧张激动兴奋开心高兴快乐伤心难过生气害怕' +
    '这里那里里面外面上面下面前面后面旁边中间深一点轻一点慢一点快一点用力再多还要不要停停下来受不了不行了忍不住了太棒了好厉害好爽' +
    '這為來個們說國還後能對這事裡去過學進種將分見隻沒從麼樣別應該能夠已經現在剛才馬上立刻點真非常特別其實所以因為但是如果雖然不過而且還是隻有隻要' +
    '聽說問覺得知道懂記得愛討厭痛累餓熱快慢長短高低輕重早晚裡外咱們大家別人老師親愛朋友頭臉眼嘴身子身體衣服褲子裙子頭髮聲音氣味表情動作感覺難受害羞緊張激動興奮開心高興快樂傷心難過生氣害怕' +
    '這裡那裡裡面外面旁邊中間一點點用力還要停下來受不了不行了忍不住太棒厲害爽嗎呢吧呀啊哦嗯喔'
  ).split('')
)

function stripBrackets(s: string): string {
  let out = s
  const pairs: [string, string][] = [
    ['[', ']'],
    ['【', '】'],
    ['(', ')'],
    ['（', '）']
  ]
  for (const [a, b] of pairs) {
    let guard = 0
    while (guard++ < 30) {
      const i = out.indexOf(a)
      if (i < 0) break
      const j = out.indexOf(b, i + 1)
      if (j < 0) break
      out = out.slice(0, i) + ' ' + out.slice(j + b.length)
    }
  }
  return out
}

export function cleanNameForSearch(name: string): string {
  let s = (name || '').trim()
  s = s.replace(VIDEO_EXT_RE, '')
  s = stripBrackets(s)
  if (DOMAIN_PREFIX_RE.test(s)) {
    s = s.slice(s.indexOf('@') + 1)
  }
  s = s.replace(QUALITY_TAG_RE, '')
  s = s.replace(/[_\-.]+$/, '').replace(/\s+/g, ' ').trim()
  return s
}

/**
 * 精确边界番号提取：
 * - FC2-PPV-123456 / FC2-123456 → { prefix: 'FC2', num: 123456 }
 * - SSNI-049 / ssni49 → { prefix: 'SSNI', num: 49 }
 * - 200GANA-1234 / 300MIUM-888 → { prefix: '200GANA', num: 1234 }
 * 杜绝 SSNI-49 误匹配 SSNI-497，跳过 HD1080P 等分辨率干扰词。
 */
export function extractExactCode(text: string): ParsedCode | null {
  const cleaned = cleanNameForSearch(text).toUpperCase()
  if (!cleaned) return null

  // FC2 系列
  const fc2 = cleaned.match(/(?<![A-Z0-9])FC2(?:[-_\s]*PPV)?[-_\s]*(\d{5,8})(?![0-9])/)
  if (fc2) {
    const num = parseInt(fc2[1], 10)
    return { prefix: 'FC2', num, raw: `FC2-PPV-${fc2[1]}` }
  }

  // 标准字母-数字番号（支持可选 2~3 位数字开头厂牌如 200GANA-1234），跳过 HD1080P 等干扰词
  const re = /(?<![A-Z0-9])((?:\d{2,3})?[A-Z]{2,6})[-_\s]?(\d{2,5})(?![0-9])/g
  let m: RegExpExecArray | null
  while ((m = re.exec(cleaned)) !== null) {
    const prefix = m[1]
    const numStr = m[2]
    const afterChar = cleaned[m.index + m[0].length] || ''
    if (NON_CODE_PREFIXES.has(prefix)) continue
    // 排除紧跟 P/K 的分辨率（如 1080P / 2160P / 4K）
    if ((afterChar === 'P' || afterChar === 'K') && ['360', '480', '720', '1080', '1440', '2160', '4320'].includes(numStr)) {
      continue
    }
    const num = parseInt(numStr, 10)
    return { prefix, num, raw: `${prefix}-${numStr}` }
  }

  return null
}

export function codesMatch(a: ParsedCode | null, b: ParsedCode | null): boolean {
  if (!a || !b) return false
  return a.prefix === b.prefix && a.num === b.num
}

/**
 * 提取并归一化分卷/分段编号（如 CD1 / Part1 / -A / _1 → '1'，CD2 / -B → '2'）。
 * 先剥离末尾常见语言/画质后缀（.chs / .cht / -C / -ch 等），避免误判常规中字后缀，
 * 同时正确捕获 SSNI-497-A.chs.srt、SSNI-497-A-C.srt、SSNI-497CD1.srt 等变体。
 */
export function extractSplitPart(filename: string): string | null {
  let stem = (filename || '').trim()
  // 剥离扩展名、画质后缀和末尾语言后缀（反复剥离以应对 -A-C.chs.srt）
  let prev = ''
  while (stem !== prev) {
    prev = stem
    stem = stem.replace(VIDEO_EXT_RE, '').replace(QUALITY_TAG_RE, '').replace(LANG_SUFFIX_RE, '').trim()
  }
  if (!stem) return null

  const letterToNum: Record<string, string> = { A: '1', B: '2', C: '3', D: '4' }

  // 1. 显式分卷词（允许紧贴前数字如 SSNI-497CD1）
  const explicit = stem.match(/(?:^|[\s._\-[\]()]|\d)(?:cd|part|disk|disc|pt)[-_\s]*([1-9]|[a-d])(?:$|[\s._\-[\]()])/i)
  if (explicit) {
    const token = explicit[1].toUpperCase()
    return letterToNum[token] || token
  }

  // 2. 末尾单字母/单数字分卷：-A / _A / -B / _B / -1 / _1 / [A] / (B)
  const tail = stem.match(/(?:[-_\s]+([ABDEabde]|[1-4])|[\[(]([ABab]|[1-4])[\])])$/)
  if (tail) {
    const token = (tail[1] || tail[2]).toUpperCase()
    return letterToNum[token] || token
  }

  return null
}

export function hasSplitPartTag(filename: string): boolean {
  return extractSplitPart(filename) !== null
}

export interface PrefilterOptions {
  /** 允许进入声学自动对轴的最大时长差（秒）。未设置时保持严格 <= 1.0s 门槛 */
  allowSyncDiffSec?: number
}

export type PrefilterResult =
  | { ok: true; needsSync: boolean }
  | { ok: false; reason: string }

/**
 * 第 1~2A 层：元数据级初筛（身份防串台 + 分卷严格对应 + 时长门槛/可对轴放行）
 */
export function prefilterCandidate(
  item: XunleiRawItem,
  videoCode: string,
  videoFilename: string,
  videoDurationSec: number | null,
  options?: PrefilterOptions
): PrefilterResult {
  const targetCode = extractExactCode(videoCode) || extractExactCode(videoFilename)
  const subCode = extractExactCode(item.name)
  const allowSyncDiffSec = options?.allowSyncDiffSec && options.allowSyncDiffSec > 1.0 ? options.allowSyncDiffSec : 0

  // 第 1 层：身份校验
  if (item.matchType === 'cid') {
    // 物理 CID 命中，但若字幕文件名里明确带着不同的番号，说明有人挂错字幕，直接一票否决
    if (targetCode && subCode && !codesMatch(targetCode, subCode)) {
      return { ok: false, reason: `CID 候选番号冲突 (${subCode.raw} != ${targetCode.raw})` }
    }
  } else {
    // Name 命中必须严格番号一致
    if (!targetCode || !subCode || !codesMatch(targetCode, subCode)) {
      return { ok: false, reason: `番号不匹配 (${item.name})` }
    }
  }

  // 分卷检查：本地与字幕的分卷编号必须严格一致（同为 null 或同为 '1'/'2'）
  const localPart = extractSplitPart(videoFilename)
  const subPart = extractSplitPart(item.name)
  if (localPart !== subPart) {
    return { ok: false, reason: `分卷不匹配 (本地=${localPart || '完整版'}, 字幕=${subPart || '完整版'})` }
  }

  // 第 2A 层：接口时长门槛
  if (item.matchType === 'name') {
    if (!videoDurationSec || videoDurationSec <= 0) {
      return { ok: false, reason: '缺少本地视频物理时长，拒绝盲匹配番号候选' }
    }
    if (!item.durationSec || item.durationSec <= 0) {
      if (allowSyncDiffSec > 0) {
        return { ok: true, needsSync: true }
      }
      return { ok: false, reason: '迅雷候选缺少时长元数据 (duration=0)' }
    }
    const diff = Math.abs(videoDurationSec - item.durationSec)
    if (diff > 1.0) {
      if (allowSyncDiffSec > 0 && diff <= allowSyncDiffSec) {
        return { ok: true, needsSync: true }
      }
      return {
        ok: false,
        reason: `时长差 ${diff.toFixed(2)}s > ${allowSyncDiffSec > 0 ? allowSyncDiffSec.toFixed(0) : '1.0'}s`
      }
    }
  } else {
    // CID 命中：若接口有返回时长，允许 2.0s 容差；若 duration=0 则放行到正文时间轴复核
    if (videoDurationSec && videoDurationSec > 0 && item.durationSec && item.durationSec > 0) {
      const diff = Math.abs(videoDurationSec - item.durationSec)
      if (diff > 2.0) {
        if (allowSyncDiffSec > 0 && diff <= allowSyncDiffSec) {
          return { ok: true, needsSync: true }
        }
        return { ok: false, reason: `CID 候选时长异常偏移 ${diff.toFixed(2)}s > 2.0s` }
      }
    }
  }

  return { ok: true, needsSync: false }
}

// ==================== 第 3A 层：严格编码解码与零乱码检查 ====================

function scoreDecodedChinese(text: string): { totalHan: number; commonRatio: number; puaCount: number; score: number } {
  let totalHan = 0
  let commonHan = 0
  let puaCount = 0
  for (const ch of text) {
    const code = ch.charCodeAt(0)
    if (code >= 0x4e00 && code <= 0x9fff) {
      totalHan++
      if (COMMON_CJK_SET.has(ch)) commonHan++
    } else if (code >= 0xe000 && code <= 0xf8ff) {
      puaCount++
    }
  }
  const commonRatio = totalHan > 0 ? commonHan / totalHan : 0
  // 常用字命中率越高越好，私有区乱码符重罚
  const score = commonRatio - puaCount * 0.05
  return { totalHan, commonRatio, puaCount, score }
}

function decodeStrictBuffer(
  buf: Buffer,
  langHints: string[] = []
): { ok: true; text: string; encoding: string } | { ok: false; reason: string } {
  if (!buf || buf.length === 0) {
    return { ok: false, reason: '字幕文件为空' }
  }

  let text: string | null = null
  let encoding = ''

  // UTF-16 BOM 检测
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    try {
      text = new TextDecoder('utf-16le', { fatal: true }).decode(buf.subarray(2))
      encoding = 'utf-16le'
    } catch {}
  } else if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    try {
      text = new TextDecoder('utf-16be', { fatal: true }).decode(buf.subarray(2))
      encoding = 'utf-16be'
    } catch {}
  } else {
    const start = buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf ? 3 : 0
    const slice = start > 0 ? buf.subarray(start) : buf
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(slice)
      encoding = 'utf-8'
    } catch {
      // UTF-8 失败时，同时尝试 gb18030 与 big5 并以常用汉字命中率+PUA惩罚择优（防止 Big5 被 GB18030 无损碰撞成生僻字乱码）
      const preferBig5 = langHints.some((l) => /繁|cht|big5|tw|hk/i.test(l))
      const candidates: Array<{ enc: string; text: string; score: number }> = []
      for (const enc of ['gb18030', 'big5']) {
        try {
          const decoded = new TextDecoder(enc, { fatal: true }).decode(slice)
          const st = scoreDecodedChinese(decoded)
          const bonus = enc === 'big5' && preferBig5 ? 0.05 : 0
          candidates.push({ enc, text: decoded, score: st.score + bonus })
        } catch {}
      }
      if (candidates.length > 0) {
        candidates.sort((a, b) => b.score - a.score)
        text = candidates[0].text
        encoding = candidates[0].enc
      }
    }
  }

  if (text === null) {
    return { ok: false, reason: '编码损坏，无法无损解码为 UTF-8/UTF-16/GB18030/Big5' }
  }

  // 零乱码检查
  if (text.includes('\uFFFD')) {
    return { ok: false, reason: '包含 Unicode 损坏替换符 (U+FFFD)' }
  }
  if (/[\x00-\x08\x0B\x0C\x0E-\x1F]/.test(text)) {
    return { ok: false, reason: '包含异常二进制控制字符' }
  }
  if (/锟斤拷|烫烫烫|[\u00C0-\u00FF]{4,}/.test(text)) {
    return { ok: false, reason: '检测到典型二次错码乱码特征' }
  }

  // PUA 私有区乱码符与非 UTF-8 生僻字碰撞乱码拦截
  const st = scoreDecodedChinese(text)
  if (st.puaCount >= 3 || (st.totalHan > 0 && st.puaCount / st.totalHan > 0.01)) {
    return { ok: false, reason: `包含 Unicode 私有区乱码字符（${st.puaCount} 处）` }
  }
  if (encoding !== 'utf-8' && st.totalHan >= 50 && st.commonRatio < 0.08) {
    return { ok: false, reason: `疑似错码生僻字乱码（常用汉字占比仅 ${Math.round(st.commonRatio * 100)}% < 8%）` }
  }

  return { ok: true, text: text.replace(/^\uFEFF/, ''), encoding }
}

// ==================== 第 2B 层：ASS / SRT 解析 ====================

const ASS_TIME_RE = /(\d+):(\d{1,2}):(\d{1,2})[.,](\d{1,3})/
const SRT_TIME_RE =
  /(\d{1,2}):(\d{2}):(\d{2})[.,](\d{1,3})\s*-->\s*(\d{1,2}):(\d{2}):(\d{2})[.,](\d{1,3})/

function parseTimeParts(h: string, m: string, s: string, frac: string): number {
  const ms = parseInt(frac.padEnd(3, '0').slice(0, 3), 10)
  return parseInt(h, 10) * 3600 + parseInt(m, 10) * 60 + parseInt(s, 10) + ms / 1000
}

function parseAssToCues(text: string): SubtitleCue[] {
  const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n')
  let inEvents = false
  let fields: string[] = []
  const cues: SubtitleCue[] = []

  for (const raw of lines) {
    const s = raw.trim()
    if (!inEvents) {
      if (s.toLowerCase().startsWith('[events]')) inEvents = true
      continue
    }
    if (!s) continue
    const low = s.toLowerCase()
    if (low.startsWith('format:')) {
      fields = s
        .slice(7)
        .split(',')
        .map((f) => f.trim().toLowerCase())
      continue
    }
    if (!low.startsWith('dialogue:')) continue

    const body = s.slice('dialogue:'.length).trim()
    const colCount = fields.length > 0 ? fields.length : 10
    const parts: string[] = []
    let remain = body
    for (let i = 0; i < colCount - 1; i++) {
      const comma = remain.indexOf(',')
      if (comma < 0) break
      parts.push(remain.slice(0, comma))
      remain = remain.slice(comma + 1)
    }
    parts.push(remain)

    const keys =
      fields.length > 0
        ? fields
        : ['layer', 'start', 'end', 'style', 'name', 'marginl', 'marginr', 'marginv', 'effect', 'text']
    const map: Record<string, string> = {}
    for (let i = 0; i < Math.min(keys.length, parts.length); i++) {
      map[keys[i]] = parts[i]
    }

    const mStart = (map.start || '').trim().match(ASS_TIME_RE)
    const mEnd = (map.end || '').trim().match(ASS_TIME_RE)
    if (!mStart || !mEnd) continue

    const startSec = parseTimeParts(mStart[1], mStart[2], mStart[3], mStart[4])
    const endSec = parseTimeParts(mEnd[1], mEnd[2], mEnd[3], mEnd[4])
    if (endSec <= startSec) continue

    let txt = map.text || ''
    // 矢量绘图指令行直接丢弃
    if (/\{[^}]*\\p[1-9]/.test(txt)) continue
    txt = txt
      .replace(/\{[^}]*\}/g, '')
      .replace(/\\N|\\n/g, '\n')
      .replace(/\\h/g, ' ')
      .replace(/[ \t]+/g, ' ')
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .join('\n')
    if (!txt) continue

    cues.push({ startSec, endSec, text: txt })
  }

  return cues.sort((a, b) => a.startSec - b.startSec)
}

function parseSrtToCues(text: string): SubtitleCue[] {
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  const blocks = normalized.split(/\n[ \t]*\n/)
  const cues: SubtitleCue[] = []

  for (const block of blocks) {
    const lines = block.split('\n')
    const ti = lines.findIndex((l) => l.includes('-->'))
    if (ti < 0) continue
    const m = lines[ti].match(SRT_TIME_RE)
    if (!m) continue

    const startSec = parseTimeParts(m[1], m[2], m[3], m[4])
    const endSec = parseTimeParts(m[5], m[6], m[7], m[8])
    if (endSec <= startSec) continue

    const body = lines
      .slice(ti + 1)
      .map((l) => l.replace(/<[^>]+>/g, '').trim())
      .filter(Boolean)
      .join('\n')
    if (!body) continue

    cues.push({ startSec, endSec, text: body })
  }

  return cues.sort((a, b) => a.startSec - b.startSec)
}

// ==================== 第 3B 层：广告行手术刀剥离 ====================

const AD_LINE_PATTERNS: RegExp[] = [
  /澳门.*(?:赌场|首家|线上|娱乐|银河|威尼斯|葡京)/i,
  /(?:威尼斯人|太阳城|新葡京|永利皇宫|真人荷官|在线发牌|性感荷官|博彩|裸聊|菠菜)/i,
  /(?:加微信|加QQ|QQ群|微信群|电报群|TG群|Telegram|联系客服|充值送|首存送)/i,
  /(?:论坛首发|社区首发|永久免费|最新地址|防走丢|回家地址|请记住域名|字幕由.*(?:压制|整理|提供|制作|出品))/i,
  /(?:https?:\/\/|www\.)[a-z0-9-]+(?:\.[a-z0-9-]+)+/i,
  /\b[a-z0-9-]{3,}\.(?:com|net|org|cc|tv|me|xyz|vip|top|club|pw|la|info|app|site|live|icu)\b/i
]

function isAdCue(text: string): boolean {
  return AD_LINE_PATTERNS.some((re) => re.test(text))
}

// ==================== 第 3C 层：双语剥离与中文纯度 ====================

function countCharTypes(text: string): { han: number; kana: number; hangul: number; cyrillic: number; nonSpace: number } {
  let han = 0
  let kana = 0
  let hangul = 0
  let cyrillic = 0
  let nonSpace = 0
  for (const ch of text) {
    const code = ch.charCodeAt(0)
    if (code <= 0x20) continue
    nonSpace++
    if (code >= 0x4e00 && code <= 0x9fff) han++
    else if (code >= 0x3040 && code <= 0x30ff) kana++
    else if (code >= 0xac00 && code <= 0xd7af) hangul++
    else if (code >= 0x0400 && code <= 0x04ff) cyrillic++
  }
  return { han, kana, hangul, cyrillic, nonSpace }
}

function stripJapaneseLinesInBilingualCue(text: string): string {
  const lines = text.split('\n')
  if (lines.length <= 1) return text
  const kept = lines.filter((line) => {
    const st = countCharTypes(line)
    const cjk = st.han + st.kana
    if (st.kana > 0 && cjk > 0 && st.kana / cjk > 0.3) {
      return false
    }
    return true
  })
  return kept.length > 0 ? kept.join('\n') : text
}

function formatSrtTimestamp(sec: number): string {
  const totalMs = Math.max(0, Math.round(sec * 1000))
  const h = Math.floor(totalMs / 3600000)
  const m = Math.floor((totalMs % 3600000) / 60000)
  const s = Math.floor((totalMs % 60000) / 1000)
  const ms = totalMs % 1000
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms).padStart(3, '0')}`
}

function formatCuesToSrt(cues: SubtitleCue[]): string {
  return cues
    .map((c, idx) => `${idx + 1}\n${formatSrtTimestamp(c.startSec)} --> ${formatSrtTimestamp(c.endSec)}\n${c.text}\n`)
    .join('\n')
}

function normalizeForRepeatCheck(text: string): string {
  return text.replace(/[\s\p{P}\p{S}]+/gu, '').toLowerCase()
}

/**
 * 第 2B ~ 5 层：正文解码、清洗、质检、繁转简与综合打分
 */
export function evaluateAndCleanSubtitle(
  rawBuffer: Buffer,
  item: XunleiRawItem,
  videoDurationSec: number | null,
  options?: PrefilterOptions
): FilterResult {
  const maxOverrunSec =
    options?.allowSyncDiffSec && options.allowSyncDiffSec > 2.0 ? options.allowSyncDiffSec : 2.0
  // 第 3A 层：严格解码与零乱码检查
  const decoded = decodeStrictBuffer(rawBuffer, item.languages)
  if (!decoded.ok) return decoded

  // 第 2B 层：解析结构化时间轴
  const parsedCues = item.ext === 'ass' ? parseAssToCues(decoded.text) : parseSrtToCues(decoded.text)
  if (parsedCues.length === 0) {
    return { ok: false, reason: '无法解析出有效字幕条目' }
  }

  // 第 3B 层：广告行手术刀剥离
  const originalCount = parsedCues.length
  let removedAdCount = 0
  const cleanCues: SubtitleCue[] = []
  for (const cue of parsedCues) {
    if (isAdCue(cue.text)) {
      removedAdCount++
      continue
    }
    const strippedText = stripJapaneseLinesInBilingualCue(cue.text)
    if (strippedText.trim()) {
      cleanCues.push({ ...cue, text: strippedText })
    }
  }

  if (removedAdCount > 15 || removedAdCount / originalCount > 0.15) {
    return { ok: false, reason: `重度广告刷屏污染（剔除 ${removedAdCount} 条）` }
  }
  if (cleanCues.length < 15) {
    return { ok: false, reason: `有效字幕条数过少（仅 ${cleanCues.length} 条）` }
  }

  // 第 2C~2D 层：末句越界（取全部条目最大 endSec）与 55% 覆盖率（取最后一条含汉字台词）
  let maxEndSec = 0
  let lastHanEndSec = 0
  for (const cue of cleanCues) {
    if (cue.endSec > maxEndSec) maxEndSec = cue.endSec
    if (/[\u4e00-\u9fff]/.test(cue.text) && cue.endSec > lastHanEndSec) {
      lastHanEndSec = cue.endSec
    }
  }
  if (videoDurationSec && videoDurationSec > 0) {
    if (maxEndSec > videoDurationSec + maxOverrunSec) {
      return {
        ok: false,
        reason: `存在越界时间轴（最大结束 ${maxEndSec.toFixed(1)}s > 视频 ${videoDurationSec.toFixed(1)}s + ${maxOverrunSec}s）`
      }
    }
    if (videoDurationSec >= 300 && lastHanEndSec < videoDurationSec * 0.55) {
      return {
        ok: false,
        reason: `疑似残缺半截字幕（有效中文台词仅覆盖至 ${Math.round((lastHanEndSec / videoDurationSec) * 100)}% < 55%）`
      }
    }
  }

  // 第 3C 层：真·中文纯度硬门槛
  let cuesWithHan = 0
  let totalHan = 0
  let totalKana = 0
  let totalHangul = 0
  let totalCyrillic = 0
  let totalNonSpace = 0

  for (const cue of cleanCues) {
    const st = countCharTypes(cue.text)
    if (st.han > 0) cuesWithHan++
    totalHan += st.han
    totalKana += st.kana
    totalHangul += st.hangul
    totalCyrillic += st.cyrillic
    totalNonSpace += st.nonSpace
  }

  if (cuesWithHan / cleanCues.length < 0.6) {
    return { ok: false, reason: `中文汉字行占比过低（${Math.round((cuesWithHan / cleanCues.length) * 100)}% < 60%）` }
  }
  const cjkTotal = totalHan + totalKana
  if (cjkTotal === 0 || totalKana / cjkTotal >= 0.08) {
    return { ok: false, reason: `疑似日文/半日文字幕（假名占比 ${cjkTotal > 0 ? Math.round((totalKana / cjkTotal) * 100) : 100}%）` }
  }
  if (totalNonSpace > 0 && (totalHangul + totalCyrillic) / totalNonSpace >= 0.02) {
    return { ok: false, reason: '包含过多韩文或西里尔外语字符' }
  }

  // 第 4A 层：拦截 Whisper 复读机幻觉与超长崩溃句
  let consecutiveSame = 1
  let prevNorm = ''
  const freqMap = new Map<string, number>()
  let ultraLongCount = 0

  for (const cue of cleanCues) {
    if (cue.text.length > 120) ultraLongCount++
    const norm = normalizeForRepeatCheck(cue.text)
    if (norm.length >= 2 && norm === prevNorm) {
      consecutiveSame++
      // 4 字及以上长句连复 4 条即判为 Whisper 复读幻觉；2~3 字短口语/语气词（如「是啊」「不要」「好爽」）允许自然连说，连复 >= 8 条才拦截
      const repeatLimit = norm.length >= 4 ? 4 : 8
      if (consecutiveSame >= repeatLimit) {
        return { ok: false, reason: `检测到 Whisper 连续复读幻觉（连续 ${consecutiveSame} 条「${cue.text.slice(0, 12)}」）` }
      }
    } else {
      consecutiveSame = 1
      prevNorm = norm
    }
    if (norm.length >= 4) {
      freqMap.set(norm, (freqMap.get(norm) || 0) + 1)
    }
  }
  if (ultraLongCount > 3) {
    return { ok: false, reason: `存在 ${ultraLongCount} 条超长未断句崩溃文本` }
  }
  for (const [phrase, cnt] of freqMap.entries()) {
    if (cnt / cleanCues.length > 0.12) {
      return { ok: false, reason: `检测到高频复读崩坏（短语「${phrase.slice(0, 10)}」占比超 12%）` }
    }
  }

  // 第 4B 层：拦截闪现轴、僵尸轴与时间轴重叠
  let flashCount = 0
  let zombieCount = 0
  let unclosedCount = 0
  let overlapCount = 0
  let goldenCount = 0

  let maxEndSoFar = -1
  for (let i = 0; i < cleanCues.length; i++) {
    const dur = cleanCues[i].endSec - cleanCues[i].startSec
    if (dur < 0.2) flashCount++
    if (dur > 20.0) zombieCount++
    if (dur > 60.0) unclosedCount++
    if (dur >= 0.8 && dur <= 5.5) goldenCount++
    if (i > 0 && cleanCues[i].startSec < maxEndSoFar - 0.5) {
      overlapCount++
    }
    if (cleanCues[i].endSec > maxEndSoFar) {
      maxEndSoFar = cleanCues[i].endSec
    }
  }

  if (flashCount / cleanCues.length > 0.1) {
    return { ok: false, reason: `闪现坏轴 (<0.2s) 占比过高（${Math.round((flashCount / cleanCues.length) * 100)}%）` }
  }
  if (zombieCount / cleanCues.length > 0.08 || unclosedCount > 2) {
    return { ok: false, reason: `僵尸长轴 (>20s) 异常（${zombieCount} 条，未闭合 ${unclosedCount} 条）` }
  }
  if (overlapCount / cleanCues.length > 0.15) {
    return { ok: false, reason: `时间轴重叠错乱占比过高（${Math.round((overlapCount / cleanCues.length) * 100)}%）` }
  }

  // 第 4C 层：有效台词密度下限
  if (videoDurationSec && videoDurationSec >= 600) {
    const cuesPerHour = cleanCues.length / (videoDurationSec / 3600)
    if (cuesPerHour < 35) {
      return { ok: false, reason: `台词密度过低（${cuesPerHour.toFixed(1)} 条/小时 < 35）` }
    }
  }

  // 第 5 层：自动字级繁转简 + 综合质量评分
  let changedHanCount = 0
  const conv = getTw2Cn()
  const simplifiedCues: SubtitleCue[] = cleanCues.map((cue) => {
    const converted = conv(cue.text)
    if (converted !== cue.text) {
      const len = Math.min(converted.length, cue.text.length)
      for (let i = 0; i < len; i++) {
        if (converted[i] !== cue.text[i]) changedHanCount++
      }
    }
    return { ...cue, text: converted }
  })

  const convertedTraditional = totalHan > 0 && changedHanCount / totalHan >= 0.02
  const durDiffSec =
    videoDurationSec && item.durationSec ? Math.abs(videoDurationSec - item.durationSec) : null

  let score = 0
  if (item.matchType === 'cid') score += 100
  if (durDiffSec !== null) score += Math.max(0, 10 - durDiffSec * 10)
  if (!convertedTraditional) score += 15
  score += (goldenCount / cleanCues.length) * 30

  // 10 等分时间桶覆盖均匀度
  const spanRef = videoDurationSec && videoDurationSec > 0 ? videoDurationSec : maxEndSec
  if (spanRef > 0) {
    const buckets = new Set<number>()
    for (const c of cleanCues) {
      const idx = Math.min(9, Math.max(0, Math.floor((c.startSec / spanRef) * 10)))
      buckets.add(idx)
    }
    score += buckets.size * 3
  }
  score -= removedAdCount * 2

  return {
    ok: true,
    score: Math.round(score * 100) / 100,
    srtContent: formatCuesToSrt(simplifiedCues),
    cueCount: simplifiedCues.length,
    removedAdCount,
    convertedTraditional,
    durDiffSec
  }
}
