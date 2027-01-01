import { extractExactCode, cleanNameForSearch, type ParsedCode } from '../workflow/subtitle-filter'
import { parseCode } from '../scanner/parser'
import type { QuickSearchItem, QuickSearchMatchType, QuickSearchResponse, VideoCategory } from '../../shared/types'

export interface SearchableVideoRecord {
  id: number
  code: string
  product_code?: string | null
  video_dmm_id?: string | null
  category: VideoCategory
  title: string | null
  cover_path: string | null
  file_path: string | null
  duration: number | null
  release_date: string | null
  rating: number | null
  is_encrypted?: boolean
  actors?: string[]
  tags?: string[]
}

export interface NormalizedSearchQuery {
  raw: string
  trimmed: string
  compact: string
  lower: string
  parsedCode: ParsedCode | null
  displayCode: string | null
  dmmCid: string | null
  pureFc2Num: number | null
  isUrl: boolean
}

const NON_CODE_PREFIXES = new Set([
  'HD', 'FHD', 'UHD', 'SD', 'HQ', 'CH', 'EP', 'PT', 'CD', 'NO', 'VR', 'AV',
  'MP', 'MK', 'TS', 'FPS', 'AVC', 'HEVC', 'AAC', 'X264', 'X265', 'H264', 'H265',
  'HTTP', 'HTTPS', 'WWW', 'HTML', 'PHP', 'COM', 'NET', 'ORG', 'VIP', 'TOP'
])

/** 去除所有非字母数字并转大写，便于忽略横杠/下划线/空格/大小写差异 */
export function compactToken(input: string | null | undefined): string {
  if (!input) return ''
  return String(input).toUpperCase().replace(/[^A-Z0-9]/g, '')
}

function formatStandardCode(prefix: string, num: number): string {
  if (prefix === 'FC2') {
    return `FC2-PPV-${num}`
  }
  const numStr = num < 1000 ? String(num).padStart(3, '0') : String(num)
  return `${prefix}-${numStr}`
}

/**
 * 扩展番号提取：在 extractExactCode 基础上兼容 DMM CID（含前导零 5~6 位数字、单数字前缀如 1ssis00049、h_123abc00056）、
 * FC2 文章页 URL、PPV-1234567 及无码格式（072015-925 / heyzo-1234 / n1234）。
 */
