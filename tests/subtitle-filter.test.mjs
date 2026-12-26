import test from 'node:test'
import assert from 'node:assert/strict'
import { loadTsModule } from './helpers/load-ts.mjs'

function makeNormalSrt(count = 60, totalSec = 3600, extraLines = []) {
  const step = Math.floor((totalSec - 20) / count)
  const samples = [
    '你今天怎么这么晚才回来啊',
    '刚才路上有点堵车所以耽误了',
    '快进来坐吧我给你倒杯热水',
    '这里真的很安静感觉好舒服',
    '别动让我再仔细看看你的脸',
    '真的受不了了请稍微轻一点',
    '声音太小了根本听不清楚呢',
    '我们以后不要再提那件事了',
    '这件衣服穿在你身上很合身',
    '稍微等我一下马上就准备好'
  ]
  const blocks = []
  let idx = 1
  for (const extra of extraLines) {
    blocks.push(`${idx}\n${extra.time}\n${extra.text}\n`)
    idx++
  }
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
    const text = `${samples[i % samples.length]}（第${i + 1}句）`
    blocks.push(`${idx}\n${fmt(start)} --> ${fmt(end)}\n${text}\n`)
    idx++
  }
  return blocks.join('\n')
}

test('第1层：番号边界精确提取与前导零等价（防子串误伤）', () => {
  const { extractExactCode, codesMatch } = loadTsModule('src/main/workflow/subtitle-filter.ts')

  assert.equal(codesMatch(extractExactCode('SSNI-049.srt'), extractExactCode('SSNI-49')), true)
  assert.equal(codesMatch(extractExactCode('SSNI-0049.srt'), extractExactCode('SSNI-049')), true)
  assert.equal(codesMatch(extractExactCode('SSNI-497.srt'), extractExactCode('SSNI-49')), false)
  assert.equal(codesMatch(extractExactCode('FC2-PPV-1234567.srt'), extractExactCode('FC2-PPV-123456')), false)
  assert.equal(codesMatch(extractExactCode('FC2-PPV-123456.srt'), extractExactCode('FC2-123456')), true)

  const cleaned = extractExactCode('hhd800.com@ABP-123_1080p.mp4')
  assert.equal(cleaned?.prefix, 'ABP')
  assert.equal(cleaned?.num, 123)
})

test('第1层：分卷标记识别与 -C/-ch 常规中字后缀区分', () => {
  const { hasSplitPartTag, prefilterCandidate } = loadTsModule('src/main/workflow/subtitle-filter.ts')

  assert.equal(hasSplitPartTag('SSNI-497-C.srt'), false)
  assert.equal(hasSplitPartTag('SSNI-497-ch.srt'), false)
  assert.equal(hasSplitPartTag('SSNI-497-CD1.srt'), true)
  assert.equal(hasSplitPartTag('SSNI-497_A.srt'), true)
  assert.equal(hasSplitPartTag('SSNI-497 Part2.srt'), true)

  const okC = prefilterCandidate(
    { cid: '1', url: 'https://a/1.srt', ext: 'srt', name: 'SSNI-497-C.srt', durationSec: 3600.2, languages: ['简'], matchType: 'name' },
    'SSNI-497',
    'SSNI-497.mp4',
    3600.0
  )
  assert.equal(okC.ok, true)

  const badCd1 = prefilterCandidate(
    { cid: '2', url: 'https://a/2.srt', ext: 'srt', name: 'SSNI-497-CD1.srt', durationSec: 3600.0, languages: ['简'], matchType: 'name' },
    'SSNI-497',
    'SSNI-497.mp4',
    3600.0
  )
  assert.equal(badCd1.ok, false)
})

test('第1~2A层：时长严卡 <=1.0s 与 CID 串台一票否决', () => {
  const { prefilterCandidate } = loadTsModule('src/main/workflow/subtitle-filter.ts')

  // name 命中差 1.2s 必须淘汰
  const farDur = prefilterCandidate(
    { cid: '1', url: 'https://a/1.srt', ext: 'srt', name: 'SSNI-497.srt', durationSec: 3601.2, languages: [], matchType: 'name' },
    'SSNI-497',
    'SSNI-497.mp4',
    3600.0
  )
  assert.equal(farDur.ok, false)

  // name 命中 duration=null 必须淘汰
  const noDur = prefilterCandidate(
    { cid: '2', url: 'https://a/2.srt', ext: 'srt', name: 'SSNI-497.srt', durationSec: null, languages: [], matchType: 'name' },
    'SSNI-497',
    'SSNI-497.mp4',
    3600.0
  )
  assert.equal(noDur.ok, false)

  // cid 命中但文件名是不同番号 ABP-123 必须淘汰（防串台）
  const cidWrongCode = prefilterCandidate(
    { cid: '3', url: 'https://a/3.srt', ext: 'srt', name: 'ABP-123.srt', durationSec: 3600.0, languages: [], matchType: 'cid' },
    'SSNI-497',
    'SSNI-497.mp4',
    3600.0
  )
  assert.equal(cidWrongCode.ok, false)

  // cid 命中且 duration=null 允许进入正文时间轴复核
  const cidNoDur = prefilterCandidate(
    { cid: '4', url: 'https://a/4.srt', ext: 'srt', name: 'SSNI-497.srt', durationSec: null, languages: [], matchType: 'cid' },
    'SSNI-497',
    'SSNI-497.mp4',
    3600.0
  )
  assert.equal(cidNoDur.ok, true)
})

