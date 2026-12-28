import { createCipheriv, createDecipheriv, randomBytes, createHash } from 'crypto'
import { openSync, readSync, writeSync, fsyncSync, closeSync, statSync, readFileSync, writeFileSync, renameSync, unlinkSync, existsSync } from 'fs'

// 默认头尾各加密 8MB（足以完全破坏 MP4 ftyp/moov 与 MKV EBML 头部/尾部索引）
export const DEFAULT_CHUNK_SIZE = 8 * 1024 * 1024

export interface VideoCryptoLayout {
  fileSize: number
  headSize: number
  tailSize: number
}

/**
 * 计算头尾加密区间（文件 <= 16MB 时全量加密，tailSize = 0）
 */
export function computeCryptoLayout(fileSize: number, chunkSize = DEFAULT_CHUNK_SIZE): VideoCryptoLayout {
  if (fileSize <= 0) {
    return { fileSize: 0, headSize: 0, tailSize: 0 }
  }
  if (fileSize <= chunkSize * 2) {
    return { fileSize, headSize: fileSize, tailSize: 0 }
  }
  return { fileSize, headSize: chunkSize, tailSize: chunkSize }
}

/**
 * 计算 AES-256-CTR 在指定块偏移（blockOffset = Math.floor(byteOffset / 16)）处的 128-bit 大端计数器 IV
 */
function incrementCounter(iv: Buffer, blockOffset: bigint): Buffer {
  const hi = iv.readBigUInt64BE(0)
  const lo = iv.readBigUInt64BE(8)
  const mask64 = (1n << 64n) - 1n
  const newLo = (lo + blockOffset) & mask64
  const carry = (lo + blockOffset) >> 64n
  const newHi = (hi + carry) & mask64

  const out = Buffer.allocUnsafe(16)
  out.writeBigUInt64BE(newHi, 0)
  out.writeBigUInt64BE(newLo, 8)
  return out
}

/**
 * 对任意文件偏移处的 Buffer 执行 AES-256-CTR 异或变换（加密与解密完全对称）
 */
export function ctrTransformAtOffset(
  data: Buffer,
  key: Buffer,
  iv: Buffer,
  fileOffset: number
): Buffer {
  if (data.length === 0) return Buffer.alloc(0)
  const bigOffset = BigInt(fileOffset)
  const blockIndex = bigOffset / 16n
  const byteInBlock = Number(bigOffset % 16n)

  const blockIv = incrementCounter(iv, blockIndex)
  const cipher = createCipheriv('aes-256-ctr', key, blockIv)

  if (byteInBlock === 0) {
    return Buffer.concat([cipher.update(data), cipher.final()])
  }

  // 非 16 字节对齐时，先喂入 byteInBlock 个空字节跳过块内前缀
  const pad = Buffer.alloc(byteInBlock)
  cipher.update(pad)
  return Buffer.concat([cipher.update(data), cipher.final()])
}

/**
 * 对视频文件的某一段（可能横跨 头部加密区 / 中间明文区 / 尾部加密区）执行精确变换
 */
export function transformVideoSlice(
  data: Buffer,
  fileOffset: number,
  key: Buffer,
  iv: Buffer,
  layout: VideoCryptoLayout
): Buffer {
  const sliceStart = fileOffset
  const sliceEnd = fileOffset + data.length
  const headEnd = layout.headSize
  const tailStart = layout.tailSize > 0 ? layout.fileSize - layout.tailSize : layout.fileSize

  // 快速路径：完全落在中间明文区，直接原样返回（零拷贝）
  if (sliceStart >= headEnd && sliceEnd <= tailStart) {
    return data
  }

  // 复制一份避免修改调用方原 buffer
  const out = Buffer.from(data)

  // 1. 与头部加密区 [0, headEnd) 的交集
  const hStart = Math.max(sliceStart, 0)
  const hEnd = Math.min(sliceEnd, headEnd)
  if (hEnd > hStart) {
    const localStart = hStart - sliceStart
    const localEnd = hEnd - sliceStart
    const transformed = ctrTransformAtOffset(out.subarray(localStart, localEnd), key, iv, hStart)
    transformed.copy(out, localStart)
  }

  // 2. 与尾部加密区 [tailStart, fileSize) 的交集
  if (layout.tailSize > 0) {
    const tStart = Math.max(sliceStart, tailStart)
    const tEnd = Math.min(sliceEnd, layout.fileSize)
    if (tEnd > tStart) {
      const localStart = tStart - sliceStart
      const localEnd = tEnd - sliceStart
      const transformed = ctrTransformAtOffset(out.subarray(localStart, localEnd), key, iv, tStart)
      transformed.copy(out, localStart)
    }
  }

  return out
}

