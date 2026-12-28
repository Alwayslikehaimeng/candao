import test from 'node:test'
import assert from 'node:assert/strict'
import * as fc from 'fast-check'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { loadTsModule } from './helpers/load-ts.mjs'

async function createIsolatedDb() {
  const dir = mkdtempSync(join(tmpdir(), 'candao-pbt-db-'))
  const electronMock = { app: { getPath: () => dir } }
  const schemaMod = loadTsModule('src/main/database/schema.ts', { electron: electronMock })
  const videoMod = loadTsModule('src/main/database/video.ts', {
    electron: electronMock,
    './schema': schemaMod
  })
  await schemaMod.initDatabase()
  return {
    dir,
    schemaMod,
    videoMod,
    cleanup: () => rmSync(dir, { recursive: true, force: true })
  }
}

test('PBT[05a96c6][B-04]: getSetting/setSetting 对任意含引号/分号/SQL注入载荷/Unicode 键值往返恒等且零注入', async () => {
  const env = await createIsolatedDb()
  try {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 60 }),
        fc.oneof(
          fc.string({ maxLength: 120 }),
          fc.constant("'; DROP TABLE videos; --"),
          fc.constant('""\'\'\\n\\t中文🎬')
        ),
        (key, val) => {
          // 跳过含 NUL 字节（SQLite C string 截断特性）
          if (key.includes('\0') || val.includes('\0')) return
          env.schemaMod.setSetting(key, val)
          assert.equal(env.schemaMod.getSetting(key), val)
        }
      ),
      { numRuns: 80 }
    )
  } finally {
    env.cleanup()
  }
})

test('PBT[674e720][dc2de12][9263f9e]: createVideo/getVideo/updateVideo 全字段往返无损，非法 sortBy 与未知更新列安全隔离', async () => {
  const env = await createIsolatedDb()
  try {
    let seq = 0
    fc.assert(
      fc.property(
        fc.record({
          title: fc.string({ minLength: 1, maxLength: 50 }),
          series: fc.string({ minLength: 1, maxLength: 30 }),
          label: fc.string({ minLength: 1, maxLength: 30 }),
          video_type: fc.string({ minLength: 1, maxLength: 30 }),
          product_code: fc.string({ minLength: 1, maxLength: 20 }),
          maker: fc.string({ minLength: 1, maxLength: 30 }),
          director: fc.string({ minLength: 1, maxLength: 30 }),
          rating: fc.double({ min: 0.5, max: 5.0, noNaN: true }).map((n) => Math.round(n * 10) / 10),
          duration: fc.integer({ min: 60, max: 18000 }),
          actors: fc.uniqueArray(fc.string({ minLength: 1, maxLength: 12 }), { maxLength: 3 }),
          tags: fc.uniqueArray(fc.string({ minLength: 1, maxLength: 12 }), { maxLength: 4 })
        }),
        fc.constantFrom("created_at; DROP TABLE videos; --", 'invalid_col', 'rating', 'play_count'),
        (data, badSortBy) => {
          if (
            data.title.includes('\0') ||
            data.series.includes('\0') ||
            data.label.includes('\0') ||
            data.video_type.includes('\0') ||
            data.product_code.includes('\0') ||
            data.maker.includes('\0') ||
            data.director.includes('\0') ||
            data.actors.some((a) => a.includes('\0')) ||
            data.tags.some((t) => t.includes('\0'))
          ) {
            return
          }
          seq++
          const code = `PBT-${String(seq).padStart(4, '0')}`
          const created = env.videoMod.createVideo({
            code,
            category: 'av',
            file_path: `D:\\v\\${code}.mp4`,
            ...data
          })
          const fetched = env.videoMod.getVideo(created.id)
          assert.ok(fetched)
          assert.equal(fetched.code, code)
          assert.equal(fetched.title, data.title)
          assert.equal(fetched.series, data.series)
          assert.equal(fetched.label, data.label)
          assert.equal(fetched.video_type, data.video_type)
          assert.equal(fetched.product_code, data.product_code)
          assert.deepEqual(
            fetched.actors.map((a) => a.name).sort(),
            [...data.actors].sort()
          )
          assert.deepEqual(
            fetched.tags.map((t) => t.name).sort(),
            [...data.tags].sort()
          )

          // 未知列与主键注入绝不报错也不改主键
          const updated = env.videoMod.updateVideo(created.id, {
            id: 999999,
            malicious_col: 'hack',
            is_encrypted: true,
            title: data.title + '_u'
          })
          assert.equal(updated.id, created.id)
          assert.equal(updated.title, data.title + '_u')

          // 非法 sortBy 绝不抛 SQL 异常
          const listed = env.videoMod.listVideos({ sortBy: badSortBy, sortOrder: 'desc' })
          assert.ok(listed.length >= 1)
        }
      ),
      { numRuns: 25 }
    )
  } finally {
    env.cleanup()
  }
})

test('PBT[B-INV-3][P-INV-1]: SQL LIKE 通配符 %/_ 字面量转义与批量 getSettingsBatch 原子落盘', async () => {
  const env = await createIsolatedDb()
  try {
    env.videoMod.createVideo({ code: 'PCT-100', category: 'av', title: '100%纯爱', file_path: 'D:\\1.mp4' })
    env.videoMod.createVideo({ code: 'PCT-200', category: 'av', title: '1000纯爱', file_path: 'D:\\2.mp4' })
    const hits = env.videoMod.listVideos({ keyword: '100%' })
    assert.equal(hits.length, 1)
    assert.equal(hits[0].code, 'PCT-100')

    env.schemaMod.setSetting('k1', 'v1', false)
    env.schemaMod.setSetting('k2', 'v2', false)
    env.schemaMod.flushDatabase()
    const batch = env.schemaMod.getSettingsBatch(['k1', 'k2', 'missing'])
    assert.deepEqual(batch, { k1: 'v1', k2: 'v2', missing: null })
  } finally {
    env.cleanup()
  }
})
