import axios from 'axios'
import { resolveEffectiveProxy } from '../utils/proxy'
import {
  hasRankingSnapshot,
  saveLocalRankingSnapshot,
  type RankingWorkRecord,
  type RankingItemRecord
} from '../database/ranking-db'

const GRAPHQL_ENDPOINT = 'https://api.video.dmm.co.jp/graphql'

const RANKING_HEADERS = {
  'Content-Type': 'application/json',
  'User-Agent':
    'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36',
  Origin: 'https://video.dmm.co.jp',
  Referer: 'https://video.dmm.co.jp/av/ranking/?term=realtime',
  Cookie: 'age_check_done=1'
}

const CONTENT_RANKING_QUERY = `query ContentRankingPage($limit: Int!, $offset: Int!, $filter: PPVContentRankingFilterInput, $isAmateur: Boolean = false, $isAnime: Boolean = false, $isLoggedIn: Boolean = false, $shouldGetBookmark: Boolean!) {
  ppvContentRanking(limit: $limit, offset: $offset, filter: $filter) {
    items {
      id
      rank
      content {
        title
        releaseStatus
        packageImage { mediumUrl largeUrl }
        wishlistCount
        isExclusiveDelivery
        contentType
        utilizationStatus @include(if: $isLoggedIn)
        isInWishList @include(if: $shouldGetBookmark)
        pricing {
          sale { id name endAt }
          pointRewardCampaign { name }
          productPricing { id priority regularPriceInclusiveTax }
          lowestEffectivePriceInclusiveTax
          lowestRegularPriceInclusiveTax
          hasMultiplePrices
        }
        genres { id name }
        actresses @skip(if: $isAmateur) { id name }
        amateurActress @include(if: $isAmateur) { id name bustCup bust waist hip }
        maker @include(if: $isAnime) { id name }
        sampleImages { number largeImageUrl }
        hasSampleMovie
        review { average total }
      }
    }
    ... on PPVContentTrendingRanking {
      targetWindowEndAt
    }
  }
}`

const PAGE_OFFSETS = [0, 25, 50, 75]
const PAGE_LIMIT = 25
const MAX_RETRIES = 6
const RETRY_BACKOFF_MS = [5000, 10000, 20000, 30000, 30000, 30000]
const MIN_VALID_ITEMS = 50

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function fetchSinglePage(
  offset: number,
  proxy?: { protocol: string; host: string; port: number }
): Promise<{ targetWindowEndAt: string | null; items: any[] }> {
  const axiosConfig: Record<string, any> = {
    headers: RANKING_HEADERS,
    timeout: 20000
  }
  if (proxy && proxy.protocol !== 'socks5') {
    axiosConfig.proxy = { protocol: proxy.protocol, host: proxy.host, port: proxy.port }
  }

  let lastErr: any = null
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      const res = await axios.post(
        GRAPHQL_ENDPOINT,
        {
          operationName: 'ContentRankingPage',
          query: CONTENT_RANKING_QUERY,
          variables: {
            limit: PAGE_LIMIT,
            offset,
            filter: { trending: { contentType: 'TWO_DIMENSION', floor: 'AV' } },
            isAmateur: false,
            isAnime: false,
            isLoggedIn: false,
            shouldGetBookmark: false
          }
        },
        axiosConfig
      )

      if (res.data?.errors?.length) {
        throw new Error(`GraphQL 返回错误: ${JSON.stringify(res.data.errors).slice(0, 200)}`)
      }

      const ranking = res.data?.data?.ppvContentRanking
      if (!ranking || !Array.isArray(ranking.items)) {
        throw new Error('GraphQL 响应缺少 ppvContentRanking.items')
      }

      return {
        targetWindowEndAt: typeof ranking.targetWindowEndAt === 'string' ? ranking.targetWindowEndAt : null,
        items: ranking.items
      }
    } catch (err: any) {
      lastErr = err
      if (attempt < MAX_RETRIES) {
        const waitMs = RETRY_BACKOFF_MS[Math.min(attempt, RETRY_BACKOFF_MS.length - 1)]
        console.warn(
          `[FANZA榜单] 第 offset=${offset} 页第 ${attempt + 1} 次失败 (${err?.message || err})，${waitMs / 1000}s 后重试`
        )
        await sleep(waitMs)
      }
    }
  }

  throw lastErr || new Error(`抓取 offset=${offset} 失败`)
}

export interface LocalCrawlResult {
  success: boolean
  skipped?: boolean
  windowEndUtc?: string
  itemCount?: number
  message: string
}

