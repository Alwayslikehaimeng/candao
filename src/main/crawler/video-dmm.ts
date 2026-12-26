import { BrowserWindow } from 'electron'
import { isAdOrCampaignTag } from './tag-dict'
import type { CrawlResult, ProxyConfig } from '../../shared/types'

/**
 * 用隐藏浏览器方式抓取 video.dmm.co.jp 详情页（纯原文数据，翻译由统一管线处理）
 * 采用轮询等待 JSON-LD / h1 就绪，替代原先固定 8 秒盲等
 */
export async function fetchVideoDmm(url: string, proxy?: ProxyConfig): Promise<CrawlResult> {
  return new Promise((resolve, reject) => {
    const win = new BrowserWindow({
      show: false,
      width: 1200,
      height: 800,
      webPreferences: {
        partition: 'crawler-session',
        javascript: true,
        images: false
      }
    })

    let settled = false
    let pollTimer: ReturnType<typeof setTimeout> | null = null
    let timeoutTimer: ReturnType<typeof setTimeout> | null = null

    const cleanupWindow = () => {
      if (pollTimer) clearTimeout(pollTimer)
      if (timeoutTimer) clearTimeout(timeoutTimer)
      if (!win.isDestroyed()) win.destroy()
    }

    const fail = (err: Error) => {
      if (settled) return
      settled = true
      cleanupWindow()
      reject(err)
    }

    const succeed = (result: CrawlResult) => {
      if (settled) return
      settled = true
      cleanupWindow()
      resolve(result)
    }

    const setupAndLoad = async () => {
      const sess = win.webContents.session
      if (proxy?.enabled && proxy.host && proxy.port) {
        await sess.setProxy({
          proxyRules: `${proxy.protocol}://${proxy.host}:${proxy.port}`
        })
      } else {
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
        win.loadURL(url, {
          userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36'
        })
      }
    }

    setupAndLoad().catch((e: any) => fail(new Error(`video.dmm.co.jp 初始化失败: ${e?.message || e}`)))

    const extractData = async () => {
      return win.webContents.executeJavaScript(`
        (() => {
          const jsonLdScripts = document.querySelectorAll('script[type="application/ld+json"]');
          let product = null;
          jsonLdScripts.forEach(script => {
            try {
              const json = JSON.parse(script.textContent || '');
              if (json && json['@type'] === 'Product') product = json;
            } catch (e) {}
          });

          let title = '', description = '', coverUrl = '', sampleImages = [], actors = [], maker = '', rating = null, ratingCount = null;
          if (product) {
            title = product.name || '';
            description = product.description || '';
            const images = Array.isArray(product.image) ? product.image : (product.image ? [product.image] : []);
            coverUrl = images[0] || '';
            sampleImages = images.filter(img => typeof img === 'string' && img.includes('jp-'));
            actors = (product.subjectOf?.actor || []).map(a => a.name || '').filter(Boolean);
            maker = product.brand?.name || '';
            const rv = parseFloat(String(product.aggregateRating?.ratingValue ?? ''));
            if (Number.isFinite(rv) && rv > 0 && rv <= 5) rating = rv;
            const rc = parseInt(String(product.aggregateRating?.ratingCount ?? ''), 10);
            if (Number.isFinite(rc) && rc > 0) ratingCount = rc;
          }

          // DOM 兜底提取评分（避免部分页面 JSON-LD 缺失 aggregateRating）
          if (!rating) {
            const ratingNode = document.querySelector('[itemprop="ratingValue"]');
            if (ratingNode) {
              const raw = ratingNode.getAttribute('content') || ratingNode.textContent || '';
              const rv = parseFloat(raw);
              if (Number.isFinite(rv) && rv > 0 && rv <= 5) rating = rv;
            }
          }
          if (!rating) {
            const bodyText = document.body?.innerText || '';
            const m = bodyText.match(/(?:平均評価|評価|レビュー)[\s:：]*([1-4]\.\d{1,2}|5(?:\.0{1,2})?)/);
            if (m) {
              const rv = parseFloat(m[1]);
              if (Number.isFinite(rv) && rv > 0 && rv <= 5) rating = rv;
            }
          }

          if (!title) {
            const h1 = document.querySelector('h1');
            if (h1) title = (h1.textContent || '').trim();
          }

          const getCell = (label) => {
            const target = label.replace(/\\s+/g, '');
            for (const th of document.querySelectorAll('th')) {
              if ((th.textContent || '').replace(/\\s+/g, '') === target) {
                return th.nextElementSibling || null;
              }
            }
            for (const td of document.querySelectorAll('td')) {
              if ((td.textContent || '').replace(/\\s+/g, '') === target) {
                return td.nextElementSibling || null;
              }
            }
            return null;
          };

          const getCellText = (label) => {
            const cell = getCell(label);
            return cell ? (cell.textContent || '').trim() : '';
          };

          const releaseDateRaw = getCellText('発売日：') || getCellText('配信開始日：') || getCellText('商品発売日：');
          const releaseDateMatch = releaseDateRaw.match(/(\\d{4}\\/\\d{2}\\/\\d{2})/);
          const releaseDate = releaseDateMatch ? releaseDateMatch[1].replace(/\\//g, '-') : '';

          const durationRaw = getCellText('収録時間：');
          const durationMatch = durationRaw.match(/(\\d+)/);
          const duration = durationMatch ? parseInt(durationMatch[1], 10) * 60 : null;

          const directorRaw = getCellText('監督：');
          const director = (directorRaw && directorRaw !== '----') ? directorRaw : '';

          if (!maker) {
            maker = getCellText('メーカー：') || '';
          }

          const seriesRaw = getCellText('シリーズ：') || '';
          const series = (seriesRaw && seriesRaw !== '----' && seriesRaw !== 'なし') ? seriesRaw : '';

          const labelRaw = getCellText('レーベル：') || '';
          const label = (labelRaw && labelRaw !== '----') ? labelRaw : '';

          const productCode = getCellText('メーカー品番：') || getCellText('品番：') || getCellText('作品番号：') || getCellText('配信品番：') || '';

          // 演员：JSON-LD 优先，th 单元格内逐个 a 标签提取备用
          if (actors.length === 0) {
            const actorCell = getCell('出演者：');
            if (actorCell) {
              const links = Array.from(actorCell.querySelectorAll('a'))
                .map(a => (a.textContent || '').trim())
                .filter(name => name && name.length < 25 && name !== '----');
              if (links.length > 0) {
                actors = Array.from(new Set(links));
              } else {
                const actorRaw = (actorCell.textContent || '').trim();
                if (actorRaw && actorRaw !== '----') {
                  actors = actorRaw.split(/[,、]/).map(a => a.trim()).filter(a => a.length > 0 && a.length < 25);
                }
              }
            }
          }

          // 类型（ジャンル：）：逐个 <a> 提取，避免广告词和粘连
          let genres = [];
          const genreCell = getCell('ジャンル：');
          if (genreCell) {
            genreCell.querySelectorAll('a').forEach(a => {
              const g = (a.textContent || '').trim();
              if (g && g !== 'ジャンル一覧へ' && !genres.includes(g)) {
                genres.push(g);
              }
            });
          }
          if (genres.length === 0 && product && Array.isArray(product.genre) && product.genre.length > 0) {
            genres = product.genre.map(t => String(t || '').trim()).filter(Boolean);
          }

          // 标签（関連タグ：）：优先从関連タグ单元格提取，拆分 #A #B 组合词、去 #、去重、排除演员名
          const actorSet = new Set(actors.map(a => a.trim()));
          let relatedTags = [];
          const pushRelatedTagText = (rawText) => {
            const parts = (rawText || '').split(/[#＃\\s]+/).map(s => s.trim()).filter(Boolean);
            for (const p of parts) {
              if (!actorSet.has(p) && !relatedTags.includes(p)) {
                relatedTags.push(p);
              }
            }
          };
          const tagCell = getCell('関連タグ：');
          if (tagCell) {
            tagCell.querySelectorAll('a').forEach(a => pushRelatedTagText(a.textContent || ''));
          } else {
            document.querySelectorAll('a[href*="list/?tag="]').forEach(a => pushRelatedTagText(a.textContent || ''));
          }

          const tags = relatedTags.length > 0 ? relatedTags : genres;
          const videoType = genres.join(', ');

          // 示例图全量合并：JSON-LD + DOM img/a + HTML 全文扫描当前作品的 jp- 大图，彻底解决只抓 5 张的问题
          const sampleSet = new Set(sampleImages);
          const urlIdMatch = window.location.href.match(/[?&]id=([a-z0-9_]+)/i);
          const contentId = urlIdMatch ? urlIdMatch[1].toLowerCase() : '';

          const addSample = (u) => {
            if (!u || typeof u !== 'string') return;
            const clean = u.split('?')[0];
            if (!clean.includes('dmm.co.jp') || !clean.endsWith('.jpg')) return;
            if (contentId && !clean.toLowerCase().includes(contentId)) return;
            if (/jp-\\d+\\.jpg$/i.test(clean)) {
              sampleSet.add(clean);
            } else {
              // 缩略图 xxx-1.jpg 自动升级为高清 xxxjp-1.jpg
              const m = clean.match(/^(.*?)([a-z0-9_]+)-(\\d+)\\.jpg$/i);
              if (m && !m[2].toLowerCase().endsWith('jp')) {
                sampleSet.add(m[1] + m[2] + 'jp-' + m[3] + '.jpg');
              }
            }
          };

          document.querySelectorAll('img').forEach(img => {
            addSample(img.getAttribute('src') || '');
            addSample(img.getAttribute('data-src') || '');
            addSample(img.getAttribute('data-lazy') || '');
          });
          document.querySelectorAll('a[href*="dmm.co.jp"]').forEach(a => {
            addSample(a.getAttribute('href') || '');
          });

          // 从完整 HTML（含 __NEXT_DATA__ / SSR 序列化数据）扫描所有属于本作品的 jp- 示例图
          const htmlAll = document.documentElement ? document.documentElement.innerHTML : '';
          const jpMatches = htmlAll.match(/https?:\\/\\/[^"'\\\\\\s<>]+?jp-\\d+\\.jpg/gi) || [];
          jpMatches.forEach(addSample);

          // 按 jp-1, jp-2, ... jp-14 自然数字顺序排序
          sampleImages = Array.from(sampleSet).sort((a, b) => {
            const na = parseInt((a.match(/jp-(\\d+)\\.jpg$/i) || [])[1] || '0', 10);
            const nb = parseInt((b.match(/jp-(\\d+)\\.jpg$/i) || [])[1] || '0', 10);
            return na - nb;
          });

          return {
            ready: !!product || (!!title && document.querySelectorAll('th').length > 2),
            title,
            description,
            coverUrl,
            sampleImages,
            actors,
            tags,
            releaseDate,
            duration,
            director,
            maker,
            series,
            label,
            videoType,
            productCode,
            rating,
            ratingCount
          };
        })()
      `)
    }

    win.webContents.once('did-finish-load', () => {
      const startAt = Date.now()
      const maxPollMs = 12000

      const checkReady = async () => {
        if (settled || win.isDestroyed()) return
        try {
          const pageInfo = await win.webContents.executeJavaScript(`
            ({ title: document.title, url: window.location.href })
          `)

          if (pageInfo.url.includes('age_check') || pageInfo.title.includes('年齢認証')) {
            fail(new Error('video.dmm.co.jp 年龄验证拦截'))
            return
          }

          const data = await extractData()
          if (data.ready || Date.now() - startAt >= maxPollMs) {
            if (!data.title) {
              fail(new Error('video.dmm.co.jp 未找到标题'))
              return
            }

            // 若 JSON-LD 和 DOM 都没拿到评分，直接用同源 GraphQL 查精准 review.average
            if (!data.rating) {
              const idMatch = url.match(/[?&]id=([a-z0-9_]+)/i)
              if (idMatch) {
                try {
                  const gqlPayload = JSON.stringify({
                    query: `query($id: ID!) { ppvContentSummary(id: $id) { review { average total } } }`,
                    variables: { id: idMatch[1] }
                  })
                  const reviewRes = await win.webContents.executeJavaScript(`
                    (async () => {
                      try {
                        const r = await fetch('https://api.video.dmm.co.jp/graphql', {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: ${JSON.stringify(gqlPayload)}
                        });
                        const j = await r.json();
                        return j?.data?.ppvContentSummary?.review || null;
                      } catch { return null; }
                    })()
                  `)
                  if (reviewRes && Number(reviewRes.average) > 0 && Number(reviewRes.average) <= 5) {
                    data.rating = Number(reviewRes.average)
                    if (Number(reviewRes.total) > 0) data.ratingCount = Number(reviewRes.total)
                  }
                } catch {}
              }
            }

            const cleanTags = (data.tags || []).filter((t: string) => !isAdOrCampaignTag(t))
            const rawGenres = (data.videoType || '')
              .split(/[,、]/)
              .map((s: string) => s.trim())
              .filter((s: string) => s && !isAdOrCampaignTag(s))
            const resolvedVideoType = rawGenres.length > 0 ? rawGenres.join(', ') : null

            console.log(
              '[video.dmm] 原文提取成功:',
              data.title.substring(0, 45),
              '评分:',
              data.rating,
              '示例图:',
              (data.sampleImages || []).length,
              `耗时=${Date.now() - startAt}ms`
            )
            succeed({
              title: data.title,
              cover_url: data.coverUrl || '',
              sample_image_urls: data.sampleImages || [],
              release_date: data.releaseDate || null,
              duration: data.duration || null,
              actors: data.actors || [],
              director: data.director || null,
              maker: data.maker || null,
              series: data.series || null,
              label: data.label || null,
              video_type: resolvedVideoType,
              product_code: data.productCode || null,
              tags: cleanTags,
              rating: data.rating || null,
              ratingCount: data.ratingCount || null,
              description: data.description || null,
              fanza_url: url,
              source: 'video.dmm'
            })
            return
          }

          pollTimer = setTimeout(checkReady, 400)
        } catch (e: any) {
          fail(new Error(`video.dmm.co.jp 抓取失败: ${e?.message || e}`))
        }
      }

      pollTimer = setTimeout(checkReady, 600)
    })

    win.webContents.once('did-fail-load', (_, _errorCode, errorDescription) => {
      fail(new Error(`video.dmm.co.jp 加载失败: ${errorDescription}`))
    })

    timeoutTimer = setTimeout(() => {
      fail(new Error('video.dmm.co.jp 抓取超时'))
    }, 25000)
  })
}