export function extractSearchCode(input: string): {
  parsed: ParsedCode | null
  displayCode: string | null
  dmmCid: string | null
  pureFc2Num: number | null
} {
  const trimmed = (input || '').trim()
  if (!trimmed) {
    return { parsed: null, displayCode: null, dmmCid: null, pureFc2Num: null }
  }

  let dmmCid: string | null = null

  // 1. FC2 文章页 URL：adult.contents.fc2.com/article/1234567/
  const fc2UrlMatch = trimmed.match(/fc2\.com\/article\/(\d{5,8})/i)
  if (fc2UrlMatch) {
    const num = parseInt(fc2UrlMatch[1], 10)
    return {
      parsed: { prefix: 'FC2', num, raw: `FC2-PPV-${fc2UrlMatch[1]}` },
      displayCode: `FC2-PPV-${fc2UrlMatch[1]}`,
      dmmCid: null,
      pureFc2Num: num
    }
  }

  // 2. DMM / FANZA URL 中的 id= 或 cid=
  const dmmParamMatch = trimmed.match(/(?:[?&]id=|\/cid=)([a-z0-9_]+)/i)
  if (dmmParamMatch) {
    dmmCid = dmmParamMatch[1].toLowerCase()
    const parsedFromCid = parseDmmCidToCode(dmmCid, true)
    if (parsedFromCid) {
      return {
        parsed: parsedFromCid,
        displayCode: formatStandardCode(parsedFromCid.prefix, parsedFromCid.num),
        dmmCid,
        pureFc2Num: null
      }
    }
  }

  // 3. 若是普通 URL（如 javbus.com/IPX-123），优先从路径末尾段提取，避免域名干扰
  let candidateText = trimmed
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const u = new URL(trimmed)
      const pathSegments = u.pathname.split('/').filter(Boolean)
      if (pathSegments.length > 0) {
        candidateText = decodeURIComponent(pathSegments[pathSegments.length - 1])
      }
    } catch {
      // 保持原文本
    }
  }

  // 4. FC2 / PPV 优先识别（避免 ppv12345 误走 DMM CID 解析）
  const ppvOnly = candidateText.toUpperCase().match(/(?<![A-Z0-9])(?:FC2[-_\s]*)?PPV[-_\s]*(\d{5,8})(?![0-9])/)
  if (ppvOnly) {
    const num = parseInt(ppvOnly[1], 10)
    return {
      parsed: { prefix: 'FC2', num, raw: `FC2-PPV-${ppvOnly[1]}` },
      displayCode: `FC2-PPV-${ppvOnly[1]}`,
      dmmCid,
      pureFc2Num: num
    }
  }

  // 5. 若本身像裸 DMM CID（如 1ssis00049、h_1234abc00056、ipx00123）
  if (/^[a-z0-9_]{5,24}$/i.test(trimmed)) {
    const parsedFromCid = parseDmmCidToCode(trimmed.toLowerCase(), false)
    if (parsedFromCid) {
      return {
        parsed: parsedFromCid,
        displayCode: formatStandardCode(parsedFromCid.prefix, parsedFromCid.num),
        dmmCid: trimmed.toLowerCase(),
        pureFc2Num: null
      }
    }
  }

  // 6. 优先复用经过质检的 extractExactCode（默认先过滤括号内杂讯；若番号本身写在方括号/圆括号内则展开括号兜底）
  const exact = extractExactCode(candidateText)
  if (exact) {
    return {
      parsed: exact,
      displayCode: formatStandardCode(exact.prefix, exact.num),
      dmmCid,
      pureFc2Num: exact.prefix === 'FC2' ? exact.num : null
    }
  }

  const unbracketed = candidateText
    .replace(/[\[\]【】()（）]/g, ' ')
    .replace(/[a-z0-9.-]+\.[a-z]{2,6}@/gi, ' ')
    .trim()
  if (unbracketed && unbracketed !== candidateText) {
    const exactInBrackets = extractExactCode(unbracketed)
    if (exactInBrackets) {
      return {
        parsed: exactInBrackets,
        displayCode: formatStandardCode(exactInBrackets.prefix, exactInBrackets.num),
        dmmCid,
        pureFc2Num: exactInBrackets.prefix === 'FC2' ? exactInBrackets.num : null
      }
    }
  }

  // 7. 支持 6 位数字带前导零写法（如 ipx-000123 / ipx000123）
  const cleaned = (cleanNameForSearch(candidateText) || unbracketed).toUpperCase()
  const longZeroMatch = cleaned.match(/(?<![A-Z0-9])((?:\d{2,3})?[A-Z]{2,6})[-_\s]?0+(\d{1,5})(?![0-9])/)
  if (longZeroMatch && !NON_CODE_PREFIXES.has(longZeroMatch[1])) {
    const prefix = longZeroMatch[1]
    const num = parseInt(longZeroMatch[2], 10)
    if (num > 0) {
      return {
        parsed: { prefix, num, raw: formatStandardCode(prefix, num) },
        displayCode: formatStandardCode(prefix, num),
        dmmCid,
        pureFc2Num: null
      }
    }
  }

  // 8. 兜底无码 / Caribbeancom（072015-925 / heyzo-1234 / n1234 等）
  const fallback = parseCode(candidateText)
  if (fallback) {
    return {
      parsed: null,
      displayCode: fallback.toUpperCase(),
      dmmCid,
      pureFc2Num: null
    }
  }

  // 9. 纯 5~8 位数字：常见于直接搜 FC2 编号
  if (/^\d{5,8}$/.test(trimmed)) {
    const num = parseInt(trimmed, 10)
    return {
      parsed: null,
      displayCode: null,
      dmmCid,
      pureFc2Num: num
    }
  }

  return { parsed: null, displayCode: null, dmmCid, pureFc2Num: null }
}

