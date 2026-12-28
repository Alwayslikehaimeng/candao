import test from 'node:test'
import assert from 'node:assert/strict'
import * as fc from 'fast-check'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { loadTsModule } from './helpers/load-ts.mjs'

const filterMod = loadTsModule('src/main/workflow/subtitle-filter.ts')
const probeMod = loadTsModule('src/main/workflow/video-probe.ts')

const VALID_PREFIXES = ['SSNI', 'ABP', 'JUR', 'IPX', 'SONE', 'MIDV', 'PRED', 'STARS', '200GANA', '300MIUM']

test('PBT[05a96c6]: 番号边界精确提取与前导零等价类（抗分辨率/域名/括号干扰）', () => {
  fc.assert(
    fc.property(
      fc.constantFrom(...VALID_PREFIXES),
      fc.integer({ min: 10, max: 9999 }),
      fc.integer({ min: 0, max: 3 }),
      fc.constantFrom('-', '_', ' ', ''),
      fc.constantFrom('', 'hhd800.com@', '[HD1080P] ', 'FHD_2160P_', 'x265-1080p '),
      fc.constantFrom('.mp4', '.mkv', '-C.srt', '.chs.srt', '@1080p.srt', '_4K.ass'),
      (prefix, num, padZeros, sep, noisePrefix, suffix) => {
        const rawDigits = String(num)
        const targetLen = Math.min(5, rawDigits.length + padZeros)
        const numStr = rawDigits.padStart(targetLen, '0')
        const filename = `${noisePrefix}${prefix}${sep}${numStr}${suffix}`
        const parsed = filterMod.extractExactCode(filename)
        assert.ok(parsed, `应成功提取 ${filename}`)
        assert.equal(parsed.prefix, prefix)
        assert.equal(parsed.num, num)
        assert.equal(filterMod.codesMatch(parsed, { prefix, num, raw: `${prefix}-${num}` }), true)
      }
    ),
    { numRuns: 300 }
  )
})

test('PBT[05a96c6]: 不同编号（含前缀子串如 49 vs 497）绝不误判为同一番号', () => {
  fc.assert(
    fc.property(
      fc.constantFrom(...VALID_PREFIXES),
      fc.integer({ min: 1, max: 999 }),
      fc.integer({ min: 0, max: 9 }),
      (prefix, baseNum, extraDigit) => {
        const extended = baseNum * 10 + extraDigit
        const a = filterMod.extractExactCode(`${prefix}-${baseNum}.mp4`)
        const b = filterMod.extractExactCode(`${prefix}-${extended}.srt`)
        assert.equal(filterMod.codesMatch(a, b), false)
      }
    ),
    { numRuns: 200 }
  )
})

test('PBT[05a96c6]: 分卷标记与中字语言后缀正交，CD1/CD2 串配必被 prefilterCandidate 拒绝', () => {
  fc.assert(
    fc.property(
      fc.constantFrom(...VALID_PREFIXES),
      fc.integer({ min: 10, max: 999 }),
      fc.constantFrom('-C', '-ch', '.chs', '.cht', '.zh-cn', '-UC'),
      (prefix, num, langSuffix) => {
        const normal = `${prefix}-${num}${langSuffix}.srt`
        assert.equal(filterMod.hasSplitPartTag(normal), false, `常规中字后缀 ${normal} 不应误判为分卷`)

        const cd1 = `${prefix}-${num}-CD1${langSuffix}.srt`
        const cd2 = `${prefix}-${num}-CD2${langSuffix}.srt`
        assert.equal(filterMod.extractSplitPart(cd1), '1')
        assert.equal(filterMod.extractSplitPart(cd2), '2')

        const rejectMismatch = filterMod.prefilterCandidate(
          { cid: '1', url: 'https://a/1.srt', ext: 'srt', name: cd2, durationSec: 3600, languages: [], matchType: 'name' },
          `${prefix}-${num}`,
          `${prefix}-${num}-CD1.mp4`,
          3600
        )
        assert.equal(rejectMismatch.ok, false)
      }
    ),
    { numRuns: 150 }
  )
})

test('PBT[05a96c6]: evaluateAndCleanSubtitle 对任意随机字节流绝不抛异常，且通过输出满足严格纯净契约', () => {
  const item = { cid: '1', url: 'https://a/1.srt', ext: 'srt', name: 'SSNI-497.srt', durationSec: 3600, languages: [], matchType: 'name' }
  fc.assert(
    fc.property(
      fc.uint8Array({ minLength: 0, maxLength: 512 }),
      fc.constantFrom('srt', 'ass'),
      (bytes, ext) => {
        const res = filterMod.evaluateAndCleanSubtitle(Buffer.from(bytes), { ...item, ext }, 3600)
        assert.equal(typeof res.ok, 'boolean')
        if (res.ok) {
          assert.equal(res.srtContent.includes('\uFFFD'), false)
          assert.ok(res.cueCount >= 15)
        }
      }
    ),
    { numRuns: 200 }
  )
})

test('PBT[101f906]: MP4 mvhd v0/v1 64-bit 精确浮点时长解析恒等于 duration / timescale', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'candao-pbt-mp4-'))
  try {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(0, 1),
        fc.integer({ min: 100, max: 90000 }),
        fc.integer({ min: 10, max: 18000 }),
        async (version, timescale, sec) => {
          const ticks = sec * timescale + Math.floor(timescale / 3)
          const mvhd = Buffer.alloc(120)
          mvhd.writeUInt32BE(120, 0)
          mvhd.write('mvhd', 4, 'ascii')
          mvhd.writeUInt8(version, 8)
          if (version === 1) {
            mvhd.writeUInt32BE(timescale, 8 + 20)
            mvhd.writeBigUInt64BE(BigInt(ticks), 8 + 24)
          } else {
            mvhd.writeUInt32BE(timescale, 8 + 12)
            mvhd.writeUInt32BE(ticks >>> 0, 8 + 16)
          }
          const moov = Buffer.alloc(8 + mvhd.length)
          moov.writeUInt32BE(moov.length, 0)
          moov.write('moov', 4, 'ascii')
          mvhd.copy(moov, 8)
          const f = join(dir, `v${version}_${timescale}_${sec}.mp4`)
          writeFileSync(f, moov)

          const expected = (version === 1 ? ticks : ticks >>> 0) / timescale
          const actual = await probeMod.probeExactVideoDuration(f)
          assert.ok(actual !== null)
          assert.ok(Math.abs(actual - expected) < 0.001)
        }
      ),
      { numRuns: 40 }
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
