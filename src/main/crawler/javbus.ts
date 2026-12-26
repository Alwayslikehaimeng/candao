import axios from 'axios'
import * as cheerio from 'cheerio'
import { resolveEffectiveProxy } from '../utils/proxy'
import type { CrawlResult, ProxyConfig } from '../../shared/types'

function makeConfig(proxy?: { protocol: string; host: string; port: number }) {
  const config: any = {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
      'Accept-Language': 'zh-CN,zh;q=0.9,ja;q=0.8'
    },
    timeout: 30000
  }
  if (proxy && proxy.protocol !== 'socks5') {
    config.proxy = { protocol: proxy.protocol, host: proxy.host, port: proxy.port }
  }
  return config
}

/**
 * 抓取 JavBus 详情页（纯原文数据，翻译由统一管线处理）
 */
export async function fetchJavbus(code: string, userProxy?: ProxyConfig): Promise<CrawlResult> {
  const proxy = await resolveEffectiveProxy(userProxy)
  const config = makeConfig(proxy)

  const detailUrl = `https://www.javbus.com/${code}`
  console.log('[JavBus] 详情页:', detailUrl)

  let detailHtml: string
  try {
    const res = await axios.get(detailUrl, config)
    detailHtml = res.data
  } catch (e: any) {
    throw new Error(`JavBus 访问失败: ${e.message} (可能需要代理)`)
  }

  const $ = cheerio.load(detailHtml)

  let title =
    $('h3').first().text().trim() ||
    $('meta[property="og:title"]').attr('content')?.replace(/\s*\|.*$/, '') ||
    $('title').text().trim().split('-')[0].trim() ||
    ''

  if (title.toUpperCase().startsWith(code.toUpperCase())) {
    title = title.substring(code.length).trim()
  }

  if (!title) {
    throw new Error('JavBus 未找到标题（可能页面被墙或番号不存在）')
  }

  let coverUrl = $('a.bigImage img, .screencap img, #video_jacket_img').attr('src') || ''
  if (coverUrl && !coverUrl.startsWith('http')) {
    coverUrl = `https://www.javbus.com${coverUrl}`
  }

  const infoText = $('div.info p').map((_, el) => $(el).text().trim()).get().join('\n')

  let releaseDate = ''
  const dateMatch =
    infoText.match(/發行日期:\s*(\d{4}[-/]\d{2}[-/]\d{2})/) ||
    infoText.match(/发行日期:\s*(\d{4}[-/]\d{2}[-/]\d{2})/) ||
    infoText.match(/Release:\s*(\d{4}[-/]\d{2}[-/]\d{2})/)
  if (dateMatch) releaseDate = dateMatch[1].replace(/\//g, '-')

  let duration: number | null = null
  const durationMatch =
    infoText.match(/長度:\s*(\d+)\s*分鐘/) ||
    infoText.match(/时长:\s*(\d+)\s*分钟/) ||
    infoText.match(/Runtime:\s*(\d+)/)
  if (durationMatch) duration = parseInt(durationMatch[1], 10) * 60

  let director = ''
  $('span.header:contains("導演"), span.header:contains("导演")').each((_, el) => {
    director = $(el).next('a').text().trim() || $(el).parent().find('a').first().text().trim()
  })
  if (!director) {
    const dirMatch = infoText.match(/導演:\s*(.+?)(?:\n|$)/)
    if (dirMatch) director = dirMatch[1].trim()
  }

  let maker = ''
  $('span.header:contains("製作商"), span.header:contains("制造商")').each((_, el) => {
    maker = $(el).next('a').text().trim() || $(el).parent().find('a').first().text().trim()
  })
  if (!maker) {
    const makerMatch = infoText.match(/製作商:\s*(.+?)(?:\n|$)/)
    if (makerMatch) maker = makerMatch[1].trim()
  }

  const actors: string[] = []
  $('.star-name a').each((_, el) => {
    const name = $(el).text().trim()
    if (name && name.length < 20 && !actors.includes(name)) {
      actors.push(name)
    }
  })

  const tags: string[] = []
  const actorSet = new Set(actors)
  $('span.genre a, .genre a').each((_, el) => {
    const tag = $(el).text().trim()
    if (tag && !tags.includes(tag) && !actorSet.has(tag)) {
      tags.push(tag)
    }
  })

  let description = ''
  const descEl = $('div.mg-b20.lh4, .txt.introduction, div[class*="summary"], .paragraph').first()
  if (descEl.length) description = descEl.text().trim()
  if (!description || description.length < 20) {
    description = $('meta[property="og:description"]').attr('content') || ''
  }

  const sampleImages: string[] = []
  $('#sample-waterfall a.sample-box, a.bigImage img').each((_, el) => {
    const src = $(el).attr('src') || $(el).attr('href') || ''
    if (src && src.includes('.jpg') && !sampleImages.includes(src)) {
      sampleImages.push(src.startsWith('http') ? src : `https://www.javbus.com${src}`)
    }
  })

  return {
    title,
    cover_url: coverUrl,
    sample_image_urls: sampleImages,
    release_date: releaseDate || null,
    duration,
    actors,
    director: director || null,
    maker: maker || null,
    tags,
    rating: null,
    description: description || null,
    source: 'JavBus',
    javbus_url: detailUrl
  }
}