function parseDmmCidToCode(cid: string, fromUrl: boolean): ParsedCode | null {
  let s = cid.trim().toLowerCase()
  if (!s) return null
  // 去掉末尾 DMM 清晰度/重版后缀（仅在明确来自 URL 或带前导零 CID 时剥离，避免误伤普通编号）
  if (fromUrl || /[a-z]0+\d+(?:so|hhb|vr|r)$/i.test(s)) {
    s = s.replace(/(?:so|hhb|vr|r)$/i, '')
  }
  // 去掉 h_1234 厂商前缀
  s = s.replace(/^h_\d+/, '')

  // 1) 标准 2~3 位数字厂牌（如 200gana02345 / 300mium00888）
  const numBrand = s.match(/^(\d{2,3}[a-z]{2,6})0*(\d{1,5})$/i)
  if (numBrand) {
    const prefix = numBrand[1].toUpperCase()
    const num = parseInt(numBrand[2], 10)
    if (num > 0 && !NON_CODE_PREFIXES.has(prefix) && prefix !== 'PPV') {
      return { prefix, num, raw: formatStandardCode(prefix, num) }
    }
  }

  // 2) DMM 单数字厂商前缀（如 1ssis00049 / 1stars00123）或无数字前缀（ipx00123）
  const std = s.match(/^(?:[0-9])?([a-z]{2,6})0*(\d{1,5})$/i)
  if (std) {
    const prefix = std[1].toUpperCase()
    const num = parseInt(std[2], 10)
    if (num > 0 && !NON_CODE_PREFIXES.has(prefix) && prefix !== 'PPV') {
      return { prefix, num, raw: formatStandardCode(prefix, num) }
    }
  }

  return null
}

export function normalizeSearchQuery(rawQuery: string): NormalizedSearchQuery {
  const raw = rawQuery || ''
  const trimmed = raw.trim()
  const compact = compactToken(trimmed)
  const lower = trimmed.toLowerCase()
  const isUrl = /^https?:\/\//i.test(trimmed)
  const { parsed, displayCode, dmmCid, pureFc2Num } = extractSearchCode(trimmed)

  return {
    raw,
    trimmed,
    compact,
    lower,
    parsedCode: parsed,
    displayCode,
    dmmCid,
    pureFc2Num,
    isUrl
  }
}

function getRecordParsedCodes(record: SearchableVideoRecord): ParsedCode[] {
  const list: ParsedCode[] = []
  const candidates = [record.code, record.product_code]
  for (const text of candidates) {
    if (!text) continue
    const ext = extractSearchCode(text).parsed
    if (ext) list.push(ext)
  }
  return list
}