test('第2B~2D层：ASS 转 SRT 过滤绘图指令，且拦住末句越界与 55% 半截太监版', () => {
  const { evaluateAndCleanSubtitle } = loadTsModule('src/main/workflow/subtitle-filter.ts')
  const item = { cid: '1', url: 'https://a/1.srt', ext: 'srt', name: 'SSNI-497.srt', durationSec: 3600, languages: [], matchType: 'name' }

  // 末句越界（视频 3600s，末句在 3610s）
  const overflowSrt = makeNormalSrt(60, 3600, [{ time: '01:00:08,000 --> 01:00:10,500', text: '越界的一句台词' }])
  const rOverflow = evaluateAndCleanSubtitle(Buffer.from(overflowSrt, 'utf-8'), item, 3600)
  assert.equal(rOverflow.ok, false)

  // 半截太监版（3600s 视频，所有台词都在前 900s 内结束，< 55%）
  const halfSrt = makeNormalSrt(60, 900)
  const rHalf = evaluateAndCleanSubtitle(Buffer.from(halfSrt, 'utf-8'), item, 3600)
  assert.equal(rHalf.ok, false)

  // ASS 绘图指令过滤与 \N 换行
  const assLines = ['[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text']
  assLines.push('Dialogue: 0,0:00:01.00,0:00:03.00,Default,,0,0,0,,{\\p1}m 0 0 l 100 100{\\p0}')
  for (let i = 0; i < 60; i++) {
    const s = 15 + i * 55
    const h = Math.floor(s / 3600)
    const m = Math.floor((s % 3600) / 60)
    const sec = s % 60
    const eSec = (s + 2) % 60
    const eMin = Math.floor(((s + 2) % 3600) / 60)
    const eHr = Math.floor((s + 2) / 3600)
    const t1 = `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}.00`
    const t2 = `${eHr}:${String(eMin).padStart(2, '0')}:${String(eSec).padStart(2, '0')}.50`
    assLines.push(`Dialogue: 0,${t1},${t2},Default,,0,0,0,,{\\fs20}第一行中文台词\\N第二行对白第${i + 1}条`)
  }
  const rAss = evaluateAndCleanSubtitle(Buffer.from(assLines.join('\n'), 'utf-8'), { ...item, ext: 'ass' }, 3600)
  assert.equal(rAss.ok, true)
  assert.equal(rAss.srtContent.includes('m 0 0 l 100 100'), false)
  assert.equal(rAss.srtContent.includes('第一行中文台词\n第二行对白'), true)
})

