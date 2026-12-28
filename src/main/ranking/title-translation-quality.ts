export type TitleTranslationRejectReason = 'empty' | 'too-short' | 'kana-ratio'

export interface TitleTranslationAnalysis {
  usable: boolean
  reason: TitleTranslationRejectReason | null
  charCount: number
  kanaCount: number
  kanaRatio: number
}

const JAPANESE_KANA_RE = /[\u3040-\u309F\u30A0-\u30FF\u31F0-\u31FF\uFF66-\uFF9F]/
const MIN_TITLE_CHARS = 4
const MAX_KANA_RATIO = 0.3

export function containsJapaneseKana(text: string): boolean {
  return JAPANESE_KANA_RE.test(String(text || ''))
}

export function analyzeTitleTranslation(zhText: string): TitleTranslationAnalysis {
  const text = String(zhText || '').trim()
  const chars = Array.from(text)
  const charCount = chars.length
  const kanaCount = chars.reduce((count, ch) => count + (JAPANESE_KANA_RE.test(ch) ? 1 : 0), 0)
  const kanaRatio = charCount > 0 ? kanaCount / charCount : 0

  let reason: TitleTranslationRejectReason | null = null
  if (charCount === 0) reason = 'empty'
  else if (charCount < MIN_TITLE_CHARS) reason = 'too-short'
  else if (kanaRatio > MAX_KANA_RATIO) reason = 'kana-ratio'

  return {
    usable: reason === null,
    reason,
    charCount,
    kanaCount,
    kanaRatio
  }
}

export function isUsableTitleTranslation(zhText: string): boolean {
  return analyzeTitleTranslation(zhText).usable
}
