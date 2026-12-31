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

test('时长差 7 秒（如 LULU-405 02:38:06 vs 02:37:59）自动触发 alass 声学对轴并落盘', async () => {
  const { runXunleiSubtitlePrecheck } = loadTsModule('src/main/workflow/xunlei-sub.ts')
  const videoPath = join(tmpDir, 'LULU-405.mp4')
  writeFileSync(videoPath, buildMinimalMp4(1000, 9486000)) // 02:38:06 = 9486s

  let syncCalled = false
  const mockHttpGet = async (url) => {
    if (url.includes('/oracle/subtitle')) {
      if (url.includes('cid=') && !url.includes('cid=&')) {
        return Buffer.from(JSON.stringify({ code: 0, data: [] }))
      }
      return Buffer.from(
        JSON.stringify({
          code: 0,
          data: [
            {
              cid: 'lulu-1',
              url: 'https://cdn/LULU-405-zh-CN.srt',
              ext: 'srt',
              name: 'LULU-405-zh-CN.srt',
              duration: 9479000, // 02:37:59 = 9479s (差 7 秒)
              languages: ['简体']
            }
          ]
        })
      )
    }
    return makeGoodSrt('LULU对齐测试', 120, 9479)
  }

  const res = await runXunleiSubtitlePrecheck(
    { code: 'LULU-405', file_path: videoPath },
    {
      httpGet: mockHttpGet,
      syncSubtitle: async ({ srtContent }) => {
        syncCalled = true
        return { ok: true, syncedSrt: srtContent.replace('LULU对齐测试', 'ALASS已对齐'), shiftSec: 7.02 }
      }
    }
  )

  assert.equal(syncCalled, true)
  assert.equal(res.hit, true)
  assert.equal(res.syncShiftSec, 7.02)
  assert.equal(res.summary.includes('alass自动对轴 +7.0s'), true)
  const outPath = join(tmpDir, 'LULU-405.srt')
  assert.equal(existsSync(outPath), true)
  assert.equal(readFileSync(outPath, 'utf-8').includes('ALASS已对齐'), true)
})

test('alass 声学对轴实测烟雾测试：用真实 ffmpeg 音频 + 偏移 4 秒的 SRT 验证 alass-cli.exe 精准矫正', async () => {
  const { findAlassExecutable, syncSubtitleWithAlass } = loadTsModule('src/main/workflow/subtitle-sync.ts')
  const alassExe = findAlassExecutable()
  assert.ok(alassExe, 'build/bin/alass-cli.exe 应已就位')

  // 用真实 ffmpeg 生成 30 秒带 5 段 1kHz 发声区间的测试 WAV（精确模拟人声出现时间段：6-8s, 11-13s, 16-18s, 21-23s, 26-28s）
  const { execFileSync } = await import('node:child_process')
  const wavPath = join(tmpDir, 'alass-smoke.wav')
  execFileSync(
    'ffmpeg',
    [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      "aevalsrc='0.5*sin(2*PI*440*t)*(between(t,6,8)+between(t,11,13)+between(t,16,18)+between(t,21,23)+between(t,26,28))':s=16000:d=30",
      wavPath
    ],
    { windowsHide: true }
  )

  // 构造提前 4 秒（即需要 +4.0s 矫正）的 SRT
  const shiftedSrt = [
    '1\n00:00:02,000 --> 00:00:04,000\n第一句测试台词\n',
    '2\n00:00:07,000 --> 00:00:09,000\n第二句测试台词\n',
    '3\n00:00:12,000 --> 00:00:14,000\n第三句测试台词\n',
    '4\n00:00:17,000 --> 00:00:19,000\n第四句测试台词\n',
    '5\n00:00:22,000 --> 00:00:24,000\n第五句测试台词\n'
  ].join('\n')

  const syncRes = await syncSubtitleWithAlass({
    referenceTarget: wavPath,
    srtContent: shiftedSrt,
    videoDurationSec: 30,
    maxShiftSec: 30
  })

  assert.equal(syncRes.ok, true, `实测 alass 对轴应成功: ${syncRes.ok ? '' : syncRes.reason}`)
  assert.ok(
    Math.abs(syncRes.shiftSec - 4.0) <= 0.5,
    `偏移量应精确接近 +4.0s，实际=${syncRes.shiftSec}s`
  )
})
