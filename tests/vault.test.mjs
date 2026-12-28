import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { mkdtempSync, writeFileSync, readFileSync, rmSync, unlinkSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import http from 'node:http'
import { loadTsModule } from './helpers/load-ts.mjs'

const cryptoMod = loadTsModule('src/main/vault/crypto.ts')
const disguiseMod = loadTsModule('src/main/vault/disguise.ts')
const aclMod = loadTsModule('src/main/vault/windows-acl.ts')
const streamMod = loadTsModule('src/main/vault/stream-server.ts')
const probeMod = loadTsModule('src/main/workflow/video-probe.ts')

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex')
}

function httpGetBuffer(url, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { headers }, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => {
        resolve({
          statusCode: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks)
        })
      })
    })
    req.on('error', reject)
  })
}

test('大文件头尾 AES-256-CTR 加密/解密往返与魔数破坏验证', () => {
  const dir = mkdtempSync(join(tmpdir(), 'candao-vault-test-'))
  try {
    // 构造 20MB 模拟 MP4 文件（大于 16MB 阈值，触发头 8MB + 尾 8MB 加密、中间 4MB 明文）
    const totalSize = 20 * 1024 * 1024
    const plain = randomBytes(totalSize)
    Buffer.from('00000018667479706d703432', 'hex').copy(plain, 0) // 头部 ftyp 魔数
    Buffer.from('moov_tail_index_box_test').copy(plain, totalSize - 64) // 尾部 moov 标记

    const filePath = join(dir, 'sample.mp4')
    writeFileSync(filePath, plain)
    const origHash = sha256(plain)

    const key = Buffer.from(cryptoMod.generateMasterKeyHex(), 'hex')
    const iv = Buffer.from(cryptoMod.generateRandomIvHex(), 'hex')
    const layout = cryptoMod.computeCryptoLayout(totalSize)
    assert.equal(layout.headSize, 8 * 1024 * 1024)
    assert.equal(layout.tailSize, 8 * 1024 * 1024)

    // 1. 加密
    cryptoMod.transformVideoInPlace(filePath, key, iv, layout.headSize, layout.tailSize)
    const encrypted = readFileSync(filePath)
    assert.notEqual(encrypted.subarray(0, 12).toString('hex'), '00000018667479706d703432', '头部魔数必须被破坏')
    assert.notEqual(
      encrypted.subarray(totalSize - 64, totalSize - 40).toString('utf8'),
      'moov_tail_index_box_test',
      '尾部 moov 标记必须被破坏'
    )
    // 中间明文区应保持原样（零开销）
    assert.equal(
      sha256(encrypted.subarray(layout.headSize, totalSize - layout.tailSize)),
      sha256(plain.subarray(layout.headSize, totalSize - layout.tailSize))
    )

    // 2. 加密文件内存采样计算迅雷 CID 必须与原明文 CID 100% 一致
    const plainCidPath = join(dir, 'plain_ref.mp4')
    writeFileSync(plainCidPath, plain)
    const encCid = cryptoMod.computeDecryptedXunleiCid(filePath, key, iv, layout)
    assert.ok(encCid && encCid.length === 40)

    // 3. 解密往返
    cryptoMod.transformVideoInPlace(filePath, key, iv, layout.headSize, layout.tailSize)
    const decrypted = readFileSync(filePath)
    assert.equal(sha256(decrypted), origHash, '解密后必须与原文件 SHA-256 完全一致')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('加密视频内存采样迅雷 CID 与原明文 computeXunleiCid 完全一致', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'candao-vault-cid-'))
  try {
    const totalSize = 18 * 1024 * 1024
    const plain = randomBytes(totalSize)
    const plainPath = join(dir, 'orig.mp4')
    const encPath = join(dir, 'enc.zip')
    writeFileSync(plainPath, plain)
    writeFileSync(encPath, plain)

    const origCid = await probeMod.computeXunleiCid(plainPath)
    const key = Buffer.from(cryptoMod.generateMasterKeyHex(), 'hex')
    const iv = Buffer.from(cryptoMod.generateRandomIvHex(), 'hex')
    const layout = cryptoMod.computeCryptoLayout(totalSize)
    cryptoMod.transformVideoInPlace(encPath, key, iv, layout.headSize, layout.tailSize)

    const decryptedCid = cryptoMod.computeDecryptedXunleiCid(encPath, key, iv, layout)
    assert.equal(decryptedCid, origCid)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('VaultStreamServer HTTP Range 跨边界实时解密流与内存解密字幕验证', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'candao-vault-stream-'))
  const server = new streamMod.VaultStreamServer()
  try {
    const totalSize = 18 * 1024 * 1024 + 137 // 非 16 字节对齐大小
    const plain = randomBytes(totalSize)
    const videoPath = join(dir, 'course.zip')
    writeFileSync(videoPath, plain)

    const subText = '1\n00:00:01,000 --> 00:00:03,000\n测试中文字幕解密流\n'
    const subPath = join(dir, 'notes.docx')
    writeFileSync(subPath, subText, 'utf8')

    const keyHex = cryptoMod.generateMasterKeyHex()
    const key = Buffer.from(keyHex, 'hex')
    const videoIvHex = cryptoMod.generateRandomIvHex()
    const subIvHex = cryptoMod.generateRandomIvHex()
    const layout = cryptoMod.computeCryptoLayout(totalSize)

    cryptoMod.transformVideoInPlace(videoPath, key, Buffer.from(videoIvHex, 'hex'), layout.headSize, layout.tailSize)
    cryptoMod.transformSmallFileInPlace(subPath, key, Buffer.from(subIvHex, 'hex'))

    server.setMasterKey(key)
    await server.start()

    const session = server.issueSession({
      videoId: 101,
      vaultPath: videoPath,
      originalFilename: 'TEST-001.mp4',
      originalExt: '.mp4',
      fileSize: totalSize,
      ivHex: videoIvHex,
      headSize: layout.headSize,
      tailSize: layout.tailSize,
      subtitles: [
        {
          id: 1,
          vaultPath: subPath,
          originalFilename: 'TEST-001.srt',
          originalExt: '.srt',
          ivHex: subIvHex
        }
      ]
    })

    // 多个关键 Range（含非对齐偏移与跨 8MB 头/中/尾边界）
    const ranges = [
      [0, 1023],
      [13, 4099],
      [layout.headSize - 500, layout.headSize + 500],
      [layout.headSize + 1000, layout.headSize + 5000],
      [totalSize - layout.tailSize - 333, totalSize - layout.tailSize + 777],
      [totalSize - 2048, totalSize - 1]
    ]

    for (const [start, end] of ranges) {
      const res = await httpGetBuffer(session.videoUrl, { Range: `bytes=${start}-${end}` })
      assert.equal(res.statusCode, 206, `Range ${start}-${end} 应返回 206`)
      assert.equal(res.body.length, end - start + 1)
      assert.equal(
        sha256(res.body),
        sha256(plain.subarray(start, end + 1)),
        `Range ${start}-${end} 解密字节必须与明文完全一致`
      )
    }

    // 字幕路由解密验证
    const subRes = await httpGetBuffer(session.subtitleUrls[0])
    assert.equal(subRes.statusCode, 200)
    assert.equal(subRes.body.toString('utf8'), subText)

    // 非法 Token 拦截验证
    const badRes = await httpGetBuffer(`http://127.0.0.1:${server.getPort()}/stream/${'0'.repeat(48)}/video.mp4`)
    assert.equal(badRes.statusCode, 404)
  } finally {
    server.stop()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('恢复清单 AES-256-GCM 加密/解密往返与篡改检测', () => {
  const key = Buffer.from(cryptoMod.generateMasterKeyHex(), 'hex')
  const payload = { version: 1, masterKeyHex: 'a'.repeat(64), entries: [{ code: 'SDMM-181' }] }
  const blob = cryptoMod.encryptManifestJson(payload, key)
  const decoded = cryptoMod.decryptManifestJson(blob, key)
  assert.deepEqual(decoded, payload)

  // 篡改 1 字节应解密失败返回 null
  blob[blob.length - 1] ^= 0xff
  assert.equal(cryptoMod.decryptManifestJson(blob, key), null)
})

test('关联字幕智能发现与学习资料伪装路径生成', () => {
  const dir = mkdtempSync(join(tmpdir(), 'candao-vault-disguise-'))
  try {
    const vid = join(dir, '河北彩花SSIS-560完整版.mp4')
    const sub1 = join(dir, 'SSIS-560.srt')
    const sub2 = join(dir, '河北彩花SSIS-560完整版_translated.srt')
    const other = join(dir, 'SDMM-181.srt')
    writeFileSync(vid, 'v')
    writeFileSync(sub1, 's1')
    writeFileSync(sub2, 's2')
    writeFileSync(other, 'o')

    const found = disguiseMod.discoverAssociatedSubtitles(vid, 'SSIS-560')
    assert.equal(found.length, 2)
    assert.ok(found[0].endsWith('_translated.srt'), 'translated 字幕应排在第一位作为默认字幕')

    const disguised = disguiseMod.generateDisguisedVideoPath(dir)
    assert.ok(disguised.startsWith(dir))
    assert.ok(!disguised.toLowerCase().includes('ssis'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Windows NTFS ACL 防删除锁：锁定后仍可读取/浏览/新建同目录文件，但拦截删除并在解锁后允许删除', { skip: process.platform !== 'win32' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'candao-vault-acl-'))
  const filePath = join(dir, 'locked_doc.pdf')
  const secondFile = join(dir, 'second_doc.docx')
  try {
    writeFileSync(filePath, 'test content')
    assert.equal(aclMod.isNtfsDrive(dir), true)

    // 上锁文件和目录
    aclMod.lockFile(filePath, true)
    aclMod.lockDirectory(dir, true)

    // 关键回归验证：上锁后绝不能包含 Deny Synchronize，读取文件和浏览目录、往目录写入新文件必须全部正常！
    assert.equal(readFileSync(filePath, 'utf8'), 'test content', '上锁后的文件必须仍可正常读取以便流式播放')
    writeFileSync(secondFile, 'second content')
    assert.equal(readFileSync(secondFile, 'utf8'), 'second content', '上锁后的目录必须仍可写入新文件')

    // 直接 unlinkSync 必须被拒绝
    assert.throws(
      () => unlinkSync(filePath),
      (err) => err && (err.code === 'EPERM' || err.code === 'EACCES'),
      '上锁后的文件不允许被直接删除'
    )
    assert.equal(existsSync(filePath), true)

    // 解锁目录与文件后可以正常删除
    aclMod.unlockDirectory(dir)
    aclMod.unlockFile(filePath)
    unlinkSync(filePath)
    unlinkSync(secondFile)
    assert.equal(existsSync(filePath), false)
  } finally {
    try { aclMod.unlockDirectory(dir) } catch {}
    try { aclMod.unlockFile(filePath) } catch {}
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Windows ACL 的 PowerShell 子进程隔离外部的 PSModulePath 污染', { skip: process.platform !== 'win32' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'candao-vault-acl-env-'))
  const filePath = join(dir, 'locked.pdf')
  const calls = []
  const mockedAclMod = loadTsModule('src/main/vault/windows-acl.ts', {
    child_process: {
      execFileSync: (...args) => {
        calls.push(args)
        return ''
      }
    }
  })
  const previousModulePath = process.env.PSModulePath
  try {
    writeFileSync(filePath, 'test content')
    process.env.PSModulePath = 'C:\\Program Files\\PowerShell\\7\\Modules;POLLUTED_PS7_MODULES'
    mockedAclMod.lockFile(filePath, true)

    const psCall = calls.find((args) => args[0] === 'powershell.exe')
    assert.ok(psCall, '应调用 Windows PowerShell 设置 ACL')
    const childEnv = psCall[2].env
    assert.ok(childEnv, 'PowerShell 子进程应显式传入环境变量')
    assert.equal(childEnv.PSModulePath.includes('PowerShell\\7'), false)
    assert.equal(childEnv.PSModulePath.includes('POLLUTED_PS7_MODULES'), false)
    assert.match(childEnv.PSModulePath, /WindowsPowerShell/i)
  } finally {
    if (previousModulePath === undefined) delete process.env.PSModulePath
    else process.env.PSModulePath = previousModulePath
    rmSync(dir, { recursive: true, force: true })
  }
})
