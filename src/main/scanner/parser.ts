import { extractExactCode } from '../workflow/subtitle-filter'

/**
 * 统一文件名番号解析器（复用经过五层质检锤炼的边界精确提取器，抗分辨率/域名/括号干扰）
 * 支持：
 * - 标准 AV（含数字前缀厂牌）：JUR-258, SSNI-001, ssni001 -> SSNI-001, 200GANA-1234
 * - FC2：FC2-PPV-1234567, FC2 - PPV - 123456 -> FC2-PPV-123456
 * - 无码：Caribbeancom (072015-925), 1pondo/heyzo/carib/n1234
 */
export function parseCode(filename: string): string | null {
  if (!filename) return null

  const exact = extractExactCode(filename)
  if (exact) {
    return exact.raw
  }

  // 兜底：无码 / Caribbeancom 格式
  const name = filename.replace(/\.[^.]+$/, '')

  const uncensoredMatch = name.match(/(?<![A-Za-z0-9])(carib|1pondo|heyzo|n)[-_]?(\d{4,8})(?![0-9])/i)
  if (uncensoredMatch) {
    const prefix = uncensoredMatch[1].toUpperCase()
    const num = uncensoredMatch[2]
    return prefix === 'N' ? `N${num}` : `${prefix}-${num}`
  }

  const caribMatch = name.match(/(?<!\d)(\d{6})[-_](\d{2,4})(?!\d)/)
  if (caribMatch) {
    return `${caribMatch[1]}-${caribMatch[2]}`
  }

  return null
}
