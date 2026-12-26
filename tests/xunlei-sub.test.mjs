import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, existsSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadTsModule } from './helpers/load-ts.mjs'

const tmpDir = mkdtempSync(join(tmpdir(), 'candao-xunlei-'))
test.after(() => {
  rmSync(tmpDir, { recursive: true, force: true })
})

function buildMinimalMp4(timescale, duration) {
  const mvhd = Buffer.alloc(108)
  mvhd.writeUInt32BE(108, 0)
  mvhd.write('mvhd', 4, 'ascii')
  mvhd.writeUInt32BE(timescale, 8 + 12)
  mvhd.writeUInt32BE(duration, 8 + 16)
  const moov = Buffer.alloc(8 + mvhd.length)
  moov.writeUInt32BE(moov.length, 0)
  moov.write('moov', 4, 'ascii')
  mvhd.copy(moov, 8)
  const ftyp = Buffer.alloc(16)
  ftyp.writeUInt32BE(16, 0)
  ftyp.write('ftyp', 4, 'ascii')
  ftyp.write('isom', 8, 'ascii')
  return Buffer.concat([ftyp, moov])
}

function makeGoodSrt(tag = '标准', count = 60, totalSec = 3600) {
  const step = Math.floor((totalSec - 20) / count)
  const blocks = []
  for (let i = 0; i < count; i++) {
    const start = 15 + i * step
    const end = start + 2.5
    const fmt = (sec) => {
      const h = Math.floor(sec / 3600)
      const m = Math.floor((sec % 3600) / 60)
      const s = Math.floor(sec % 60)
      const ms = Math.round((sec - Math.floor(sec)) * 1000)
      return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms).padStart(3, '0')}`
    }
    blocks.push(`${i + 1}\n${fmt(start)} --> ${fmt(end)}\n${tag}中文台词内容测试第${i + 1}条\n`)
  }
  return Buffer.from(blocks.join('\n'), 'utf-8')
}

test('双路并发查询去重保留 cid 优先级，最多下载 5 条并在 3 条通关时早停，最高分落盘', async () => {
  const { runXunleiSubtitlePrecheck } = loadTsModule('src/main/workflow/xunlei-sub.ts')
  const videoPath = join(tmpDir, 'SSNI-497.mp4')
  writeFileSync(videoPath, buildMinimalMp4(1000, 3600000)) // 3600s

  const downloadedUrls = []
  const searchUrls = []

  const mockHttpGet = async (url) => {
    if (url.includes('/oracle/subtitle')) {
      searchUrls.push(url)
      if (url.includes('cid=') && !url.includes('cid=&')) {
        // CID 路径命中 sub-1
        return Buffer.from(
          JSON.stringify({
            code: 0,
            data: [
              { cid: 'sub-1', url: 'https://cdn/sub-1.srt', ext: 'srt', name: 'SSNI-497.srt', duration: 3600000, languages: ['简'] }
            ]
          })
        )
      }
      // Name 路径命中 sub-1（重复）+ sub-2..sub-6
      return Buffer.from(
        JSON.stringify({
          code: 0,
          data: [
            { cid: 'sub-1', url: 'https://cdn/sub-1.srt', ext: 'srt', name: 'SSNI-497.srt', duration: 3600000, languages: ['简'] },
            { cid: 'sub-2', url: 'https://cdn/sub-2.srt', ext: 'srt', name: 'SSNI-497.srt', duration: 3600100, languages: ['简'] },
            { cid: 'sub-3', url: 'https://cdn/sub-3.srt', ext: 'srt', name: 'SSNI-497.srt', duration: 3600200, languages: ['简'] },
            { cid: 'sub-4', url: 'https://cdn/sub-4.srt', ext: 'srt', name: 'SSNI-497.srt', duration: 3600300, languages: ['简'] },
            { cid: 'sub-5', url: 'https://cdn/sub-5.srt', ext: 'srt', name: 'SSNI-497.srt', duration: 3600400, languages: ['简'] },
            { cid: 'sub-6', url: 'https://cdn/sub-6.srt', ext: 'srt', name: 'SSNI-497.srt', duration: 3600500, languages: ['简'] }
          ]
        })
      )
    }
    downloadedUrls.push(url)
    return makeGoodSrt(url.includes('sub-1') ? '同源冠军' : '普通版本')
  }

  const res = await runXunleiSubtitlePrecheck(
    { code: 'SSNI-497', file_path: videoPath },
    { httpGet: mockHttpGet }
  )

  assert.equal(res.hit, true)
  assert.equal(res.matchType, 'cid')
  assert.equal(searchUrls.length, 2)
  assert.equal(downloadedUrls.length, 3, '收集到 3 条全通关优质候选应早停')
  const outPath = join(tmpDir, 'SSNI-497.srt')
  assert.equal(existsSync(outPath), true)
  assert.equal(readFileSync(outPath, 'utf-8').includes('同源冠军'), true)
})

test('AbortSignal 中途取消时立即停止且绝不写入目标 .srt', async () => {
  const { runXunleiSubtitlePrecheck } = loadTsModule('src/main/workflow/xunlei-sub.ts')
  const videoPath = join(tmpDir, 'ABP-123.mp4')
  writeFileSync(videoPath, buildMinimalMp4(1000, 3600000))

  const ac = new AbortController()
  const mockHttpGet = async (url) => {
    if (url.includes('/oracle/subtitle')) {
      return Buffer.from(
        JSON.stringify({
          code: 0,
          data: [
            { cid: 'sub-a', url: 'https://cdn/sub-a.srt', ext: 'srt', name: 'ABP-123.srt', duration: 3600000, languages: ['简'] }
          ]
        })
      )
    }
    ac.abort()
    return makeGoodSrt('不应写入')
  }

  const res = await runXunleiSubtitlePrecheck(
    { code: 'ABP-123', file_path: videoPath },
    { signal: ac.signal, httpGet: mockHttpGet }
  )
  assert.equal(res.hit, false)
  assert.equal(existsSync(join(tmpDir, 'ABP-123.srt')), false)
})