/**
 * 原地就地加/解密视频头尾关键块（对称操作：加密与解密调用同一个函数）
 * 50GB 视频仅读写 16MB，耗时通常 < 100ms，零额外磁盘空间占用
 */
export function transformVideoInPlace(
  filePath: string,
  key: Buffer,
  iv: Buffer,
  headSize: number,
  tailSize: number
): { fileSize: number } {
  const st = statSync(filePath)
  const fileSize = st.size
  if (fileSize <= 0) return { fileSize: 0 }

  const fd = openSync(filePath, 'r+')
  const ioChunk = 1024 * 1024 // 每次读写 1MB，降低峰值内存
  const buf = Buffer.allocUnsafe(ioChunk)

  const processRegion = (start: number, length: number) => {
    let pos = start
    let remaining = length
    while (remaining > 0) {
      const toRead = Math.min(ioChunk, remaining)
      const bytesRead = readSync(fd, buf, 0, toRead, pos)
      if (bytesRead <= 0) break
      const transformed = ctrTransformAtOffset(buf.subarray(0, bytesRead), key, iv, pos)
      writeSync(fd, transformed, 0, bytesRead, pos)
      pos += bytesRead
      remaining -= bytesRead
    }
  }

  try {
    const safeHead = Math.min(headSize, fileSize)
    if (safeHead > 0) {
      processRegion(0, safeHead)
    }
    if (tailSize > 0 && fileSize > safeHead) {
      const tailStart = Math.max(safeHead, fileSize - tailSize)
      const safeTail = fileSize - tailStart
      if (safeTail > 0) {
        processRegion(tailStart, safeTail)
      }
    }
  } finally {
    closeSync(fd)
  }

  return { fileSize }
}

/**
 * 跨盘安全流式加/解密：逐块读取源文件并实时变换写入目标 .part 临时文件，
 * fsync 刷盘后原子 rename 为目标路径；任何异常绝不触碰源文件。
 */
export function transformVideoToFile(
  srcPath: string,
  destPath: string,
  key: Buffer,
  iv: Buffer,
  layout: VideoCryptoLayout
): { fileSize: number } {
  const st = statSync(srcPath)
  const fileSize = st.size
  const partPath = `${destPath}.part.${process.pid}`
  const ioChunk = 1024 * 1024
  const buf = Buffer.allocUnsafe(ioChunk)

  let srcFd: number | null = null
  let dstFd: number | null = null
  try {
    srcFd = openSync(srcPath, 'r')
    dstFd = openSync(partPath, 'w')
    let offset = 0
    while (offset < fileSize) {
      const toRead = Math.min(ioChunk, fileSize - offset)
      const bytesRead = readSync(srcFd, buf, 0, toRead, offset)
      if (bytesRead <= 0) break
      const slice = buf.subarray(0, bytesRead)
      const transformed = transformVideoSlice(slice, offset, key, iv, layout)
      let written = 0
      while (written < bytesRead) {
        written += writeSync(dstFd, transformed, written, bytesRead - written)
      }
      offset += bytesRead
    }
    fsyncSync(dstFd)
    closeSync(dstFd)
    dstFd = null
    closeSync(srcFd)
    srcFd = null
    renameSync(partPath, destPath)
    return { fileSize }
  } catch (err) {
    if (dstFd !== null) try { closeSync(dstFd) } catch {}
    if (srcFd !== null) try { closeSync(srcFd) } catch {}
    try { if (existsSync(partPath)) unlinkSync(partPath) } catch {}
    throw err
  }
}

