import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { loadTsModule } from './helpers/load-ts.mjs'

async function createEnv() {
  const dir = mkdtempSync(join(tmpdir(), 'candao-ranking-maker-id-'))
  const electronMock = { app: { getPath: () => dir } }
  const schemaMod = loadTsModule('src/main/database/schema.ts', { electron: electronMock })
  const rankingMod = loadTsModule('src/main/database/ranking-db.ts', {
    electron: electronMock,
    './schema': schemaMod
  })
  await schemaMod.initDatabase()
  return {
    dir,
    schemaMod,
    rankingMod,
    cleanup: () => rmSync(dir, { recursive: true, force: true })
  }
}

test('中转合并回填已有作品 maker_id，且不以 null 覆盖已有非空 maker_id；本地抓取亦保留已有 maker_id', async () => {
  const env = await createEnv()
  try {
    const { schemaMod, rankingMod } = env
    const db = schemaMod.getDb()

    // 模拟升级前已存在的老作品行（maker_id 为 NULL）
    db.run('INSERT INTO ranking_works (id, title) VALUES (?, ?)', ['snos00377', '旧标题甲'])
    db.run('INSERT INTO ranking_works (id, title) VALUES (?, ?)', ['h_086euud00091', '旧标题乙'])
    db.run('INSERT INTO ranking_works (id, title) VALUES (?, ?)', ['1sods00074', '旧标题丙'])
    db.run('INSERT INTO ranking_works (id, maker_id, title) VALUES (?, ?, ?)', ['local00001', 'LOCAL-001', '本地已补齐'])
    assert.equal(rankingMod.needsMakerIdRelayBackfill(), false) // 因为 local00001 已有值

    // 先验证全是 null 时 needsMakerIdRelayBackfill 为 true
    db.run('UPDATE ranking_works SET maker_id = NULL')
    assert.equal(rankingMod.needsMakerIdRelayBackfill(), true)
    db.run("UPDATE ranking_works SET maker_id = 'LOCAL-001' WHERE id = 'local00001'")

    const pkg = {
      generated_at: '2026-12-29T16:53:49Z',
      format_version: 2,
      works: {
        snos00377: { title: '新标题甲', makerId: 'SNOS-377', actresses: [], genres: [] },
        h_086euud00091: { title: '新标题乙', makerId: 'EUUD-91', actresses: [], genres: [] },
        '1sods00074': { title: '新标题丙', makerId: 'SODS-074', actresses: [], genres: [] },
        local00001: { title: '本地已补齐', makerId: null, actresses: [], genres: [] },
        yuj00044: { title: '下架无品番', makerId: null, actresses: [], genres: [] }
      },
      snapshots: [
        {
          windowEndUtc: '2026-12-29T16:40:00Z',
          fetchedAtUtc: '2026-12-29T16:41:00Z',
          items: [
            [1, 'snos00377', 1000, 4.5, 10, 1980, 2980, null, null],
            [2, 'h_086euud00091', 900, 4.2, 8, 1500, 2000, null, null],
            [3, '1sods00074', 800, null, null, null, null, null, null],
            [4, 'local00001', 700, null, null, null, null, null, null],
            [5, 'yuj00044', 600, null, null, null, null, null, null]
          ]
        }
      ],
      translations: { titles: {}, genres: {}, actresses: {} }
    }

    rankingMod.mergeRelayPackage(pkg)
    assert.equal(rankingMod.needsMakerIdRelayBackfill(), false)

    // 模拟本地再次抓到同一批作品（榜单查询不含 makerId），不能把已有 maker_id 冲成 NULL
    rankingMod.saveLocalRankingSnapshot(
      '2026-12-29T16:50:00Z',
      '2026-12-29T16:51:00Z',
      [
        {
          id: 'snos00377',
          title: '本地刷新标题甲',
          actresses: [],
          genres: [],
          packageMedium: '',
          packageLarge: '',
          url: 'https://video.dmm.co.jp/av/content/?id=snos00377',
          exclusive: false,
          releaseStatus: 'RELEASED'
        }
      ],
      [
        {
          rank: 1,
          workId: 'snos00377',
          wishlist: 1050,
          reviewAvg: 4.5,
          reviewTotal: 11,
          priceEffective: 1980,
          priceRegular: 2980,
          saleName: null,
          saleEndAt: null
        }
      ]
    )

    const { report } = rankingMod.getLatestRealtimeSnapshot({ isLive: false, fallbackError: null })
    assert.equal(report.items[0].work.id, 'snos00377')
    assert.equal(report.items[0].work.makerId, 'SNOS-377')
    assert.equal(report.items[0].work.displayCode, 'SNOS-377')

    // 检查所有行的 maker_id 与 displayCode
    const rows = db.exec('SELECT id, maker_id FROM ranking_works ORDER BY id')[0].values
    const byId = new Map(rows.map(([id, m]) => [String(id), m ? String(m) : null]))
    assert.equal(byId.get('snos00377'), 'SNOS-377')
    assert.equal(byId.get('h_086euud00091'), 'EUUD-91')
    assert.equal(byId.get('1sods00074'), 'SODS-074')
    assert.equal(byId.get('local00001'), 'LOCAL-001')
    assert.equal(byId.get('yuj00044'), null)

    // maker_id 为空时 displayCode 原样回退配信 id，不编造
    assert.equal(rankingMod.formatDisplayCode('yuj00044', null), 'yuj00044')
    assert.equal(rankingMod.formatDisplayCode('h_086euud00091', null), 'h_086euud00091')
    assert.equal(rankingMod.formatDisplayCode('h_086euud00091', 'EUUD-91'), 'EUUD-91')
  } finally {
    env.cleanup()
  }
})

