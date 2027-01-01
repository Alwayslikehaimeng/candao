import test from 'node:test'
import assert from 'node:assert/strict'
import { loadTsModule } from './helpers/load-ts.mjs'

const { runQuickVideoSearch, extractSearchCode } = loadTsModule('src/main/utils/video-search.ts')

const SAMPLE_LIBRARY = [
  {
    id: 1,
    code: 'IPX-123',
    product_code: 'ipx00123',
    video_dmm_id: 'ipx00123',
    category: 'av',
    title: '暴雨夜与上司共处一室',
    cover_path: 'C:\\covers\\ipx-123.jpg',
    file_path: 'D:\\videos\\IPX-123.mp4',
    duration: 7200,
    release_date: '2024-01-10',
    rating: 4.5,
    is_encrypted: false,
    actors: ['相沢みなみ'],
    tags: ['剧情', '单人作品']
  },
  {
    id: 2,
    code: 'SSIS-049',
    product_code: '1ssis00049',
    video_dmm_id: '1ssis00049',
    category: 'av',
    title: '特别企划完整版',
    cover_path: null,
    file_path: 'D:\\videos\\SSIS-049.mkv',
    duration: 9000,
    release_date: '2024-02-01',
    rating: 5,
    is_encrypted: true,
    actors: ['河北彩花'],
    tags: ['高清']
  },
  {
    id: 3,
    code: 'SSNI-497',
    product_code: null,
    video_dmm_id: null,
    category: 'av',
    title: '经典合集',
    cover_path: null,
    file_path: 'D:\\videos\\SSNI-497.mp4',
    duration: 6000,
    release_date: '2023-06-15',
    rating: 4,
    is_encrypted: false,
    actors: ['三上悠亜'],
    tags: ['偶像']
  },
  {
    id: 4,
    code: 'FC2-PPV-1234567',
    product_code: null,
    video_dmm_id: null,
    category: 'fc2',
    title: '素人实拍记录',
    cover_path: null,
    file_path: 'D:\\fc2\\FC2-PPV-1234567.mp4',
    duration: 3200,
    release_date: '2025-03-20',
    rating: null,
    is_encrypted: false,
    actors: [],
    tags: ['素人']
  },
  {
    id: 5,
    code: '200GANA-2345',
    product_code: null,
    video_dmm_id: null,
    category: 'av',
    title: '街头搭讪系列',
    cover_path: null,
    file_path: 'D:\\videos\\200GANA-2345.mp4',
    duration: 4100,
    release_date: '2024-08-12',
    rating: 4.2,
    is_encrypted: false,
    actors: [],
    tags: ['搭讪']
  },
  {
    id: 6,
    code: '072015-925',
    product_code: null,
    video_dmm_id: null,
    category: 'other',
    title: '加勒比无码精选',
    cover_path: null,
    file_path: 'D:\\other\\072015-925.mp4',
    duration: 3500,
    release_date: '2015-07-20',
    rating: null,
    is_encrypted: false,
    actors: [],
    tags: ['无码']
  },
  {
    id: 7,
    code: 'HEYZO-1234',
    product_code: null,
    video_dmm_id: null,
    category: 'other',
    title: 'HEYZO 特别篇',
    cover_path: null,
    file_path: 'D:\\other\\HEYZO-1234.mp4',
    duration: 3100,
    release_date: '2019-04-01',
    rating: null,
    is_encrypted: false,
    actors: [],
    tags: []
  }
]

test('标准 AV 番号：无横杠、空格、大小写、前导零均精确命中', () => {
  for (const input of ['IPX-123', 'ipx123', 'ipx 123', 'IPX_00123', 'ipx00123', '  ipx-0123  ']) {
    const res = runQuickVideoSearch(SAMPLE_LIBRARY, input)
    assert.equal(res.hasExactMatch, true, `期望 ${input} 精确命中`)
    assert.equal(res.items[0].id, 1)
    assert.equal(res.items[0].matchType, 'exact_code')
    assert.equal(res.parsedCode, 'IPX-123')
  }
})