/**
 * 全量原地加/解密小型文件（如字幕 .srt / .ass）
 */
export function transformSmallFileInPlace(filePath: string, key: Buffer, iv: Buffer): number {
  const raw = readFileSync(filePath)
  const transformed = ctrTransformAtOffset(raw, key, iv, 0)
  writeFileSync(filePath, transformed)
  return raw.length
}

/**
 * 内存中解密小型文件（如字幕）并返回明文 Buffer
 */
export function decryptSmallFileToBuffer(filePath: string, key: Buffer, iv: Buffer): Buffer {
  const raw = readFileSync(filePath)
  return ctrTransformAtOffset(raw, key, iv, 0)
}

/**
 * AES-256-GCM 加密/解密 JSON 恢复清单（带完整认证标签，防止篡改或损坏）
 */
const MANIFEST_MAGIC = Buffer.from('CDV1', 'ascii')

export function encryptManifestJson(payload: unknown, key: Buffer): Buffer {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const plain = Buffer.from(JSON.stringify(payload), 'utf8')
  const encrypted = Buffer.concat([cipher.update(plain), cipher.final()])
  const tag = cipher.getAuthTag()
  // 格式: [4B magic "CDV1"][12B iv][16B authTag][ciphertext...]
  return Buffer.concat([MANIFEST_MAGIC, iv, tag, encrypted])
}

export function decryptManifestJson<T = any>(blob: Buffer, key: Buffer): T | null {
  try {
    if (blob.length < 32 || !blob.subarray(0, 4).equals(MANIFEST_MAGIC)) {
      return null
    }
    const iv = blob.subarray(4, 16)
    const tag = blob.subarray(16, 32)
    const ciphertext = blob.subarray(32)
    const decipher = createDecipheriv('aes-256-gcm', key, iv)
    decipher.setAuthTag(tag)
    const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()])
    return JSON.parse(plain.toString('utf8')) as T
  } catch {
    return null
  }
}

/**
 * 在内存中对加密视频计算原始明文的迅雷 CID（读头/1/3/尾各 20KB 并实时解密）
 */
export function computeDecryptedXunleiCid(
  filePath: string,
  key: Buffer,
  iv: Buffer,
  layout: VideoCryptoLayout
): string | null {
  const CID_SAMPLE_SIZE = 0x5000 // 20KB
  const CID_THRESHOLD = 0xf000 // 60KB
  let fd: number | null = null
  try {
    fd = openSync(filePath, 'r')
    const size = layout.fileSize
    if (size <= 0) return null

    const hash = createHash('sha1')
    if (size < CID_THRESHOLD) {
      const buf = Buffer.alloc(size)
      const bytesRead = readSync(fd, buf, 0, size, 0)
      const plain = transformVideoSlice(buf.subarray(0, bytesRead), 0, key, iv, layout)
      hash.update(plain)
    } else {
      const buf = Buffer.alloc(CID_SAMPLE_SIZE)
      const offsets = [0, Math.floor(size / 3), size - CID_SAMPLE_SIZE]
      for (const offset of offsets) {
        const bytesRead = readSync(fd, buf, 0, CID_SAMPLE_SIZE, offset)
        const plain = transformVideoSlice(buf.subarray(0, bytesRead), offset, key, iv, layout)
        hash.update(plain)
      }
    }
    return hash.digest('hex').toUpperCase()
  } catch {
    return null
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd)
      } catch {}
    }
  }
}

export function generateRandomIvHex(): string {
  return randomBytes(16).toString('hex')
}

export function generateMasterKeyHex(): string {
  return randomBytes(32).toString('hex')
}
