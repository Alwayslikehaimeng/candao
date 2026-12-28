import test from 'node:test'
import assert from 'node:assert/strict'
import * as fc from 'fast-check'
import { loadTsModule } from './helpers/load-ts.mjs'

const { shuffle, buildPool, takeFromBag, recordPlay } = loadTsModule('src/main/utils/shuffle-bag.ts')

test('PBT[133ee5e]: shuffle 与 buildPool 严格保持元素多重集守恒且不修改输入数组', () => {
  fc.assert(
    fc.property(
      fc.uniqueArray(fc.integer({ min: 1, max: 100000 }), { minLength: 0, maxLength: 150 }),
      fc.array(fc.integer({ min: 1, max: 100000 }), { maxLength: 30 }),
      (ids, recent) => {
        const snapshot = [...ids]
        const s = shuffle(ids)
        assert.deepEqual(ids, snapshot, 'shuffle 绝不能原地修改输入')
        assert.equal(s.length, ids.length)
        assert.deepEqual([...s].sort((a, b) => a - b), [...ids].sort((a, b) => a - b))

        const pool = buildPool(ids, recent)
        assert.deepEqual(ids, snapshot, 'buildPool 绝不能原地修改输入')
        assert.equal(pool.length, ids.length)
        assert.deepEqual([...pool].sort((a, b) => a - b), [...ids].sort((a, b) => a - b))
      }
    ),
    { numRuns: 200 }
  )
})

test('PBT[133ee5e]: N>=4 且存在非最近播放元素时，buildPool 首元素 100% 避开最近 5 条', () => {
  fc.assert(
    fc.property(
      fc.uniqueArray(fc.integer({ min: 1, max: 500 }), { minLength: 4, maxLength: 100 }),
      fc.uniqueArray(fc.integer({ min: 1, max: 500 }), { minLength: 1, maxLength: 15 }),
      (ids, recent) => {
        const recentTop5 = new Set(recent.slice(0, 5))
        const hasNonRecent = ids.some((id) => !recentTop5.has(id))
        const pool = buildPool(ids, recent)
        if (hasNonRecent) {
          assert.equal(recentTop5.has(pool[0]), false, '新池首元素必须确定性避开最近 5 条')
        } else {
          // 全部都在 recentTop5 中时应安全退化，不死循环不丢元素
          assert.equal(pool.length, ids.length)
        }
      }
    ),
    { numRuns: 300 }
  )
})

test('PBT[133ee5e]: takeFromBag 精确过滤失效 ID 且耗尽后池为空', () => {
  fc.assert(
    fc.property(
      fc.uniqueArray(fc.integer({ min: 1, max: 500 }), { minLength: 0, maxLength: 80 }),
      fc.func(fc.boolean()),
      (ids, pred) => {
        const validSet = new Set(ids.filter((id) => pred(id)))
        const bag = { pool: [...ids], key: 'k', recentlyPlayed: [] }
        const taken = []
        while (true) {
          const next = takeFromBag(bag, (id) => validSet.has(id))
          if (next === null) break
          taken.push(next)
        }
        assert.equal(bag.pool.length, 0)
        assert.deepEqual(taken, ids.filter((id) => validSet.has(id)))
      }
    ),
    { numRuns: 200 }
  )
})

test('PBT[133ee5e]: recordPlay 恒满足首元素为最新、无重复、长度不超过 limit', () => {
  fc.assert(
    fc.property(
      fc.array(fc.integer({ min: 1, max: 30 }), { minLength: 1, maxLength: 60 }),
      fc.integer({ min: 1, max: 20 }),
      (seq, limit) => {
        let recent = []
        for (const id of seq) {
          recent = recordPlay(recent, id, limit)
          assert.equal(recent[0], id)
          assert.ok(recent.length <= limit)
          assert.equal(new Set(recent).size, recent.length)
        }
      }
    ),
    { numRuns: 200 }
  )
})