/** 抓取一期 FANZA 实时榜前 100（2D AV）并入库 */
export async function crawlFanzaRealtimeRanking(): Promise<LocalCrawlResult> {
  const proxy = await resolveEffectiveProxy()
  if (proxy?.protocol === 'socks5') {
    console.warn('[FANZA榜单] 当前代理为 SOCKS5，axios 仅直接支持 HTTP 代理，建议启用 HTTP 代理端口（如 7890/7897）')
  }

  let windowEndUtc: string | null = null
  const workMap = new Map<string, RankingWorkRecord>()
  const itemMap = new Map<string, RankingItemRecord>()

  for (const offset of PAGE_OFFSETS) {
    try {
      const page = await fetchSinglePage(offset, proxy)
      if (!windowEndUtc && page.targetWindowEndAt) {
        windowEndUtc = page.targetWindowEndAt
        // 第一页就拿到窗口时间，若本地已存过则直接跳过剩余页请求
        if (hasRankingSnapshot(windowEndUtc)) {
          return {
            success: true,
            skipped: true,
            windowEndUtc,
            itemCount: 0,
            message: `窗口 ${windowEndUtc} 已存在，跳过重复抓取`
          }
        }
      }

      for (const rawItem of page.items) {
        const id = typeof rawItem?.id === 'string' ? rawItem.id.trim() : ''
        const rank = Number(rawItem?.rank)
        const content = rawItem?.content
        if (!id || !Number.isFinite(rank) || !content) continue

        const actresses: string[] = Array.isArray(content.actresses)
          ? content.actresses.map((a: any) => String(a?.name || '').trim()).filter(Boolean)
          : []
        const genres: string[] = Array.isArray(content.genres)
          ? content.genres.map((g: any) => String(g?.name || '').trim()).filter(Boolean)
          : []

        workMap.set(id, {
          id,
          title: String(content.title || ''),
          actresses,
          genres,
          packageMedium: String(content.packageImage?.mediumUrl || ''),
          packageLarge: String(content.packageImage?.largeUrl || ''),
          url: `https://video.dmm.co.jp/av/content/?id=${id}`,
          exclusive: Boolean(content.isExclusiveDelivery),
          releaseStatus: String(content.releaseStatus || '')
        })

        const pricing = content.pricing || {}
        const sale = pricing.sale || null
        const review = content.review || null

        itemMap.set(id, {
          rank,
          workId: id,
          wishlist: typeof content.wishlistCount === 'number' ? content.wishlistCount : null,
          reviewAvg: typeof review?.average === 'number' ? review.average : null,
          reviewTotal: typeof review?.total === 'number' ? review.total : null,
          priceEffective:
            typeof pricing.lowestEffectivePriceInclusiveTax === 'number'
              ? pricing.lowestEffectivePriceInclusiveTax
              : null,
          priceRegular:
            typeof pricing.lowestRegularPriceInclusiveTax === 'number'
              ? pricing.lowestRegularPriceInclusiveTax
              : null,
          saleName: sale?.name ? String(sale.name) : null,
          saleEndAt: sale?.endAt ? String(sale.endAt) : null
        })
      }
    } catch (err: any) {
      console.error(`[FANZA榜单] 分页 offset=${offset} 彻底失败:`, err?.message || err)
      // 继续尝试后续页，最后统一判断总条数是否 >= 50
    }
  }

  const items = Array.from(itemMap.values()).sort((a, b) => a.rank - b.rank)
  const works = Array.from(workMap.values())

  if (!windowEndUtc) {
    return {
      success: false,
      message: '未能获取 targetWindowEndAt（请检查代理或网络连通性）'
    }
  }

  if (items.length < MIN_VALID_ITEMS) {
    return {
      success: false,
      windowEndUtc,
      itemCount: items.length,
      message: `本期仅抓到 ${items.length} 条（不足 ${MIN_VALID_ITEMS} 条），放弃入库等下一期`
    }
  }

  const fetchedAtUtc = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')
  const saved = saveLocalRankingSnapshot(windowEndUtc, fetchedAtUtc, works, items)
  if (saved.skipped) {
    return {
      success: true,
      skipped: true,
      windowEndUtc,
      itemCount: 0,
      message: `窗口 ${windowEndUtc} 已存在，跳过入库`
    }
  }

  return {
    success: true,
    skipped: false,
    windowEndUtc,
    itemCount: saved.itemCount,
    message: `成功抓取窗口 ${windowEndUtc}，共 ${saved.itemCount} 条`
  }
}
