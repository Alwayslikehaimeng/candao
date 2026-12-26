import { BrowserWindow } from 'electron'
import type { ProxyConfig } from '../../shared/types'

const SEARCH_QUERY = `query TopSearch($limit: Int!, $offset: Int, $sort: ContentSearchPPVSort!, $queryWord: String, $excludeUndelivered: Boolean!, $facetLimit: Int!) {
  legacySearchPPV(limit: $limit, offset: $offset, sort: $sort, queryWord: $queryWord, facetLimit: $facetLimit, includeExplicit: true, excludeUndelivered: $excludeUndelivered) {
    result {
      contents { id title }
      pageInfo { totalCount hasNext offset limit }
    }
  }
}`

interface SearchResult {
  id: string
  title: string
}

async function queryGraphQL(
  win: BrowserWindow,
  queryWord: string,
  limit: number,
  offset: number
): Promise<{ items: SearchResult[]; totalCount: number; ok: boolean }> {
  if (win.isDestroyed()) return { items: [], totalCount: 0, ok: false }

  const payload = JSON.stringify({
    operationName: 'TopSearch',
    variables: {
      limit,
      offset,
      sort: 'RECOMMENDED',
      queryWord,
      excludeUndelivered: false,
      facetLimit: 4
    },
    query: SEARCH_QUERY
  })

  const raw = await win.webContents.executeJavaScript(`
    (async () => {
      try {
        const resp = await fetch('https://api.video.dmm.co.jp/graphql', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: ${JSON.stringify(payload)}
        });
        return await resp.text();
      } catch (e) {
        return JSON.stringify({ error: e.message });
      }
    })()
  `)

  try {
    const data = JSON.parse(raw)
    if (data?.error) {
      console.log('[video.dmm] GraphQL 请求错误:', data.error)
      return { items: [], totalCount: 0, ok: false }
    }
    const r = data?.data?.legacySearchPPV?.result
    if (!r) {
      console.log('[video.dmm] GraphQL 无结果:', String(raw).substring(0, 160))
      return { items: [], totalCount: 0, ok: false }
    }
    const items = (r.contents || []).map((c: any) => ({ id: String(c.id || ''), title: String(c.title || '') }))
    return { items, totalCount: Number(r.pageInfo?.totalCount || 0), ok: true }
  } catch (e: any) {
    console.log('[video.dmm] 搜索解析错误:', e?.message || e)
    return { items: [], totalCount: 0, ok: false }
  }
}

/**
 * 兼容 DMM 各种 content ID 形态的匹配
 */
function matchById(items: SearchResult[], series: string, number: string): SearchResult | null {
  const seriesLower = series.toLowerCase()
  const padded = number.padStart(5, '0')
  const targetNum = parseInt(number, 10)
  if (Number.isNaN(targetNum)) return null

  let fallbackCandidate: SearchResult | null = null

  // 第一层：精确匹配 series + 数字相等（无后缀原版优先）
  for (const item of items) {
    const id = (item.id || '').toLowerCase()
    if (!id.includes(seriesLower)) continue

    const re = new RegExp(`(?:^|[^a-z])${seriesLower}0*(\\d+)([a-z]*)$`)
    const m = id.match(re)
    if (m && parseInt(m[1], 10) === targetNum) {
      if (!m[2]) return item
      if (!fallbackCandidate) fallbackCandidate = item
    }
  }
  if (fallbackCandidate) return fallbackCandidate

  // 第二层：兼容原版尾部 5 位匹配兜底
  for (const item of items) {
    const id = (item.id || '').toLowerCase()
    const tailMatch = id.match(/(\d+)$/)
    if (tailMatch && tailMatch[1] === padded && id.includes(seriesLower)) {
      return item
    }
  }

  for (const item of items) {
    const id = (item.id || '').toLowerCase()
    if (id.endsWith(padded) && id.includes(seriesLower)) {
      return item
    }
  }

  return null
}

