import axios from 'axios'
import * as cheerio from 'cheerio'
import type { CrawlResult, ProxyConfig } from '../../shared/types'

let iconv: any = null
async function getIconv() {
  if (!iconv) {
    try { iconv = await import('iconv-lite') } catch { iconv = null }
  }
  return iconv
}

/**
 * 抓取 Caribbeancom 详情页（纯原文数据，翻译由统一管线处理）
 */
export async function fetchCaribbeancom(code: string, proxy?: ProxyConfig): Promise<CrawlResult> {
  console.log('[Caribbeancom] 抓取:', code)

  const config: any = {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
      'Accept-Language': 'ja-JP,ja;q=0.9',
      Referer: 'https://www.caribbeancom.com/'
    },
    timeout: 30000,
    responseType: 'arraybuffer'
  }
  if (proxy?.enabled && proxy.protocol !== 'socks5') {
    config.proxy = { protocol: proxy.protocol, host: proxy.host, port: proxy.port }
  }

  const pageUrl = `https://www.caribbeancom.com/moviepages/${code}/index.html`

  let html: string
  try {
    const res = await axios.get(pageUrl, config)
    const ic = await getIconv()
    html = ic ? ic.decode(Buffer.from(res.data), 'euc-jp') : Buffer.from(res.data).toString('utf-8')
  } catch (e: any) {
    throw new Error(`Caribbeancom 访问失败: ${e.message}`)
  }

  if (html.includes('404 NOT FOUND') || html.includes('404 見つかりません')) {
    throw new Error('Caribbeancom 番号不存在')
  }

  const $ = cheerio.load(html)

  const title =
    $('h1').first().text().trim() ||
    $('title').text().trim().split('---')[0].trim().split('|')[0].trim() ||
    ''

  const coverUrl = `https://www.caribbeancom.com/moviepages/${code}/images/l_l.jpg`

  const sampleImages: string[] = []
  $(`img[src*="moviepages/${code}/images/s/"]`).each((_, el) => {
    const src = $(el).attr('src') || ''
    const fullUrl = src.startsWith('http') ? src : `https://www.caribbeancom.com${src}`
    if (!sampleImages.includes(fullUrl)) sampleImages.push(fullUrl)
  })

  const infoItems: Record<string, string> = {}
  $('li.movie-spec').each((_, el) => {
    const label = $(el).find('.spec-title').text().trim()
    const content = $(el).find('.spec-content').text().trim().replace(/\s+/g, ' ')
    if (label) infoItems[label] = content
  })

  const actors: string[] = []
  const actorRaw = infoItems['出演'] || ''
  if (actorRaw && actorRaw !== '---' && actorRaw !== '----') {
    actorRaw.split(/[,、]/).forEach((a) => {
      const name = a.trim()
      if (name && name.length < 25 && name !== '---' && !actors.includes(name)) actors.push(name)
    })
  }

  let duration: number | null = null
  const durationRaw = infoItems['再生時間'] || ''
  const durationMatch = durationRaw.match(/(\d+):(\d+):(\d+)/)
  if (durationMatch) {
    duration = parseInt(durationMatch[1], 10) * 3600 + parseInt(durationMatch[2], 10) * 60 + parseInt(durationMatch[3], 10)
  }

  const seriesRaw = infoItems['シリーズ'] || ''
  const series = seriesRaw && seriesRaw !== '---' ? seriesRaw : null

  const tags: string[] = []
  const tagRaw = infoItems['タグ'] || ''
  if (tagRaw && tagRaw !== '---') {
    tagRaw.split(/\s+/).forEach((t) => {
      const tag = t.trim()
      if (tag && !tags.includes(tag)) tags.push(tag)
    })
  }

  const ratingRaw = infoItems['ユーザー評価'] || ''
  const stars = (ratingRaw.match(/★/g) || []).length
  const rating = stars > 0 ? stars : null

  return {
    title,
    cover_url: coverUrl,
    sample_image_urls: sampleImages,
    release_date: null,
    duration,
    actors,
    director: null,
    maker: 'Caribbeancom',
    series,
    label: null,
    video_type: null,
    product_code: code,
    tags,
    rating,
    description: null,
    fanza_url: pageUrl,
    source: 'Caribbeancom'
  }
}