test('已入库比对优先用 makerId 归一化匹配（可命中带前缀配信 id 的作品），缺失 makerId 时回退配信 id', async () => {
  const env = await createEnv()
  try {
    const { schemaMod, rankingMod } = env
    const db = schemaMod.getDb()

    // 媒体库中存在 EUUD-091（与 makerId EUUD-91 归一化一致，但与配信 id h_086euud00091 不同）
    db.run(
      "INSERT INTO videos (code, category, title, file_path) VALUES ('EUUD-091', 'av', '库内甲', 'C:/v1.mp4')"
    )
    // 媒体库中存在 SNOS-377
    db.run(
      "INSERT INTO videos (code, category, title, file_path) VALUES ('SNOS-377', 'av', '库内乙', 'C:/v2.mp4')"
    )
    const v1Id = Number(db.exec("SELECT id FROM videos WHERE code='EUUD-091'")[0].values[0][0])
    const v2Id = Number(db.exec("SELECT id FROM videos WHERE code='SNOS-377'")[0].values[0][0])

    db.run(
      "INSERT INTO ranking_works (id, maker_id, title) VALUES ('h_086euud00091', 'EUUD-91', '日文甲')"
    )
    db.run(
      "INSERT INTO ranking_works (id, maker_id, title) VALUES ('snos00377', NULL, '日文乙')"
    )
    db.run(
      "INSERT INTO ranking_snapshots (window_end_utc, fetched_at_utc, source) VALUES ('2026-12-29T16:40:00Z', '2026-12-29T16:41:00Z', 'relay')"
    )
    db.run(
      "INSERT INTO ranking_items (window_end_utc, rank, work_id) VALUES ('2026-12-29T16:40:00Z', 1, 'h_086euud00091')"
    )
    db.run(
      "INSERT INTO ranking_items (window_end_utc, rank, work_id) VALUES ('2026-12-29T16:40:00Z', 2, 'snos00377')"
    )

    const { report } = rankingMod.getLatestRealtimeSnapshot({ isLive: false, fallbackError: null })
    const w1 = report.items.find((i) => i.work.id === 'h_086euud00091').work
    const w2 = report.items.find((i) => i.work.id === 'snos00377').work

    assert.equal(w1.displayCode, 'EUUD-91')
    assert.equal(w1.libraryVideoId, v1Id)
    assert.equal(w2.displayCode, 'snos00377')
    assert.equal(w2.libraryVideoId, v2Id)
  } finally {
    env.cleanup()
  }
})

test('fetchMakerContentIds 批量别名查询容忍部分 null 与部分 GraphQL errors', async () => {
  const capturedBodies = []
  const crawlerMod = loadTsModule('src/main/ranking/fanza-ranking-crawler.ts', {
    '../utils/proxy': { resolveEffectiveProxy: async () => undefined },
    '../database/ranking-db': {
      hasRankingSnapshot: () => false,
      saveLocalRankingSnapshot: () => ({ skipped: false, itemCount: 0 })
    },
    '../utils/http': {
      httpPostJson: async (_url, body) => {
        capturedBodies.push(body)
        return {
          status: 200,
          data: {
            data: {
              a0: { id: 'snos00377', makerContentId: 'SNOS-377' },
              a1: { id: 'h_086euud00091', makerContentId: 'EUUD-91' },
              a2: null
            },
            errors: [{ message: 'Content not found', path: ['a2'] }]
          }
        }
      }
    }
  })

  const map = await crawlerMod.fetchMakerContentIds(['snos00377', 'h_086euud00091', 'yuj00044'])
  assert.equal(capturedBodies.length, 1)
  assert.match(capturedBodies[0].query, /a0: ppvContent\(id: "snos00377"\) \{ id makerContentId \}/)
  assert.equal(map.get('snos00377'), 'SNOS-377')
  assert.equal(map.get('h_086euud00091'), 'EUUD-91')
  assert.equal(map.get('yuj00044'), null)
})
