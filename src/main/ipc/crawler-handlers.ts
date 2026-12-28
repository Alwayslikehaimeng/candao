import { ipcMain } from 'electron'
import { existsSync, unlinkSync, statSync, openSync, readSync, closeSync, copyFileSync, renameSync } from 'fs'
import { join } from 'path'
import {
  listVideos,
  getVideo,
  updateVideo,
  addSampleImages
} from '../database/video'
import { getCoversDir, getDb, saveDatabase } from '../database/schema'
import { getProxyConfig } from '../utils/proxy'
import type { Video, CrawlResult } from '../../shared/types'

// 爬虫与翻译模块按需动态加载，彻底移出冷启动关键路径（0ms/0KB 启动开销）
const loadFanza = () => import('../crawler/fanza')
const loadFc2 = () => import('../crawler/fc2')
const loadJavbus = () => import('../crawler/javbus')
const loadVideoDmm = () => import('../crawler/video-dmm')
const loadVideoDmmSearch = () => import('../crawler/video-dmm-search')
const loadCaribbeancom = () => import('../crawler/caribbeancom')
const loadAiTranslate = () => import('../utils/ai-translate')
const loadDownload = () => import('../utils/download')

/** 计算本地图片轻量指纹（文件大小 + 前 1024 字节哈希） */
function computeImageFingerprint(filePath: string): { size: number; hash: string } {
  const stat = statSync(filePath)
  const buf = Buffer.alloc(1024)
  const fd = openSync(filePath, 'r')
  try {
    readSync(fd, buf, 0, 1024, 0)
  } finally {
    closeSync(fd)
  }
  return { size: stat.size, hash: `${stat.size}_${buf.toString('hex').substring(0, 64)}` }
}

