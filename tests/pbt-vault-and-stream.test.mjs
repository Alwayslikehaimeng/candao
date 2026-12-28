import test from 'node:test'
import assert from 'node:assert/strict'
import * as fc from 'fast-check'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { loadTsModule } from './helpers/load-ts.mjs'

const cryptoMod = loadTsModule('src/main/vault/crypto.ts')
const probeMod = loadTsModule('src/main/workflow/video-probe.ts')

test('PBT[00bb386][V-INV-1]: AES-256-CTR 分段加密对合性 + 任意非对齐 Range 切片恒等 + 128-bit 进位边界', () => {
  const CHUNK = 64 // 缩小分块以快速穷举所有头/中/尾边界
  fc.assert(
    fc.property(
      fc.uint8Array({ minLength: 0, maxLength: CHUNK * 4 + 19 }),
      fc.uint8Array({ minLength: 32, maxLength: 32 }),
      fc.boolean(), // 是否构造低 64 位即将溢出进位到高 64 位的极端 IV
      fc.uint8Array({ minLength: 16, maxLength: 16 }),
      fc.integer({ min: 0, max: 300 }),
      fc.integer({ min: 0, max: 300 }),
      (plainArr, keyArr, extremeCarry, ivArr, r1, r2) => {
        const plain = Buffer.from(plainArr)
        const key = Buffer.from(keyArr)
        const iv = Buffer.from(ivArr)
        if (extremeCarry) {
          // 让低 64 位仅距 2^64-1 差 1~2 个块，强迫触发 64->128 bit 进位
          iv.writeBigUInt64BE((1n << 64n) - 2n, 8)
        }
        const layout = cryptoMod.computeCryptoLayout(plain.length, CHUNK)

        // 全量加密
        const encrypted = cryptoMod.transformVideoSlice(plain, 0, key, iv, layout)
        // 对合性：再加密一次必逐字节还原
        const roundtrip = cryptoMod.transformVideoSlice(encrypted, 0, key, iv, layout)
        assert.deepEqual(roundtrip, plain)

        // 任意合法切片 [start, end) 局部解密恒等于原明文切片
        if (plain.length > 0) {
          const a = r1 % plain.length
          const b = r2 % plain.length
          const start = Math.min(a, b)
          const end = Math.max(a, b) + 1
          const decSlice = cryptoMod.transformVideoSlice(encrypted.subarray(start, end), start, key, iv, layout)
          assert.deepEqual(decSlice, plain.subarray(start, end))
        }
      }
    ),
    { numRuns: 300 }
  )
})

test('PBT[00bb386]: AES-256-GCM 恢复清单任意 JSON 往返恒等，单比特篡改必返回 null', () => {
  fc.assert(
    fc.property(
      fc.record({
        version: fc.constant(1),
        masterKeyHex: fc.string({ minLength: 8, maxLength: 64 }),
        entries: fc.array(fc.record({ code: fc.string({ minLength: 1, maxLength: 20 }), size: fc.nat() }), { maxLength: 10 })
      }),
      fc.uint8Array({ minLength: 32, maxLength: 32 }),
      fc.nat(),
      (rawPayload, keyArr, flipIdx) => {
        const payload = JSON.parse(JSON.stringify(rawPayload))
        const key = Buffer.from(keyArr)
        const blob = cryptoMod.encryptManifestJson(payload, key)
        assert.deepEqual(cryptoMod.decryptManifestJson(blob, key), payload)

        // 翻转任意 1 个比特必须校验失败返回 null
        const tampered = Buffer.from(blob)
        tampered[flipIdx % tampered.length] ^= 1 << (flipIdx % 8)
        assert.equal(cryptoMod.decryptManifestJson(tampered, key), null)
      }
    ),
    { numRuns: 150 }
  )
})

test('PBT[00bb386]: 加密视频内存采样迅雷 CID 与明文文件 computeXunleiCid 跨全尺寸恒等', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'candao-pbt-vcid-'))
  try {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 140000 }),
        fc.uint8Array({ minLength: 32, maxLength: 32 }),
        fc.uint8Array({ minLength: 16, maxLength: 16 }),
        async (size, keyArr, ivArr) => {
          const plain = Buffer.allocUnsafe(size)
          for (let i = 0; i < size; i++) plain[i] = (i * 131 + size) & 0xff
          const key = Buffer.from(keyArr)
          const iv = Buffer.from(ivArr)
          const layout = cryptoMod.computeCryptoLayout(size, 25000)

          const plainPath = join(dir, `p_${size}.mp4`)
          const encPath = join(dir, `e_${size}.zip`)
          writeFileSync(plainPath, plain)
          writeFileSync(encPath, cryptoMod.transformVideoSlice(plain, 0, key, iv, layout))

          const plainCid = await probeMod.computeXunleiCid(plainPath)
          const decCid = cryptoMod.computeDecryptedXunleiCid(encPath, key, iv, layout)
          assert.equal(decCid, plainCid)
        }
      ),
      { numRuns: 30 }
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('PBT[V-INV-3]: discoverAssociatedSubtitles 严格词边界，绝不把 ABC-10.srt 误吞给 ABC-1.mp4', () => {
  const disguiseMod = loadTsModule('src/main/vault/disguise.ts')
  const dir = mkdtempSync(join(tmpdir(), 'candao-pbt-disguise-'))
  try {
    const vid = join(dir, 'ABC-10.mp4')
    writeFileSync(vid, 'v')
    writeFileSync(join(dir, 'ABC-10.srt'), 'ok1')
    writeFileSync(join(dir, 'ABC-10_translated.srt'), 'ok2')
    writeFileSync(join(dir, 'ABC-100.srt'), 'other1')
    writeFileSync(join(dir, 'ABC-101.srt'), 'other2')

    const found = disguiseMod.discoverAssociatedSubtitles(vid, 'ABC-10')
    assert.equal(found.length, 2)
    assert.equal(found.some((p) => p.includes('ABC-100') || p.includes('ABC-101')), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('PBT[V-INV-5]: VaultStreamServer 对非法 Range: bytes=- 与 bytes=-0 严格返回 416', async () => {
  const http = await import('node:http')
  const streamMod = loadTsModule('src/main/vault/stream-server.ts')
  const dir = mkdtempSync(join(tmpdir(), 'candao-pbt-range-'))
  const server = new streamMod.VaultStreamServer()
  try {
    const p = join(dir, 'f.zip')
    writeFileSync(p, Buffer.alloc(1024, 0x41))
    const key = Buffer.from(cryptoMod.generateMasterKeyHex(), 'hex')
    server.setMasterKey(key)
    await server.start()
    const sess = server.issueSession({
      videoId: 1,
      vaultPath: p,
      originalFilename: 'a.mp4',
      originalExt: '.mp4',
      fileSize: 1024,
      ivHex: cryptoMod.generateRandomIvHex(),
      headSize: 1024,
      tailSize: 0,
      subtitles: []
    })
    for (const badRange of ['bytes=-', 'bytes=-0', 'bytes=2000-3000', 'bytes=500-100']) {
      const status = await new Promise((resolve, reject) => {
        const req = http.default.get(sess.videoUrl, { headers: { Range: badRange } }, (res) => {
          res.resume()
          resolve(res.statusCode)
        })
        req.on('error', reject)
      })
      assert.equal(status, 416, `非法 Range "${badRange}" 必须返回 416`)
    }
  } finally {
    server.stop()
    rmSync(dir, { recursive: true, force: true })
  }
})
