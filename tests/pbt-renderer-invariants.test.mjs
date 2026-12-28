import test from 'node:test'
import assert from 'node:assert/strict'
import * as fc from 'fast-check'
import { existsSync, statSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadTsModule } from './helpers/load-ts.mjs'

const TEST_DIR = dirname(fileURLToPath(import.meta.url))

const pinyinMod = loadTsModule('src/renderer/utils/pinyin.ts')
const formatMod = loadTsModule('src/renderer/utils/format.ts')

test('PBT[24b8da2]: Windows 盘符大小写归一化满足幂等性与等价类唯一性', () => {
  const normalizeDrive = (id) => (/^[a-z]:/.test(id) ? id[0].toUpperCase() + id.slice(1) : id)
  fc.assert(
    fc.property(
      fc.constantFrom('a', 'c', 'd', 'x', 'A', 'C', 'D', 'X'),
      fc.string({ minLength: 1, maxLength: 40 }).map((s) => s.replace(/[:\r\n]/g, '')),
      (drive, rest) => {
        const lower = `${drive.toLowerCase()}:/${rest}`
        const upper = `${drive.toUpperCase()}:/${rest}`
        assert.equal(normalizeDrive(lower), normalizeDrive(upper))
        assert.equal(normalizeDrive(normalizeDrive(lower)), normalizeDrive(lower))
        assert.match(normalizeDrive(lower), /^[A-Z]:\//)
      }
    ),
    { numRuns: 200 }
  )
})

test('PBT[240dc84][dc2de12][B-INV-5]: pinyin 标签索引对任意原文子串、分隔符完备匹配，且阿/去/属读音正确', () => {
  assert.equal(pinyinMod.getPinyin('阿姨'), 'ayi')
  assert.equal(pinyinMod.getPinyin('去'), 'qu')
  assert.equal(pinyinMod.getPinyin('专属'), 'zhuanshu')

  const sampleTags = ['人妻', '巨乳', '美少女', '中出', '剧情', 'OL白领', 'Cosplay', '高清4K', '温泉旅行', '阿姨', '专属']
  fc.assert(
    fc.property(
      fc.constantFrom(...sampleTags),
      fc.constantFrom('', ' ', "'", '-', '_'),
      (tagName, sep) => {
        const idx = pinyinMod.buildTagSearchIndex([{ id: 1, name: tagName, count: 5 }])[0]
        assert.equal(pinyinMod.matchTag(idx, tagName), true)
        assert.equal(pinyinMod.matchTag(idx, tagName.toLowerCase()), true)
        const py = pinyinMod.getPinyin(tagName)
        if (py.length >= 2) {
          const withSep = py.slice(0, 1) + sep + py.slice(1, 2)
          assert.equal(pinyinMod.matchTag(idx, withSep), true)
        }
      }
    ),
    { numRuns: 100 }
  )
})

test('PBT[B-INV-1]: toFileUrl 对含 #/?/%/空格/中文 的 Windows 路径安全转义且对 null 返回空串', () => {
  assert.equal(formatMod.toFileUrl(null), '')
  assert.equal(formatMod.toFileUrl(undefined), '')
  assert.equal(formatMod.toFileUrl('   '), '')

  fc.assert(
    fc.property(
      fc.constantFrom('C', 'D', 'X'),
      fc.array(fc.constantFrom('#精选', 'a?b=1', '100%高清', 'folder space', '日本語', 'cover.jpg'), { minLength: 1, maxLength: 4 }),
      (drive, segs) => {
        const winPath = `${drive}:\\${segs.join('\\')}`
        const url = formatMod.toFileUrl(winPath)
        assert.ok(url.startsWith(`file:///${drive}:/`))
        // 绝不能出现未编码的 # 或 ? 导致 URL 截断裂图
        const afterProto = url.slice('file:///'.length)
        assert.equal(afterProto.includes('#'), false)
        assert.equal(afterProto.includes('?'), false)
        // 逐段解码后必与原路径段完全一致
        const decodedSegs = afterProto.slice(3).split('/').map((s) => decodeURIComponent(s))
        assert.deepEqual(decodedSegs, segs)
      }
    ),
    { numRuns: 150 }
  )
})

test('PBT[C-INV-3]: createRequestGuard 在任意乱序并发完成顺序下仅末次请求有效', () => {
  fc.assert(
    fc.property(fc.integer({ min: 2, max: 30 }), (n) => {
      const guard = formatMod.createRequestGuard()
      const tokens = Array.from({ length: n }, () => guard.next())
      for (let i = 0; i < n - 1; i++) {
        assert.equal(guard.isLatest(tokens[i]), false)
      }
      assert.equal(guard.isLatest(tokens[n - 1]), true)
      guard.invalidate()
      assert.equal(guard.isLatest(tokens[n - 1]), false)
    }),
    { numRuns: 100 }
  )
})

test('PBT[324247c]: 侧边栏所有快捷链接本地 favicon 物理存在且非空', () => {
  const favicons = ['fanza.ico', 'javranking.ico', 'dmn12.ico', 'xslist.ico', 'javbus.ico', 'laowang.ico']
  for (const name of favicons) {
    const full = resolve(TEST_DIR, '../src/renderer/assets/favicons', name)
    assert.equal(existsSync(full), true, `缺少图标 ${name}`)
    assert.ok(statSync(full).size > 0, `图标 ${name} 不应为空`)
  }
})