test('直接粘贴 DMM / FANZA / JavBus / FC2 链接或杂乱文件名可自动抽番号查重', () => {
  const cases = [
    ['https://video.dmm.co.jp/av/content/?id=ipx00123', 1, 'IPX-123'],
    ['https://www.dmm.co.jp/digital/videoa/-/detail/=/cid=1ssis00049/', 2, 'SSIS-049'],
    ['https://www.javbus.com/IPX-123', 1, 'IPX-123'],
    ['[hhd800.com@IPX-123-C.mp4]', 1, 'IPX-123'],
    ['【IPX-123】暴雨夜与上司共处一室', 1, 'IPX-123'],
    ['[7sht.me] 200GANA-2345 1080p.mkv', 5, '200GANA-2345'],
    ['https://adult.contents.fc2.com/article/1234567/', 4, 'FC2-PPV-1234567']
  ]
  for (const [input, expectedId, expectedCode] of cases) {
    const res = runQuickVideoSearch(SAMPLE_LIBRARY, input)
    assert.equal(res.hasExactMatch, true, `期望 ${input} 精确命中`)
    assert.equal(res.items[0].id, expectedId)
    assert.equal(res.parsedCode, expectedCode)
  }
})

test('FC2 简写与纯数字编号可精确命中', () => {
  for (const input of ['FC2-PPV-1234567', 'fc2ppv1234567', 'fc2 1234567', 'ppv-1234567', '1234567']) {
    const res = runQuickVideoSearch(SAMPLE_LIBRARY, input)
    assert.equal(res.hasExactMatch, true, `期望 ${input} 精确命中 FC2`)
    assert.equal(res.items[0].id, 4)
    assert.equal(res.items[0].matchType, 'exact_code')
  }
})

test('无码格式（Caribbeancom / HEYZO）精确命中', () => {
  const carib = runQuickVideoSearch(SAMPLE_LIBRARY, '072015925')
  assert.equal(carib.hasExactMatch, true)
  assert.equal(carib.items[0].id, 6)

  const heyzo = runQuickVideoSearch(SAMPLE_LIBRARY, 'heyzo1234')
  assert.equal(heyzo.hasExactMatch, true)
  assert.equal(heyzo.items[0].id, 7)
})

test('防误判红线：SSNI-49 不得误判为已有 SSNI-497，仅作为相似匹配提示', () => {
  const res = runQuickVideoSearch(SAMPLE_LIBRARY, 'SSNI-49')
  assert.equal(res.hasExactMatch, false)
  assert.equal(res.parsedCode, 'SSNI-049')
  assert.equal(res.items.length, 1)
  assert.equal(res.items[0].code, 'SSNI-497')
  assert.equal(res.items[0].matchType, 'prefix_code')
})

test('防误判红线：仅输入厂牌前缀 IPX 不触发 hasExactMatch', () => {
  const res = runQuickVideoSearch(SAMPLE_LIBRARY, 'ipx')
  assert.equal(res.hasExactMatch, false)
  assert.equal(res.parsedCode, null)
  assert.equal(res.items[0].code, 'IPX-123')
  assert.equal(res.items[0].matchType, 'prefix_code')
})

test('库里不存在的番号明确返回 hasExactMatch=false 且给出 parsedCode', () => {
  const res = runQuickVideoSearch(SAMPLE_LIBRARY, 'jur-999')
  assert.equal(res.hasExactMatch, false)
  assert.equal(res.parsedCode, 'JUR-999')
  assert.equal(res.items.length, 0)
})

test('兜底支持按演员 / 标题 / 标签模糊检索', () => {
  const byActor = runQuickVideoSearch(SAMPLE_LIBRARY, '河北彩花')
  assert.equal(byActor.hasExactMatch, false)
  assert.equal(byActor.items.length, 1)
  assert.equal(byActor.items[0].id, 2)
  assert.equal(byActor.items[0].matchType, 'meta')

  const byTitle = runQuickVideoSearch(SAMPLE_LIBRARY, '暴雨夜')
  assert.equal(byTitle.items.length, 1)
  assert.equal(byTitle.items[0].id, 1)
  assert.equal(byTitle.items[0].matchType, 'meta')
})

test('extractSearchCode 不会误把普通缩写或空串识别为番号', () => {
  assert.equal(extractSearchCode('').parsed, null)
  assert.equal(extractSearchCode('   ').parsed, null)
  assert.equal(extractSearchCode('1080p').parsed, null)
})