function evaluateRecordMatch(
  record: SearchableVideoRecord,
  q: NormalizedSearchQuery
): { matchType: QuickSearchMatchType; score: number } | null {
  const codeCompact = compactToken(record.code)
  const productCompact = compactToken(record.product_code)
  const dmmIdLower = (record.video_dmm_id || '').trim().toLowerCase()
  const displayCompact = compactToken(q.displayCode)

  // ===== Tier 1: 精确番号命中 =====
  // 1a. 结构化番号精确比对（{ prefix, num } 完全一致：自动兼容横杠、空格、大小写、前导零）
  if (q.parsedCode) {
    const recordCodes = getRecordParsedCodes(record)
    for (const rc of recordCodes) {
      if (rc.prefix === q.parsedCode.prefix && rc.num === q.parsedCode.num) {
        return { matchType: 'exact_code', score: 1000 }
      }
    }
  }

  // 1b. DMM CID 精确命中 video_dmm_id
  if (q.dmmCid && dmmIdLower && dmmIdLower === q.dmmCid) {
    return { matchType: 'exact_code', score: 990 }
  }

  // 1c. 去符号紧凑精确命中（覆盖 T28-123 / 072015-925 / N1234 / 自定义番号等）
  if (q.compact.length >= 3) {
    if (codeCompact === q.compact || (productCompact && productCompact === q.compact)) {
      return { matchType: 'exact_code', score: 980 }
    }
  }
  if (displayCompact.length >= 4) {
    if (codeCompact === displayCompact || (productCompact && productCompact === displayCompact)) {
      return { matchType: 'exact_code', score: 975 }
    }
  }

  // 1d. 纯 5~8 位数字精确命中 FC2 番号
  if (q.pureFc2Num !== null) {
    const recordCodes = getRecordParsedCodes(record)
    for (const rc of recordCodes) {
      if (rc.prefix === 'FC2' && rc.num === q.pureFc2Num) {
        return { matchType: 'exact_code', score: 970 }
      }
    }
  }

  // ===== Tier 2: 番号前缀命中（边输入边提示，但不标为“精确已有”） =====
  const prefixTarget = q.isUrl && displayCompact ? displayCompact : q.compact
  if (prefixTarget.length >= 2) {
    if (codeCompact.startsWith(prefixTarget) || (productCompact && productCompact.startsWith(prefixTarget))) {
      // 长度越接近越靠前
      const closeness = Math.max(0, 50 - Math.abs(codeCompact.length - prefixTarget.length))
      return { matchType: 'prefix_code', score: 700 + closeness }
    }
  }

  // 若输入了标准番号（如 SSNI-49），检查同厂牌号码前缀（如 SSNI-497）作为相似提示
  if (q.parsedCode) {
    const recordCodes = getRecordParsedCodes(record)
    const qNumStr = String(q.parsedCode.num)
    for (const rc of recordCodes) {
      if (rc.prefix === q.parsedCode.prefix && String(rc.num).startsWith(qNumStr)) {
        return { matchType: 'prefix_code', score: 660 }
      }
    }
  }

  // ===== Tier 3: 番号子串命中（如只记住了数字段 258 / 123456） =====
  if (prefixTarget.length >= 2) {
    if (codeCompact.includes(prefixTarget) || (productCompact && productCompact.includes(prefixTarget))) {
      return { matchType: 'partial_code', score: 500 }
    }
    const fileCompact = compactToken(record.file_path)
    if (prefixTarget.length >= 4 && fileCompact.includes(prefixTarget)) {
      return { matchType: 'partial_code', score: 450 }
    }
  }

  // ===== Tier 4: 标题 / 演员 / 标签模糊匹配（顺带支持，不抢占番号结果） =====
  if (!q.isUrl && q.lower.length >= 2) {
    const titleLower = (record.title || '').toLowerCase()
    if (titleLower.includes(q.lower)) {
      return { matchType: 'meta', score: 320 }
    }
    if (record.actors?.some((name) => name.toLowerCase().includes(q.lower))) {
      return { matchType: 'meta', score: 300 }
    }
    if (record.tags?.some((name) => name.toLowerCase().includes(q.lower))) {
      return { matchType: 'meta', score: 260 }
    }
  }

  return null
}

export function runQuickVideoSearch(
  records: SearchableVideoRecord[],
  rawQuery: string,
  limit = 15
): QuickSearchResponse {
  const q = normalizeSearchQuery(rawQuery)
  if (!q.trimmed) {
    return {
      query: '',
      parsedCode: null,
      hasExactMatch: false,
      totalMatches: 0,
      items: []
    }
  }

  const scored: { record: SearchableVideoRecord; matchType: QuickSearchMatchType; score: number }[] = []
  for (const record of records) {
    const match = evaluateRecordMatch(record, q)
    if (match) {
      scored.push({ record, ...match })
    }
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score
    return a.record.code.localeCompare(b.record.code)
  })

  const hasExactMatch = scored.some((s) => s.matchType === 'exact_code')
  const items: QuickSearchItem[] = scored.slice(0, Math.max(1, limit)).map((s) => ({
    id: s.record.id,
    code: s.record.code,
    category: s.record.category,
    title: s.record.title || '',
    cover_path: s.record.cover_path,
    duration: s.record.duration,
    release_date: s.record.release_date,
    rating: s.record.rating,
    is_encrypted: Boolean(s.record.is_encrypted),
    actors: s.record.actors || [],
    matchType: s.matchType
  }))

  return {
    query: q.trimmed,
    parsedCode: q.displayCode,
    hasExactMatch,
    totalMatches: scored.length,
    items
  }
}