/** 分阶段搜索：先精准搜番号，未命中再按系列分页（最多 20 页，命中即停） */
async function searchTargetId(win: BrowserWindow, series: string, number: string): Promise<SearchResult | null> {
  const padded5 = number.padStart(5, '0')
  const directQueries = [
    `${series}-${number}`,
    `${series.toLowerCase()}${padded5}`,
    `${series}${number}`
  ]

  // 阶段 1：精准关键词直查
  for (const q of Array.from(new Set(directQueries))) {
    if (win.isDestroyed()) return null
    let res = await queryGraphQL(win, q, 30, 0)
    if (!res.ok) {
      await new Promise((r) => setTimeout(r, 2000))
      if (win.isDestroyed()) return null
      res = await queryGraphQL(win, q, 30, 0)
    }
    const found = matchById(res.items, series, number)
    if (found) {
      console.log(`[video.dmm] 精准搜索 "${q}" 命中:`, found.id)
      return found
    }
  }

  // 阶段 2：按系列前缀分页兜底（最多 20 页，每页查完立刻匹配，命中即停）
  const limit = 120
  const maxPages = 20
  for (let page = 0; page < maxPages; page++) {
    if (win.isDestroyed()) return null
    const offset = page * limit
    const { items, totalCount, ok } = await queryGraphQL(win, series, limit, offset)
    if (!ok) break
    const found = matchById(items, series, number)
    if (found) {
      console.log(`[video.dmm] 分页兜底第 ${page + 1} 页命中:`, found.id)
      return found
    }
    if (items.length < limit || offset + items.length >= totalCount) break
  }

  return null
}

// 主搜索函数：番号 → 完整 ID
export async function searchVideoDmmId(
  code: string,
  proxy?: ProxyConfig
): Promise<string | null> {
  const match = code.trim().match(/^([a-zA-Z]+)-?(\d+)$/)
  if (!match) {
    console.log('[video.dmm] 番号格式无法解析:', code)
    return null
  }

  const series = match[1].toUpperCase()
  const number = match[2]
  console.log('[video.dmm] 搜索:', code, '→ 系列:', series, '编号:', number)

  return new Promise<string | null>((resolve) => {
    const win = new BrowserWindow({
      show: false,
      width: 1200,
      height: 800,
      webPreferences: {
        partition: 'crawler-session',
        javascript: true
      }
    })

    let settled = false
    let startedSearch = false
    let delayTimer: ReturnType<typeof setTimeout> | null = null
    let timeoutTimer: ReturnType<typeof setTimeout> | null = null

    const finish = (result: string | null) => {
      if (settled) return
      settled = true
      if (delayTimer) clearTimeout(delayTimer)
      if (timeoutTimer) clearTimeout(timeoutTimer)
      if (!win.isDestroyed()) win.destroy()
      resolve(result)
    }

    const setup = async () => {
      const sess = win.webContents.session
      if (proxy?.enabled && proxy.host && proxy.port) {
        await sess.setProxy({
          proxyRules: `${proxy.protocol}://${proxy.host}:${proxy.port}`
        })
      } else {
        // 跟随操作系统代理，绝不强制 direct 屏蔽用户的系统代理
        await sess.setProxy({ mode: 'system' })
      }

      await sess.cookies.set({
        url: 'https://video.dmm.co.jp',
        name: 'age_check_done',
        value: '1',
        domain: '.dmm.co.jp',
        path: '/'
      })

      if (!settled && !win.isDestroyed()) {
        win.loadURL('https://video.dmm.co.jp/', {
          userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36'
        })
      }
    }

    setup().catch((e: any) => {
      console.log('[video.dmm] 初始化失败:', e?.message || e)
      finish(null)
    })

    win.webContents.on('did-finish-load', () => {
      if (settled || startedSearch || win.isDestroyed()) return
      const currentUrl = win.webContents.getURL()
      // 跳过重定向中间页，等待真正落到 video.dmm.co.jp 正页
      if (!currentUrl.includes('video.dmm.co.jp') || currentUrl.includes('age_check')) return

      startedSearch = true
      delayTimer = setTimeout(async () => {
        if (settled || win.isDestroyed()) return
        try {
          const found = await searchTargetId(win, series, number)
          if (found) {
            finish(found.id)
          } else {
            console.log('[video.dmm] 未找到匹配结果:', code)
            finish(null)
          }
        } catch (e: any) {
          console.log('[video.dmm] 搜索失败:', e?.message || e)
          finish(null)
        }
      }, 2500)
    })

    win.webContents.once('did-fail-load', (_, _errorCode, errorDescription) => {
      console.log('[video.dmm] 搜索页加载失败:', errorDescription)
      finish(null)
    })

    timeoutTimer = setTimeout(() => {
      console.log('[video.dmm] 搜索超时:', code)
      finish(null)
    }, 60000)
  })
}
