import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { loadTsModule } from './helpers/load-ts.mjs'

async function createEnv() {
  const dir = mkdtempSync(join(tmpdir(), 'candao-ranking-title-'))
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

function insertWork(db, id, title, actresses = [], genres = []) {
  db.run('INSERT OR REPLACE INTO ranking_works (id, title, actresses, genres) VALUES (?, ?, ?, ?)', [
    id,
    title,
    JSON.stringify(actresses),
    JSON.stringify(genres)
  ])
}

function insertTranslation(db, kind, sourceText, zhText) {
  db.run('INSERT OR REPLACE INTO ranking_translations (kind, source_text, zh_text) VALUES (?, ?, ?)', [
    kind,
    sourceText,
    zhText
  ])
}

test('标题质量门槛：长度不超过3或假名占比超过30%才判为不合格', async () => {
  const env = await createEnv()
  try {
    const quality = loadTsModule('src/main/ranking/title-translation-quality.ts')
    assert.equal(quality.isUsableTitleTranslation('完整中文标题'), true)
    assert.equal(quality.isUsableTitleTranslation('测试标'), false)
    assert.equal(quality.isUsableTitleTranslation('  【附  '), false)
    assert.equal(quality.isUsableTitleTranslation(''), false)
    assert.equal(quality.isUsableTitleTranslation('   '), false)
    assert.equal(quality.isUsableTitleTranslation('テストテスト中'), false)
    assert.equal(quality.isUsableTitleTranslation('テスト中文标题'), false)
    // 恰好 30% 假名属于允许范围；只有“超过 30%”才拒绝。
    assert.equal(quality.isUsableTitleTranslation('テスト中文字数标题质'), true)
    assert.equal(quality.analyzeTitleTranslation('テスト中文字数标题质').kanaRatio, 0.3)
    assert.equal(quality.analyzeTitleTranslation('完整中文标题').reason, null)
    assert.equal(quality.analyzeTitleTranslation('测试标').reason, 'too-short')
    assert.equal(quality.analyzeTitleTranslation('テストテスト中').reason, 'kana-ratio')
  } finally {
    env.cleanup()
  }
})

test('榜单标题先按作品id查词典，缺失或品质不合格时回退日文原题键', async () => {
  const env = await createEnv()
  try {
    const { schemaMod, rankingMod } = env
    const db = schemaMod.getDb()
    const works = [
      ['snos00377', '日文の原題甲'],
      ['mird00281', '日文の原題乙', ['桐谷エマ'], ['剧情类']],
      ['sqte00711', '日文の原題丙'],
      ['mida00762', '日文の原題丁'],
      ['eyan00227', '日文の原題戊'],
      ['abcd00123', '日文の原題己']
    ]
    for (const [id, title, actresses, genres] of works) insertWork(db, id, title, actresses, genres)

    insertTranslation(db, 'title', 'snos00377', '按番号查到的中文标题')
    insertTranslation(db, 'title', '日文の原題甲', '按日文原题查到的中文标题')
    insertTranslation(db, 'title', '日文の原題乙', '仅原题键存在的中文译文')
    insertTranslation(db, 'title', 'sqte00711', '【附')
    insertTranslation(db, 'title', '日文の原題丙', '原题可用的完整中文译文')
    insertTranslation(db, 'title', 'mida00762', 'テストテスト中')
    insertTranslation(db, 'title', '日文の原題戊', '妻子的')
    insertTranslation(db, 'title', 'abcd00123', 'テス')
    insertTranslation(db, 'title', '日文の原題己', '番号键失效后的原题译文')
    insertTranslation(db, 'genre', '剧情类', '类别')
    insertTranslation(db, 'actress', '桐谷エマ', '桐谷艾玛')

    const windowEnd = '2026-12-27T20:30:00Z'
    db.run('INSERT INTO ranking_snapshots (window_end_utc, fetched_at_utc, source) VALUES (?, ?, ?)', [
      windowEnd,
      windowEnd,
      'relay'
    ])
    works.forEach(([id], idx) => {
      db.run('INSERT INTO ranking_items (window_end_utc, rank, work_id) VALUES (?, ?, ?)', [
        windowEnd,
        idx + 1,
        id
      ])
    })

    const { report, missing } = rankingMod.getLatestRealtimeSnapshot({ isLive: false, fallbackError: null })
    const view = (id) => report.items.find((item) => item.work.id === id).work

    assert.equal(view('snos00377').titleZh, '按番号查到的中文标题')
    assert.equal(view('mird00281').titleZh, '仅原题键存在的中文译文')
    assert.deepEqual(view('mird00281').genresZh, ['类别'])
    assert.deepEqual(view('mird00281').actressesZh, ['桐谷艾玛'])
    assert.equal(view('sqte00711').titleZh, '原题可用的完整中文译文')
    assert.equal(view('mida00762').titleZh, null)
    assert.equal(view('eyan00227').titleZh, null)
    assert.equal(view('abcd00123').titleZh, '番号键失效后的原题译文')
    assert.deepEqual(new Set(missing.titles), new Set(['日文の原題丁', '日文の原題戊']))
  } finally {
    env.cleanup()
  }
})

test('本地补译写词典前拒绝短标题与高假名标题，演员和类型不受标题门槛影响', async () => {
  const env = await createEnv()
  try {
    const { schemaMod, rankingMod } = env
    const written = rankingMod.saveRankingTranslations([
      { kind: 'title', sourceText: 'bad-short', zhText: '坏译文' },
      { kind: 'title', sourceText: 'bad-kana', zhText: 'テストテスト中' },
      { kind: 'title', sourceText: 'bad-empty', zhText: '   ' },
      { kind: 'title', sourceText: 'good-title', zhText: '完整自然的简体中文标题' },
      { kind: 'genre', sourceText: '恋爱题材', zhText: '恋爱' },
      { kind: 'actress', sourceText: '桐谷エマ', zhText: '桐谷艾玛' }
    ])
    assert.equal(written, 3)

    const db = schemaMod.getDb()
    const rows = schemaMod.getDb().exec(
      "SELECT kind, source_text, zh_text FROM ranking_translations ORDER BY kind, source_text"
    )
    assert.ok(rows.length > 0)
    const stored = db.prepare('SELECT kind, source_text, zh_text FROM ranking_translations')
    try {
      const byKey = new Map()
      while (stored.step()) {
        const row = stored.getAsObject()
        byKey.set(`${row.kind}:${row.source_text}`, row.zh_text)
      }
      assert.equal(byKey.has('title:bad-short'), false)
      assert.equal(byKey.has('title:bad-kana'), false)
      assert.equal(byKey.has('title:bad-empty'), false)
      assert.equal(byKey.get('title:good-title'), '完整自然的简体中文标题')
      assert.equal(byKey.get('genre:恋爱题材'), '恋爱')
      assert.equal(byKey.get('actress:桐谷エマ'), '桐谷艾玛')
    } finally {
      stored.free()
    }

    const overwritten = rankingMod.saveRankingTranslations([
      { kind: 'title', sourceText: 'good-title', zhText: '不应覆盖的另一个完整译文' }
    ])
    assert.equal(overwritten, 0)
    assert.equal(
      db.exec("SELECT zh_text FROM ranking_translations WHERE kind='title' AND source_text='good-title'")[0]
        .values[0][0],
      '完整自然的简体中文标题'
    )
  } finally {
    env.cleanup()
  }
})

test('中转合并先清理三类标题坏行并备份，再同时写入id与原题key，重复合并保持幂等', async () => {
  const env = await createEnv()
  try {
    const { schemaMod, rankingMod } = env
    const db = schemaMod.getDb()
    insertWork(db, 'snos00377', '日文の原題甲')
    insertWork(db, 'mird00281', '日文の原題乙')

    insertTranslation(db, 'title', '短原題', '【附')
    insertTranslation(db, 'title', '高假名原題', 'テストテスト中')
    insertTranslation(db, 'title', '日文の原題甲', '旧模型产出的完整中文标题')
    insertTranslation(db, 'title', '小説の原題丙', '旧模型产出的另一完整中文标题')
    insertTranslation(db, 'title', 'snos00377', '旧译本')
    insertTranslation(db, 'title', '日文の原題乙', '保留的完整中文标题')
    insertTranslation(db, 'title', 'mird00281', '保留按番号的完整中文标题')
    insertTranslation(db, 'genre', '高假名ラベル', 'テストテスト中')
    insertTranslation(db, 'actress', '短い名前', '短')

    const pkg = {
      generated_at: '2026-12-27T20:28:26Z',
      works: {
        snos00377: { title: '日文の原題甲' },
        mukd00001: { title: '小説の原題丙' }
      },
      snapshots: [],
      translations: {
        titles: {
          snos00377: '中转标题甲',
          日文の原題甲: '中转标题甲',
          mukd00001: '中转标题丙',
          小説の原題丙: '中转标题丙',
          日文の原題乙: '中转提供但不覆盖现有原题译文'
        },
        genres: { 新しいジャンル: '新类型' },
        actresses: { 新しい女優: '新演员' }
      }
    }

    const logs = []
    const originalLog = console.log
    let first
    console.log = (...args) => logs.push(args.join(' '))
    try {
      first = rankingMod.mergeRelayPackage(pkg)
    } finally {
      console.log = originalLog
    }
    assert.equal(first.removedBadTranslations, 5)
    assert.ok(logs.some((line) => line.includes('清理坏译文完成，删除 5 行')))
    const backupDir = join(dirname(schemaMod.getDbPath()), 'backups')
    assert.equal(existsSync(backupDir), true)
    assert.equal(readdirSync(backupDir).filter((name) => name.endsWith('.bak')).length, 1)

    const titleRows = db.exec("SELECT source_text, zh_text FROM ranking_translations WHERE kind='title'")
    const titles = new Map(titleRows[0].values.map(([source, zh]) => [String(source), String(zh)]))
    assert.equal(titles.has('短原題'), false)
    assert.equal(titles.has('高假名原題'), false)
    assert.equal(titles.get('snos00377'), '中转标题甲')
    assert.equal(titles.get('日文の原題甲'), '中转标题甲')
    assert.equal(titles.get('mukd00001'), '中转标题丙')
    assert.equal(titles.get('小説の原題丙'), '中转标题丙')
    assert.equal(titles.get('日文の原題乙'), '保留的完整中文标题')
    assert.equal(titles.get('mird00281'), '保留按番号的完整中文标题')
    assert.equal(
      db.exec("SELECT zh_text FROM ranking_translations WHERE kind='genre' AND source_text='高假名ラベル'")[0]
        .values[0][0],
      'テストテスト中'
    )
    assert.equal(
      db.exec("SELECT zh_text FROM ranking_translations WHERE kind='actress' AND source_text='短い名前'")[0]
        .values[0][0],
      '短'
    )

    const second = rankingMod.mergeRelayPackage(pkg)
    assert.equal(second.removedBadTranslations, 0)
    const afterSecond = db.exec("SELECT zh_text FROM ranking_translations WHERE kind='title' AND source_text='日文の原題甲'")
    assert.equal(afterSecond[0].values[0][0], '中转标题甲')
  } finally {
    env.cleanup()
  }
})
