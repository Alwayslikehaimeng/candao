import axios from 'axios'
import * as cheerio from 'cheerio'
import { resolveEffectiveProxy } from '../utils/proxy'
import { isAdOrCampaignTag } from './tag-dict'
import type { CrawlResult, ProxyConfig } from '../../shared/types'

function makeConfig(proxy?: { protocol: string; host: string; port: number }) {
  const config: any = {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
      'Accept-Language': 'ja-JP,ja;q=0.9',
      Cookie: 'age_check_done=1'
    },
    timeout: 30000
  }
  if (proxy && proxy.protocol !== 'socks5') {
    config.proxy = { protocol: proxy.protocol, host: proxy.host, port: proxy.port }
  }
  return config
}

/** 校验搜索结果链接的 cid 是否与目标番号匹配，避免抓到广告位/合集版 */
function scoreCidMatch(href: string, series: string, num: number): number {
  const cidMatch = href.match(/cid=([a-z0-9_]+)/i)
  if (!cidMatch) return 0
  const cid = cidMatch[1].toLowerCase()
  const seriesLower = series.toLowerCase()
  if (!cid.includes(seriesLower)) return 0

  const re = new RegExp(`(?:^|[^a-z])${seriesLower}0*(\\d+)([a-z]*)$`)
  const m = cid.match(re)
  if (!m) return 0
  if (parseInt(m[1], 10) !== num) return 0

  // 无后缀原版得分最高
  return m[2] ? 2 : 3
}

/**
 * 抓取 www.dmm.co.jp (FANZA) 详情页（纯原文数据，翻译由统一管线处理）
 */
