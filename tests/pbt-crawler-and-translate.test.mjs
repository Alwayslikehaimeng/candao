import test from 'node:test'
import assert from 'node:assert/strict'
import * as fc from 'fast-check'
import { loadTsModule } from './helpers/load-ts.mjs'

const tagDictMod = loadTsModule('src/main/crawler/tag-dict.ts')

test('PBT[0fafbbc][d8f962b]: translateTagsSync 输出无空串、无重复、无广告噪声且严格幂等', () => {
  const samplePool = [
    ...Object.keys(tagDictMod.TAG_DICT).slice(0, 40),
    'サンプル動画',
    'S1キャンペーン30%OFF第12弾',
    'セール対象作品',
    '  巨乳  ',
    '  ',
    '',
    '自定义标签A',
    '自定义标签B'
  ]
  fc.assert(
    fc.property(fc.array(fc.constantFrom(...samplePool), { maxLength: 30 }), (rawTags) => {
      const once = tagDictMod.translateTagsSync(rawTags, true)
      // 无空串、无首尾空白、无重复
      for (const t of once) {
        assert.ok(t.length > 0 && t === t.trim())
        assert.equal(tagDictMod.isAdOrCampaignTag(t), false)
      }
      assert.equal(new Set(once).size, once.length)
      // 幂等性
      const twice = tagDictMod.translateTagsSync(once, true)
      assert.deepEqual(twice, once)
    }),
    { numRuns: 200 }
  )
})

test('PBT[f2f3039]: translateCrawlResult 在推理模型耗尽 max_tokens 时自动加大上限重试，且异常时永不丢失原标题', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.constantFrom(
        '夏の海辺で出会った美少女との特別な一日',
        '新人デビュー作品ハイビジョン完全収録'
      ),
      fc.constantFrom('length_then_ok', 'always_fail', 'with_think_tags'),
      async (jpTitle, mode) => {
        const calls = []
        const httpMock = {
          httpPostJson: async (_url, body) => {
            calls.push(body)
            if (mode === 'always_fail') {
              throw new Error('HTTP 502 Bad Gateway')
            }
            if (mode === 'length_then_ok' && calls.length === 1) {
              return { status: 200, headers: {}, data: { choices: [{ message: { content: '' }, finish_reason: 'length' }] } }
            }
            const jsonOut = JSON.stringify({ title: '夏日海边邂逅美少女的特别一天' })
            const content =
              mode === 'with_think_tags'
                ? `<think>内部推理过程\n多行思考</think>\n${jsonOut}`
                : jsonOut
            return { status: 200, headers: {}, data: { choices: [{ message: { content }, finish_reason: 'stop' }] } }
          }
        }
        const aiMod = loadTsModule('src/main/utils/ai-translate.ts', {
          './http': httpMock,
          './ollama-manager': { acquireOllama: async () => () => {} }
        })
        aiMod.setApiBase('https://api.example.com/v1')
        aiMod.setApiKey('sk-test')
        aiMod.setModel('deepseek-reasoner')
        aiMod.setPromptMode('general')

        const res = await aiMod.translateCrawlResult({
          title: jpTitle,
          cover_url: '',
          sample_image_urls: [],
          release_date: null,
          duration: null,
          actors: [],
          director: null,
          maker: null,
          tags: ['巨乳', 'S1キャンペーン30%OFF'],
          rating: null,
          description: null
        })

        assert.ok(res.title.length > 0, '任何模式下绝不返回空标题')
        assert.equal(res.title.includes('<think>'), false)
        if (mode === 'length_then_ok') {
          assert.equal(calls.length, 2, 'finish_reason=length 空响应必须触发二次加大上限重试')
          assert.ok(calls[1].max_tokens >= Math.max(calls[0].max_tokens * 2, 3000))
        }
        if (mode === 'always_fail') {
          assert.equal(res.title, jpTitle, '翻译失败必须完整保留原日文标题')
          assert.ok(res.translation_warning)
        }
      }
    ),
    { numRuns: 30 }
  )
})