test('第3层：乱码零容忍、少量广告行手术刀剥离、重度刷屏淘汰、双语去日文与纯日文拦截', () => {
  const { evaluateAndCleanSubtitle } = loadTsModule('src/main/workflow/subtitle-filter.ts')
  const item = { cid: '1', url: 'https://a/1.srt', ext: 'srt', name: 'SSNI-497.srt', durationSec: 3600, languages: [], matchType: 'name' }

  // 含乱码符淘汰
  const garbled = makeNormalSrt(60, 3600) + '\n999\n00:59:00,000 --> 00:59:02,000\n锟斤拷乱码\n'
  assert.equal(evaluateAndCleanSubtitle(Buffer.from(garbled, 'utf-8'), item, 3600).ok, false)

  // 少量首尾广告自动剥离
  const with2Ads = makeNormalSrt(60, 3600, [
    { time: '00:00:01,000 --> 00:00:05,000', text: '澳门首家线上赌场上线啦 www.abc888.com' },
    { time: '00:00:06,000 --> 00:00:09,000', text: '本字幕由某某论坛首发，加微信群看片' }
  ])
  const rAds = evaluateAndCleanSubtitle(Buffer.from(with2Ads, 'utf-8'), item, 3600)
  assert.equal(rAds.ok, true)
  assert.equal(rAds.removedAdCount, 2)
  assert.equal(rAds.srtContent.includes('澳门首家'), false)
  assert.equal(rAds.srtContent.includes('abc888.com'), false)

  // 超过 15 条重度广告盘淘汰
  const heavyAds = Array.from({ length: 18 }, (_, i) => ({
    time: `00:00:${String(i * 2).padStart(2, '0')},000 --> 00:00:${String(i * 2 + 1).padStart(2, '0')},500`,
    text: `澳门赌场博彩网站 www.spam${i}.com`
  }))
  assert.equal(evaluateAndCleanSubtitle(Buffer.from(makeNormalSrt(60, 3600, heavyAds), 'utf-8'), item, 3600).ok, false)

  // 中日双语自动剥离日文行并放行
  const bilingualBlocks = Array.from({ length: 60 }, (_, i) => {
    const start = 15 + i * 55
    const end = start + 2.5
    const fmt = (sec) => {
      const h = Math.floor(sec / 3600)
      const m = Math.floor((sec % 3600) / 60)
      const s = Math.floor(sec % 60)
      return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},000`
    }
    return `${i + 1}\n${fmt(start)} --> ${fmt(end)}\n今天天气真的很好啊第${i + 1}句\nきょうはいいてんきですねえ\n`
  }).join('\n')
  const rBi = evaluateAndCleanSubtitle(Buffer.from(bilingualBlocks, 'utf-8'), item, 3600)
  assert.equal(rBi.ok, true)
  assert.equal(rBi.srtContent.includes('きょうはいいてんき'), false)

  // 纯日文字幕淘汰
  const jpOnly = bilingualBlocks.replace(/今天天气真的很好啊第\d+句\n/g, '')
  assert.equal(evaluateAndCleanSubtitle(Buffer.from(jpOnly, 'utf-8'), item, 3600).ok, false)
})

test('第4层：拦截 Whisper 复读机幻觉、闪现/僵尸坏轴与台词密度过低', () => {
  const { evaluateAndCleanSubtitle } = loadTsModule('src/main/workflow/subtitle-filter.ts')
  const item = { cid: '1', url: 'https://a/1.srt', ext: 'srt', name: 'SSNI-497.srt', durationSec: 3600, languages: [], matchType: 'name' }

  // 连续 4 条相同台词复读机
  const repeatAds = [
    { time: '00:01:00,000 --> 00:01:02,000', text: '谢谢大家观看' },
    { time: '00:01:02,500 --> 00:01:04,500', text: '谢谢大家观看' },
    { time: '00:01:05,000 --> 00:01:07,000', text: '谢谢大家观看' },
    { time: '00:01:07,500 --> 00:01:09,500', text: '谢谢大家观看' }
  ]
  assert.equal(evaluateAndCleanSubtitle(Buffer.from(makeNormalSrt(60, 3600, repeatAds), 'utf-8'), item, 3600).ok, false)

  // 3600s 视频仅 20 条台词（< 35 条/小时）淘汰
  assert.equal(evaluateAndCleanSubtitle(Buffer.from(makeNormalSrt(20, 3600), 'utf-8'), item, 3600).ok, false)
})

test('第5层：繁体自动转简 + CID 命中得分高于同质量 Name 命中', () => {
  const { evaluateAndCleanSubtitle } = loadTsModule('src/main/workflow/subtitle-filter.ts')
  const tradBlocks = Array.from({ length: 60 }, (_, i) => {
    const start = 15 + i * 55
    const end = start + 2.5
    const fmt = (sec) => {
      const h = Math.floor(sec / 3600)
      const m = Math.floor((sec % 3600) / 60)
      const s = Math.floor(sec % 60)
      return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},000`
    }
    return `${i + 1}\n${fmt(start)} --> ${fmt(end)}\n這樣真的太舒服了不要停下來聲音好大第${i + 1}句\n`
  }).join('\n')

  const itemName = { cid: '1', url: 'https://a/1.srt', ext: 'srt', name: 'SSNI-497.srt', durationSec: 3600, languages: ['繁'], matchType: 'name' }
  const itemCid = { ...itemName, matchType: 'cid' }

  const rName = evaluateAndCleanSubtitle(Buffer.from(tradBlocks, 'utf-8'), itemName, 3600)
  const rCid = evaluateAndCleanSubtitle(Buffer.from(tradBlocks, 'utf-8'), itemCid, 3600)

  assert.equal(rName.ok, true)
  assert.equal(rCid.ok, true)
  assert.equal(rName.convertedTraditional, true)
  assert.equal(rName.srtContent.includes('这样真的太舒服了不要停下来声音好大'), true)
  assert.ok(rCid.score > rName.score)
})