export async function fetchFanza(code: string, userProxy?: ProxyConfig): Promise<CrawlResult> {
  console.log('[FANZA] 抓取:', code)
  const proxy = await resolveEffectiveProxy(userProxy)
  const config = makeConfig(proxy)

  const codeMatch = code.trim().match(/^([a-zA-Z]+)-?(\d+)$/)
  const codePrefix = codeMatch ? codeMatch[1].toUpperCase() : ''
  const num = codeMatch ? parseInt(codeMatch[2], 10) : NaN

  // 搜索
  const searchUrl = `https://www.dmm.co.jp/mono/dvd/-/search/=/searchstr=${encodeURIComponent(code)}/`
  let searchHtml = ''
  try {
    const res = await axios.get(searchUrl, config)
    searchHtml = res.data
  } catch (e: any) {
    throw new Error(`FANZA 搜索失败: ${e.message}`)
  }

  const $s = cheerio.load(searchHtml)
  let detailUrl = ''
  let firstDetailUrl = ''
  let bestScore = 0

  $s('a').each((_, el) => {
    const href = $s(el).attr('href') || ''
    if (!href.includes('cid=') || !href.includes('detail')) return

    const fullHref = href.startsWith('http') ? href : `https://www.dmm.co.jp${href}`
    if (!firstDetailUrl) firstDetailUrl = fullHref
    if (codePrefix && !Number.isNaN(num)) {
      const score = scoreCidMatch(fullHref, codePrefix, num)
      if (score > bestScore) {
        bestScore = score
        detailUrl = fullHref
      }
    } else if (!detailUrl) {
      detailUrl = fullHref
    }
  })

  if (!detailUrl && firstDetailUrl) {
    detailUrl = firstDetailUrl
  }

  if (!detailUrl) {
    const cid = code.replace('-', '').toLowerCase()
    detailUrl = `https://www.dmm.co.jp/mono/dvd/-/detail/=/cid=${cid}/`
  }

  console.log('[FANZA] 详情页:', detailUrl)

  let detailHtml: string
  try {
    const res = await axios.get(detailUrl, config)
    detailHtml = res.data
  } catch (e: any) {
    throw new Error(`FANZA 详情页失败: ${e.message}`)
  }

  const $ = cheerio.load(detailHtml)

  // === 标题 ===
  let title =
    $('h1#title').text().trim() ||
    $('meta[property="og:title"]').attr('content')?.replace(/\s*\|.*$/, '') ||
    ''
  title = title
    .replace(/\s*[\[【][^\]】]*(?:アウトレット|特売|Outlet|SALE|セール|限定|新作)[^\]】]*[\]】]/g, '')
    .replace(/\s*\[特卖场\]/g, '')
    .trim()

  if (!title) {
    throw new Error('FANZA 未找到标题（可能番号不存在或被年龄验证拦截）')
  }

  // === 封面 ===
  const coverUrl = $('meta[property="og:image"]').attr('content') || ''

  // === 示例图（全量合并 + 缩略图自动升级高清 jp- 大图 + 按编号排序） ===
  const detailCidMatch = detailUrl.match(/cid=([a-z0-9_]+)/i)
  const detailCid = detailCidMatch ? detailCidMatch[1].toLowerCase() : ''
  const sampleSet = new Set<string>()

  const addFanzaSample = (rawUrl: string) => {
    if (!rawUrl || !rawUrl.includes('dmm.co.jp') || rawUrl.includes('dummy') || rawUrl.includes('loading')) return
    const clean = rawUrl.split('?')[0]
    if (!clean.endsWith('.jpg')) return
    if (detailCid && !clean.toLowerCase().includes(detailCid)) return
    if (/jp-\d+\.jpg$/i.test(clean)) {
      sampleSet.add(clean)
    } else {
      const m = clean.match(/^(.*?)([a-z0-9_]+)-(\d+)\.jpg$/i)
      if (m && !m[2].toLowerCase().endsWith('jp')) {
        sampleSet.add(`${m[1]}${m[2]}jp-${m[3]}.jpg`)
      } else {
        sampleSet.add(clean)
      }
    }
  }

  $('[data-lazy]').each((_, el) => addFanzaSample($(el).attr('data-lazy') || ''))
  $('#sample-image-block img, a[href*="pics.dmm.co.jp"]').each((_, el) => {
    addFanzaSample($(el).attr('href') || $(el).attr('src') || $(el).attr('data-lazy') || '')
  })
  const htmlJpMatches = detailHtml.match(/https?:\/\/[^"'\s<>]+?jp-\d+\.jpg/gi) || []
  htmlJpMatches.forEach(addFanzaSample)

  // 如果静态解析图片太少，用隐藏浏览器补充
  if (sampleSet.size < 3) {
    try {
      const { fetchSampleImagesWithBrowser } = await import('./fanza-browser')
      const browserUrls = await fetchSampleImagesWithBrowser(detailUrl, proxy)
      browserUrls.forEach(addFanzaSample)
      console.log('[FANZA] 浏览器方式获取到', browserUrls.length, '张图片')
    } catch (e: any) {
      console.log('[FANZA] 浏览器方式失败:', e.message)
    }
  }

  const largeUrls = Array.from(sampleSet)
    .sort((a, b) => {
      const na = parseInt((a.match(/jp-(\d+)\.jpg$/i) || [])[1] || '0', 10)
      const nb = parseInt((b.match(/jp-(\d+)\.jpg$/i) || [])[1] || '0', 10)
      return na - nb
    })
    .slice(0, 30)

  // === 元数据 ===
  const getCellText = (label: string): string => {
    const cell = $('td').filter((_, el) => $(el).text().trim() === label)
    return cell.length ? cell.next('td').text().trim() : ''
  }

  const releaseDateRaw = getCellText('発売日：') || getCellText('配信開始日：')
  const releaseDateMatch = releaseDateRaw.match(/(\d{4}\/\d{2}\/\d{2})/)
  const releaseDate = releaseDateMatch ? releaseDateMatch[1].replace(/\//g, '-') : null

  const durationRaw = getCellText('収録時間：')
  const durationMatch = durationRaw.match(/(\d+)/)
  const duration = durationMatch ? parseInt(durationMatch[1], 10) * 60 : null

  const directorRaw = getCellText('監督：')
  const director = directorRaw && directorRaw !== '----' ? directorRaw : null

  const maker = getCellText('メーカー：') || null

  const seriesRaw = getCellText('シリーズ：') || getCellText('series：')
  const series = seriesRaw && seriesRaw !== '----' && seriesRaw !== 'なし' ? seriesRaw : null

  const labelRaw = getCellText('レーベル：')
  const label = labelRaw && labelRaw !== '----' ? labelRaw : null

  const productCodeRaw = getCellText('品番：') || getCellText('商品番号：')
  const productCode =
    productCodeRaw && productCodeRaw !== '----'
      ? productCodeRaw.replace(/^[0-9]+/, '').trim() || productCodeRaw.trim()
      : null

  // 演员
  const actors: string[] = []
  $('#performer a').each((_, a) => {
    const href = $(a).attr('href') || ''
    const name = $(a).text().trim()
    if (
      href.includes('actress') &&
      name &&
      name.length < 20 &&
      !name.includes('サンプル') &&
      !name.includes('すべて') &&
      !name.includes('表示') &&
      !actors.includes(name)
    ) {
      actors.push(name)
    }
  })

  // 标签（严格按单元格内 <a> 逐个提取，防止双词粘连，并过滤广告/活动标签）
  const genreCell = $('td')
    .filter((_, el) => $(el).text().trim() === 'ジャンル：')
    .next('td')
  const rawTags: string[] = []
  if (genreCell.length) {
    genreCell.find('a').each((_, a) => {
      const t = $(a).text().trim()
      if (t && !t.includes('#') && !rawTags.includes(t)) rawTags.push(t)
    })
  }
  if (rawTags.length === 0) {
    const genreRaw = getCellText('ジャンル：')
    genreRaw
      .split(/\s+/)
      .filter((t) => t.length > 0 && !t.includes('#'))
      .forEach((t) => {
        if (!rawTags.includes(t)) rawTags.push(t)
      })
  }
  const tags = rawTags.filter((t) => !isAdOrCampaignTag(t))

  // 类型：优先取「形式：」，否则取过滤活动广告后的首个有效标签
  const formatRaw = getCellText('形式：')
  const formatVal = formatRaw && formatRaw !== '----' ? formatRaw.split(/\s+/)[0] : null
  const videoType = (formatVal && !isAdOrCampaignTag(formatVal) ? formatVal : null) || tags[0] || null

  // 评分 - 多源精准提取（JSON-LD → itemprop → 常见评分节点 → 评分星图 → 文本匹配）
  let rating: number | null = null
  const acceptRating = (val: unknown): number | null => {
    const r = parseFloat(String(val ?? ''))
    return Number.isFinite(r) && r > 0 && r <= 5 ? r : null
  }

  // 方法1：JSON-LD aggregateRating
  $('script[type="application/ld+json"]').each((_, el) => {
    if (rating) return false
    try {
      const json = JSON.parse($(el).text() || '')
      const r = acceptRating(json?.aggregateRating?.ratingValue)
      if (r) {
        rating = r
        return false
      }
    } catch {}
  })

  // 方法2：itemprop="ratingValue"
  if (!rating) {
    const el = $('[itemprop="ratingValue"]').first()
    if (el.length) {
      rating = acceptRating(el.attr('content') || el.text().trim())
    }
  }

  // 方法3：精确匹配 DMM 评分 class（兼容 dcd-review 与 d-review）
  if (!rating) {
    const ratingEl = $(
      'p.dcd-review__average strong, p.dcd-review__average, .d-review__average strong, .d-review__average, div.dcd-review__points, div.dcd-review__ratings, .review__average'
    ).first()
    if (ratingEl.length) {
      const match = ratingEl.text().trim().match(/([1-4]\.\d{1,2}|5(?:\.0{1,2})?|[1-5])/)
      if (match) rating = acceptRating(match[1])
    }
  }

  // 方法4：老版 DMM 评分星图（如 review/4_5.gif 或 review/45.gif）
  if (!rating) {
    $('img[src*="review/"]').each((_, el) => {
      const src = $(el).attr('src') || ''
      const m1 = src.match(/review\/([1-5])_([0-9])\./i)
      if (m1) {
        rating = acceptRating(`${m1[1]}.${m1[2]}`)
        return false
      }
      const m2 = src.match(/review\/([1-5])([0-9])\./i)
      if (m2) {
        rating = acceptRating(`${m2[1]}.${m2[2]}`)
        return false
      }
    })
  }

  // 方法5：找"平均評価"附近的数字
  if (!rating) {
    $('*').each((_, el) => {
      const text = $(el).text().trim()
      if (text.startsWith('平均評価') && text.length < 30) {
        const match = text.match(/([1-4]\.\d{1,2}|5(?:\.0{1,2})?|[1-5])/)
        if (match) {
          const r = acceptRating(match[1])
          if (r) {
            rating = r
            return false
          }
        }
      }
    })
  }

  // 简介（精准选择器，移除易误抓无关元素的关键词兜底）
  let description = ''
  const introSelectors = [
    'div.mg-b20.lh4',
    '.txt.introduction',
    'div[class*="summary"]',
    'div[class*="intro"]',
    'div[class*="description"]'
  ]
  for (const sel of introSelectors) {
    const el = $(sel).first()
    if (el.length && el.text().trim().length > 25) {
      description = el.text().trim()
      break
    }
  }
  if (!description || description.length < 20) {
    description = $('meta[property="og:description"]').attr('content') || ''
  }

  // 清理日文广告句
  description = description
    .replace(/<[^>]*>/g, '')
    .replace(/\s+/g, ' ')
    .replace(/「コンビニ受取」[^。]*。?/g, '')
    .replace(/詳しくは[^。]*。?/g, '')
    .replace(/こちらを[^。]*。?/g, '')
    .replace(/FANZA[^。]*。?/g, '')
    .replace(/◇[^。]*。?/g, '')
    .trim()

  const adPatterns = [
    /^コンビニ受取/, /^詳しくは/, /^こちらを/, /^◇/, /^[※＊★]/,
    /^販売/, /^返品/, /^送料/, /^注文/, /^キャンペーン/, /^お得/,
    /^アウトレット/, /^セール/, /^限定/, /^新品未開封/, /^レンタル/
  ]
  description = description
    .split(/。/)
    .filter((s) => {
      const trimmed = s.trim()
      if (trimmed.length < 3) return false
      return !adPatterns.some((p) => p.test(trimmed))
    })
    .join('。')
    .trim()

  if (description === title || (title.length >= 20 && description.startsWith(title.substring(0, 20)))) {
    description = ''
  }

  console.log('[FANZA] 原文提取完成:', {
    title: title.substring(0, 40),
    samples: largeUrls.length,
    actors: actors.length,
    tags: tags.length,
    rating
  })

  return {
    title,
    cover_url: coverUrl,
    sample_image_urls: largeUrls,
    release_date: releaseDate,
    duration,
    actors,
    director,
    maker,
    series,
    label,
    video_type: videoType,
    product_code: productCode,
    tags,
    rating,
    description: description || null,
    fanza_url: detailUrl,
    source: 'FANZA'
  }
}