export function registerCrawlerHandlers(): void {
  // 爬虫主入口（video.dmm → FANZA → 统一 AI 翻译管线）
  ipcMain.handle('crawler:fetchAv', async (_, code: string) => {
    const proxyConfig = getProxyConfig()
    const proxy = proxyConfig.enabled ? proxyConfig : undefined

    // Caribbeancom 格式：digits-digits（如 072015-925）
    if (/^\d{6}-\d{2,4}$/.test(code)) {
      try {
        const { fetchCaribbeancom } = await loadCaribbeancom()
        const { translateCrawlResult } = await loadAiTranslate()
        const raw = await fetchCaribbeancom(code, proxy)
        const data = await translateCrawlResult(raw)
        return { success: true, data }
      } catch (caribError: any) {
        console.log('[抓取] Caribbeancom 失败:', caribError.message)
        return { success: false, error: caribError.message }
      }
    }

    let videoDmmErrMsg = ''
    // 优先 video.dmm
    try {
      console.log('[抓取] 尝试 video.dmm:', code)
      const { searchVideoDmmId } = await loadVideoDmmSearch()
      const videoDmmId = await searchVideoDmmId(code, proxy)
      if (videoDmmId) {
        const detailUrl = `https://video.dmm.co.jp/av/content/?id=${videoDmmId}`
        console.log('[抓取] video.dmm 详情页:', detailUrl)
        const { fetchVideoDmm } = await loadVideoDmm()
        const { translateCrawlResult } = await loadAiTranslate()
        const raw = await fetchVideoDmm(detailUrl, proxy)
        const data = await translateCrawlResult(raw)
        return { success: true, data }
      }
      videoDmmErrMsg = '未找到匹配番号'
      console.log('[抓取] video.dmm 未找到')
    } catch (videoDmmError: any) {
      videoDmmErrMsg = videoDmmError?.message || String(videoDmmError)
      console.log('[抓取] video.dmm 失败:', videoDmmErrMsg)
    }

    // FANZA 备用
    try {
      const { fetchFanza } = await loadFanza()
      const { translateCrawlResult } = await loadAiTranslate()
      const raw = await fetchFanza(code, proxy)
      const data = await translateCrawlResult(raw)
      return { success: true, data }
    } catch (fanzaError: any) {
      const fanzaErrMsg = fanzaError?.message || String(fanzaError)
      console.log('[抓取] FANZA 失败:', fanzaErrMsg)
      return {
        success: false,
        error: `video.dmm (${videoDmmErrMsg}) / FANZA (${fanzaErrMsg})`
      }
    }
  })

  ipcMain.handle('crawler:fetchFc2', async (_, code: string) => {
    try {
      const proxyConfig = getProxyConfig()
      const { fetchFc2 } = await loadFc2()
      const { translateCrawlResult } = await loadAiTranslate()
      const raw = await fetchFc2(code, proxyConfig.enabled ? proxyConfig : undefined)
      const data = await translateCrawlResult(raw)
      return { success: true, data }
    } catch (error: any) {
      return { success: false, error: error.message }
    }
  })

  // 单独 JavBus 抓取
  ipcMain.handle('crawler:fetchJavbus', async (_, code: string) => {
    try {
      const proxyConfig = getProxyConfig()
      const proxy = proxyConfig.enabled ? proxyConfig : undefined
      const { fetchJavbus } = await loadJavbus()
      const { translateCrawlResult } = await loadAiTranslate()
      const raw = await fetchJavbus(code, proxy)
      const data = await translateCrawlResult(raw)
      return { success: true, data }
    } catch (error: any) {
      return { success: false, error: error.message }
    }
  })

  // 从用户提供的 URL 抓取
  ipcMain.handle('crawler:fetchFromUrl', async (_, url: string) => {
    try {
      const proxyConfig = getProxyConfig()
      const proxy = proxyConfig.enabled ? proxyConfig : undefined
      let raw: CrawlResult

      if (url.includes('javbus.com') || url.includes('javbus.org')) {
        const codeMatch = url.match(/javbus\.(?:com|org)\/([^/?#]+)/i)
        if (!codeMatch) throw new Error('无法从 URL 提取番号')
        const { fetchJavbus } = await loadJavbus()
        raw = await fetchJavbus(codeMatch[1], proxy)
      } else if (url.includes('caribbeancom.com')) {
        const codeMatch = url.match(/moviepages\/([^/]+)/i)
        if (!codeMatch) throw new Error('无法从 Caribbeancom URL 提取番号')
        const { fetchCaribbeancom } = await loadCaribbeancom()
        raw = await fetchCaribbeancom(codeMatch[1], proxy)
      } else if (url.includes('dmm.co.jp')) {
        if (url.includes('video.dmm.co.jp')) {
          const { fetchVideoDmm } = await loadVideoDmm()
          raw = await fetchVideoDmm(url, proxy)
        } else {
          const cidMatch = url.match(/cid=([a-z0-9_]+)/i)
          let fetched: CrawlResult | null = null
          if (cidMatch) {
            const codeMatch = cidMatch[1].match(/([a-z]+)0*(\d+)/i)
            if (codeMatch) {
              const code = `${codeMatch[1].toUpperCase()}-${parseInt(codeMatch[2], 10)}`
              try {
                const { fetchFanza } = await loadFanza()
                fetched = await fetchFanza(code, proxy)
              } catch {}
            }
          }
          if (fetched) {
            raw = fetched
          } else {
            const { fetchVideoDmm } = await loadVideoDmm()
            raw = await fetchVideoDmm(url, proxy)
          }
        }
      } else {
        throw new Error('不支持的 URL 格式（支持 DMM / FANZA / JavBus / Caribbeancom）')
      }

      const { translateCrawlResult } = await loadAiTranslate()
      const data = await translateCrawlResult(raw)
      return { success: true, data }
    } catch (error: any) {
      return { success: false, error: error.message }
    }
  })

  // 下载封面和示例图（示例图 4 并发下载 + 去重）
  ipcMain.handle('crawler:downloadImages', async (_, videoId: number, coverUrl: string, sampleUrls: string[] = []) => {
    try {
      const { downloadImage } = await loadDownload()
      const coversDir = getCoversDir()
      const results: { cover_path: string; sample_paths: string[] } = {
        cover_path: '',
        sample_paths: []
      }

      console.log('[下载] 开始下载, coverUrl:', coverUrl ? '有' : '无', 'sampleUrls:', sampleUrls.length)
      if (coverUrl) {
        const coverFileName = `${videoId}_cover.jpg`
        const coverPath = join(coversDir, coverFileName)
        await downloadImage(coverUrl, coverPath)
        results.cover_path = coverPath
      }

      // 清理旧示例图
      const db = getDb()
      const oldSamples = db.exec('SELECT local_path FROM sample_images WHERE video_id = ?', [videoId])
      if (oldSamples.length > 0) {
        for (const row of oldSamples[0].values) {
          const filePath = row[0] as string | null
          if (filePath && existsSync(filePath)) {
            try { unlinkSync(filePath) } catch {}
          }
        }
      }
      db.run('DELETE FROM sample_images WHERE video_id = ?', [videoId])

      const maxImages = 30
      const targetUrls = Array.from(new Set(sampleUrls.filter(Boolean))).slice(0, maxImages)
      const tempResults: (string | null)[] = new Array(targetUrls.length).fill(null)

      // 4 并发下载到临时路径，完成后按原顺序去重重命名
      const concurrency = 4
      let cursor = 0
      const worker = async () => {
        while (true) {
          const idx = cursor++
          if (idx >= targetUrls.length) break
          const url = targetUrls[idx]
          const tmpPath = join(coversDir, `${videoId}_sample_tmp_${idx}.jpg`)
          try {
            await downloadImage(url, tmpPath)
            const stat = statSync(tmpPath)
            if (stat.size < 2048) {
              unlinkSync(tmpPath)
            } else {
              tempResults[idx] = tmpPath
            }
          } catch (e: any) {
            if (existsSync(tmpPath)) {
              try { unlinkSync(tmpPath) } catch {}
            }
            console.log('[下载] 示例图失败:', url.substring(0, 60), e?.message || e)
          }
        }
      }

      await Promise.all(Array.from({ length: Math.min(concurrency, targetUrls.length) }, () => worker()))

      const downloadedHashes = new Set<string>()
      for (const tmpPath of tempResults) {
        if (!tmpPath || !existsSync(tmpPath)) continue
        try {
          const { hash } = computeImageFingerprint(tmpPath)
          if (downloadedHashes.has(hash)) {
            unlinkSync(tmpPath)
            continue
          }
          downloadedHashes.add(hash)
          const finalPath = join(coversDir, `${videoId}_sample_${results.sample_paths.length}.jpg`)
          if (existsSync(finalPath)) {
            try { unlinkSync(finalPath) } catch {}
          }
          renameSync(tmpPath, finalPath)
          results.sample_paths.push(finalPath)
        } catch {
          if (existsSync(tmpPath)) {
            try { unlinkSync(tmpPath) } catch {}
          }
        }
      }

      console.log('[下载] 完成, 共下载', results.sample_paths.length, '张示例图')

      if (results.cover_path) {
        updateVideo(videoId, { cover_path: results.cover_path })
      }
      if (results.sample_paths.length > 0) {
        addSampleImages(
          videoId,
          results.sample_paths.map((p) => ({ local_path: p }))
        )
      } else {
        saveDatabase()
      }

      return { success: true, data: results }
    } catch (error: any) {
      return { success: false, error: error.message }
    }
  })

  // 上传本地图片作为预览图
  ipcMain.handle('crawler:uploadImage', async (_, videoId: number, filePath: string) => {
    try {
      const db = getDb()
      const coversDir = getCoversDir()
      const ext = filePath.split('.').pop() || 'jpg'
      const existingSamples = db.exec('SELECT COUNT(*) FROM sample_images WHERE video_id = ?', [videoId])
      const count = existingSamples.length > 0 ? (existingSamples[0].values[0][0] as number) : 0
      const sampleFileName = `${videoId}_sample_${count}.${ext}`
      const samplePath = join(coversDir, sampleFileName)
      copyFileSync(filePath, samplePath)
      addSampleImages(videoId, [{ local_path: samplePath }])
      return { success: true, path: samplePath }
    } catch (error: any) {
      return { success: false, error: error.message }
    }
  })

  // 删除单张示例图
  ipcMain.handle('crawler:deleteSampleImage', async (_, videoId: number, localPath: string) => {
    try {
      const db = getDb()
      db.run('DELETE FROM sample_images WHERE video_id = ? AND local_path = ?', [videoId, localPath])
      saveDatabase()
      if (existsSync(localPath)) unlinkSync(localPath)
      return { success: true }
    } catch (error: any) {
      return { success: false, error: error.message }
    }
  })
}