test('回归修复：Big5 繁体字节流不被 GB18030 碰撞解成生僻字乱码，应正确识别 Big5 并转简', () => {
  const { evaluateAndCleanSubtitle } = loadTsModule('src/main/workflow/subtitle-filter.ts')
  const item = { cid: '1', url: 'https://a/1.srt', ext: 'srt', name: 'SSNI-497.srt', durationSec: 3600, languages: ['默认'], matchType: 'name' }
  // 真实 Big5 字节流："這樣真的太舒服了"
  const big5Line = Buffer.from([0xb3, 0x6f, 0xbc, 0xcb, 0xaf, 0x75, 0xaa, 0xba, 0xa4, 0xd3, 0xb5, 0xce, 0xaa, 0x41, 0xa4, 0x46])
  const chunks = []
  for (let i = 0; i < 60; i++) {
    const start = 15 + i * 55
    const end = start + 2.5
    const fmt = (sec) => {
      const h = Math.floor(sec / 3600)
      const m = Math.floor((sec % 3600) / 60)
      const s = Math.floor(sec % 60)
      return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},000`
    }
    chunks.push(Buffer.from(`${i + 1}\n${fmt(start)} --> ${fmt(end)}\n`, 'ascii'))
    chunks.push(big5Line)
    chunks.push(Buffer.from(` ${i + 1}\n\n`, 'ascii'))
  }
  const res = evaluateAndCleanSubtitle(Buffer.concat(chunks), item, 3600)
  assert.equal(res.ok, true)
  assert.equal(res.srtContent.includes('这样真的太舒服了'), true, '应正确按 Big5 解码并转简')
  assert.equal(res.srtContent.includes('硂妓'), false, '绝不能被 GB18030 错解成生僻字乱码')
})

test('回归修复：番号提取跳过 HD1080P、支持 200GANA-1234、@ 在番号后不截断', () => {
  const { extractExactCode } = loadTsModule('src/main/workflow/subtitle-filter.ts')
  const c1 = extractExactCode('HD1080P SSNI-497.srt')
  assert.equal(c1?.prefix, 'SSNI')
  assert.equal(c1?.num, 497)

  const c2 = extractExactCode('200GANA-1234.srt')
  assert.equal(c2?.prefix, '200GANA')
  assert.equal(c2?.num, 1234)

  const c3 = extractExactCode('SSNI-497@1080p.srt')
  assert.equal(c3?.prefix, 'SSNI')
  assert.equal(c3?.num, 497)
})

test('回归修复：分卷标记识别 -A.chs.srt / 497CD1.srt 且校验 CD1 vs CD2 一致', () => {
  const { hasSplitPartTag, prefilterCandidate } = loadTsModule('src/main/workflow/subtitle-filter.ts')
  assert.equal(hasSplitPartTag('SSNI-497-A.chs.srt'), true)
  assert.equal(hasSplitPartTag('SSNI-497-A-C.srt'), true)
  assert.equal(hasSplitPartTag('SSNI-497CD1.srt'), true)

  // CD2 字幕不能匹配 CD1 视频
  const mismatch = prefilterCandidate(
    { cid: '1', url: 'https://a/1.srt', ext: 'srt', name: 'SSNI-497-CD2.srt', durationSec: 3600.0, languages: [], matchType: 'name' },
    'SSNI-497',
    'SSNI-497-CD1.mp4',
    3600.0
  )
  assert.equal(mismatch.ok, false)

  // CD1 字幕可以匹配 CD1 视频
  const matched = prefilterCandidate(
    { cid: '2', url: 'https://a/2.srt', ext: 'srt', name: 'SSNI-497-CD1.srt', durationSec: 3600.0, languages: [], matchType: 'name' },
    'SSNI-497',
    'SSNI-497-CD1.mp4',
    3600.0
  )
  assert.equal(matched.ok, true)
})

test('回归修复：中间未闭合长轴越界与 maxEndSoFar 连续重叠拦截', () => {
  const { evaluateAndCleanSubtitle } = loadTsModule('src/main/workflow/subtitle-filter.ts')
  const item = { cid: '1', url: 'https://a/1.srt', ext: 'srt', name: 'SSNI-497.srt', durationSec: 3600, languages: [], matchType: 'name' }

  // 中间夹一条越界长轴（非最后一条）
  const midOverflow = makeNormalSrt(60, 3600, [
    { time: '00:50:00,000 --> 01:05:00,000', text: '中间越界未闭合长轴' }
  ])
  assert.equal(evaluateAndCleanSubtitle(Buffer.from(midOverflow, 'utf-8'), item, 3600).ok, false)
})
