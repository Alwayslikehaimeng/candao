import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { loadTsModule } from './helpers/load-ts.mjs'

const tmpDir = mkdtempSync(join(tmpdir(), 'candao-probe-'))
test.after(() => {
  rmSync(tmpDir, { recursive: true, force: true })
})

function buildMinimalMp4(timescale, duration) {
  // mvhd v0 box (108 bytes total: 8 header + 100 body)
  const mvhd = Buffer.alloc(108)
  mvhd.writeUInt32BE(108, 0)
  mvhd.write('mvhd', 4, 'ascii')
  mvhd.writeUInt8(0, 8) // version 0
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

function buildMinimalAvi(usecPerFrame, totalFrames) {
  const buf = Buffer.alloc(128)
  buf.write('RIFF', 0, 'ascii')
  buf.write('AVI ', 8, 'ascii')
  buf.write('avih', 32, 'ascii')
  buf.writeUInt32LE(56, 36)
  buf.writeUInt32LE(usecPerFrame, 40) // offset +8 from 'avih'
  buf.writeUInt32LE(totalFrames, 56)  // offset +24 from 'avih'
  return buf
}

test('computeXunleiCid: 文件小于 60KB 时计算全文件 SHA1 大写', async () => {
  const { computeXunleiCid } = loadTsModule('src/main/workflow/video-probe.ts')
  const file = join(tmpDir, 'small.bin')
  const content = Buffer.from('hello xunlei cid small file test')
  writeFileSync(file, content)

  const expected = createHash('sha1').update(content).digest('hex').toUpperCase()
  const actual = await computeXunleiCid(file)
  assert.equal(actual, expected)
})

test('computeXunleiCid: 文件大于 60KB 时抽样 头/1/3/尾 各 20480B 计算 SHA1 大写', async () => {
  const { computeXunleiCid } = loadTsModule('src/main/workflow/video-probe.ts')
  const file = join(tmpDir, 'large.bin')
  const size = 200_000
  const buf = Buffer.alloc(size)
  for (let i = 0; i < size; i++) buf[i] = (i * 31) & 0xff
  writeFileSync(file, buf)

  const block = 0x5000
  const mid = Math.floor(size / 3)
  const expected = createHash('sha1')
    .update(buf.subarray(0, block))
    .update(buf.subarray(mid, mid + block))
    .update(buf.subarray(size - block, size))
    .digest('hex')
    .toUpperCase()

  const actual = await computeXunleiCid(file)
  assert.equal(actual, expected)
})

test('probeExactVideoDuration: MP4 精确解析浮点时长（不整数取整）', async () => {
  const { probeExactVideoDuration } = loadTsModule('src/main/workflow/video-probe.ts')
  const file = join(tmpDir, 'sample.mp4')
  writeFileSync(file, buildMinimalMp4(1000, 7183420))

  const dur = await probeExactVideoDuration(file)
  assert.ok(dur !== null)
  assert.ok(Math.abs(dur - 7183.42) < 0.001, `expected ~7183.42, got ${dur}`)
})

test('probeExactVideoDuration: AVI 精确解析浮点时长', async () => {
  const { probeExactVideoDuration } = loadTsModule('src/main/workflow/video-probe.ts')
  const file = join(tmpDir, 'sample.avi')
  writeFileSync(file, buildMinimalAvi(40000, 3000)) // 120.0s

  const dur = await probeExactVideoDuration(file)
  assert.ok(dur !== null)
  assert.ok(Math.abs(dur - 120.0) < 0.001, `expected 120.0, got ${dur}`)
})

test('不存在的文件均安全返回 null', async () => {
  const { computeXunleiCid, probeExactVideoDuration } = loadTsModule('src/main/workflow/video-probe.ts')
  const missing = join(tmpDir, 'not-exists.mp4')
  assert.equal(await computeXunleiCid(missing), null)
  assert.equal(await probeExactVideoDuration(missing), null)
})
