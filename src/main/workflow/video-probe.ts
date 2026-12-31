import { open } from 'fs/promises'
import { existsSync } from 'fs'
import { createHash } from 'crypto'
import { execFile } from 'child_process'
import { promisify } from 'util'
import { extname, join } from 'path'

const execFileAsync = promisify(execFile)

const CID_SAMPLE_SIZE = 0x5000 // 20,480 bytes (20KB)
const CID_THRESHOLD = 0xf000 // 61,440 bytes (60KB)

/**
 * 计算迅雷视频特征哈希 CID（只读头/1/3处/尾各 20KB 共 60KB，大文件亦为毫秒级）
 */
export async function computeXunleiCid(filePath: string): Promise<string | null> {
  let fh: Awaited<ReturnType<typeof open>> | null = null
  try {
    fh = await open(filePath, 'r')
    const st = await fh.stat()
    const size = st.size
    if (size <= 0) return null

    const hash = createHash('sha1')
    if (size < CID_THRESHOLD) {
      const buf = Buffer.alloc(size)
      const { bytesRead } = await fh.read(buf, 0, size, 0)
      hash.update(buf.subarray(0, bytesRead))
    } else {
      const buf = Buffer.alloc(CID_SAMPLE_SIZE)
      const offsets = [0, Math.floor(size / 3), size - CID_SAMPLE_SIZE]
      for (const offset of offsets) {
        const { bytesRead } = await fh.read(buf, 0, CID_SAMPLE_SIZE, offset)
        hash.update(buf.subarray(0, bytesRead))
      }
    }
    return hash.digest('hex').toUpperCase()
  } catch {
    return null
  } finally {
    if (fh) {
      try {
        await fh.close()
      } catch {}
    }
  }
}

async function readMp4Duration(filePath: string): Promise<number | null> {
  let fh: Awaited<ReturnType<typeof open>> | null = null
  try {
    fh = await open(filePath, 'r')
    const { size } = await fh.stat()
    const hdr = Buffer.alloc(16)

    const findBox = async (
      start: number,
      end: number,
      targetType: string
    ): Promise<{ bodyStart: number; boxEnd: number } | null> => {
      let pos = start
      while (pos + 8 <= end) {
        const { bytesRead } = await fh!.read(hdr, 0, Math.min(16, end - pos), pos)
        if (bytesRead < 8) return null
        let boxSize = hdr.readUInt32BE(0)
        const type = hdr.toString('ascii', 4, 8)
        let headerLen = 8
        if (boxSize === 1) {
          if (bytesRead < 16) return null
          boxSize = Number(hdr.readBigUInt64BE(8))
          headerLen = 16
        } else if (boxSize === 0) {
          boxSize = end - pos
        }
        if (boxSize < headerLen || !Number.isFinite(boxSize)) return null
        const boxEnd = Math.min(pos + boxSize, end)
        if (type === targetType) {
          return { bodyStart: pos + headerLen, boxEnd }
        }
        pos = boxEnd
      }
      return null
    }

    const moov = await findBox(0, size, 'moov')
    if (!moov) return null
    const mvhd = await findBox(moov.bodyStart, moov.boxEnd, 'mvhd')
    if (!mvhd) return null

    const bodyLen = Math.min(36, mvhd.boxEnd - mvhd.bodyStart)
    if (bodyLen < 20) return null
    const mvhdBuf = Buffer.alloc(bodyLen)
    const { bytesRead } = await fh.read(mvhdBuf, 0, bodyLen, mvhd.bodyStart)
    if (bytesRead < 20) return null

    const version = mvhdBuf.readUInt8(0)
    if (version === 1) {
      if (bytesRead < 32) return null
      const timescale = mvhdBuf.readUInt32BE(20)
      const duration = Number(mvhdBuf.readBigUInt64BE(24))
      return timescale > 0 && duration > 0 ? duration / timescale : null
    } else {
      const timescale = mvhdBuf.readUInt32BE(12)
      const duration = mvhdBuf.readUInt32BE(16)
      return timescale > 0 && duration > 0 ? duration / timescale : null
    }
  } catch {
    return null
  } finally {
    if (fh) {
      try {
        await fh.close()
      } catch {}
    }
  }
}

function readEbmlId(buf: Buffer, pos: number): { id: Buffer | null; next: number } {
  if (pos >= buf.length) return { id: null, next: pos }
  const b = buf[pos]
  const masks: [number, number][] = [
    [1, 0x80],
    [2, 0x40],
    [3, 0x20],
    [4, 0x10]
  ]
  for (const [len, mask] of masks) {
    if (b & mask) {
      if (pos + len > buf.length) return { id: null, next: pos }
      return { id: buf.subarray(pos, pos + len), next: pos + len }
    }
  }
  return { id: null, next: pos }
}

function readEbmlSize(buf: Buffer, pos: number): { size: number | null; next: number } {
  if (pos >= buf.length) return { size: null, next: pos }
  const b = buf[pos]
  let mask = 0x80
  let len = 1
  while (len <= 8 && !(b & mask)) {
    mask >>= 1
    len++
  }
  if (len > 8 || pos + len > buf.length) return { size: null, next: pos }
  let val = b & (mask - 1)
  for (let i = 1; i < len; i++) {
    val = val * 256 + buf[pos + i]
  }
  return { size: val, next: pos + len }
}

function parseMkvInfoAt(data: Buffer, offset: number): number | null {
  const { id, next: p1 } = readEbmlId(data, offset)
  if (!id || !id.equals(Buffer.from([0x15, 0x49, 0xa9, 0x66]))) return null
  const { size, next: p2 } = readEbmlSize(data, p1)
  if (size === null || size <= 0 || p2 + size > data.length) return null

  const end = p2 + size
  let p = p2
  let scale = 1_000_000 // Matroska 默认 TimecodeScale = 1,000,000 ns
  let duration: number | null = null

  while (p < end) {
    const elem = readEbmlId(data, p)
    if (!elem.id) return null
    const es = readEbmlSize(data, elem.next)
    if (es.size === null || es.next + es.size > end) return null
    const val = data.subarray(es.next, es.next + es.size)
    if (elem.id.equals(Buffer.from([0x2a, 0xd7, 0xb1]))) {
      let s = 0
      for (let i = 0; i < val.length; i++) s = s * 256 + val[i]
      if (s > 0) scale = s
    } else if (elem.id.equals(Buffer.from([0x44, 0x89]))) {
      if (val.length === 4) duration = val.readFloatBE(0)
      else if (val.length === 8) duration = val.readDoubleBE(0)
    }
    p = es.next + es.size
  }

  if (duration && duration > 0 && scale > 0) {
    return (duration * scale) / 1e9
  }
  return null
}

async function readMkvDuration(filePath: string): Promise<number | null> {
  let fh: Awaited<ReturnType<typeof open>> | null = null
  const marker = Buffer.from([0x15, 0x49, 0xa9, 0x66])
  const scanChunk = (data: Buffer): number | null => {
    let start = 0
    while (true) {
      const idx = data.indexOf(marker, start)
      if (idx < 0) return null
      start = idx + 4
      const dur = parseMkvInfoAt(data, idx)
      if (dur && dur > 0) return dur
    }
  }

  try {
    fh = await open(filePath, 'r')
    const { size } = await fh.stat()
    const headLen = Math.min(size, 2 * 1024 * 1024)
    const headBuf = Buffer.alloc(headLen)
    await fh.read(headBuf, 0, headLen, 0)
    const d1 = scanChunk(headBuf)
    if (d1) return d1

    if (size > headLen) {
      const tailLen = Math.min(size - headLen, 2 * 1024 * 1024)
      const tailBuf = Buffer.alloc(tailLen)
      await fh.read(tailBuf, 0, tailLen, size - tailLen)
      return scanChunk(tailBuf)
    }
    return null
  } catch {
    return null
  } finally {
    if (fh) {
      try {
        await fh.close()
      } catch {}
    }
  }
}

async function readAviDuration(filePath: string): Promise<number | null> {
  let fh: Awaited<ReturnType<typeof open>> | null = null
  try {
    fh = await open(filePath, 'r')
    const buf = Buffer.alloc(4096)
    const { bytesRead } = await fh.read(buf, 0, 4096, 0)
    if (bytesRead < 64) return null
    const slice = buf.subarray(0, bytesRead)
    if (!slice.subarray(0, 12).includes('AVI')) return null
    const idx = slice.indexOf('avih')
    if (idx < 0 || idx + 28 > bytesRead) return null
    const usecPerFrame = slice.readUInt32LE(idx + 8)
    const totalFrames = slice.readUInt32LE(idx + 24)
    if (usecPerFrame > 0 && totalFrames > 0) {
      return (usecPerFrame * totalFrames) / 1e6
    }
    return null
  } catch {
    return null
  } finally {
    if (fh) {
      try {
        await fh.close()
      } catch {}
    }
  }
}

export function findFfmpegExecutable(extraSearchDirs: string[] = []): string {
  for (const dir of extraSearchDirs) {
    if (!dir) continue
    for (const rel of ['ffmpeg.exe', join('ffmpeg', 'bin', 'ffmpeg.exe'), join('bin', 'ffmpeg.exe'), 'ffmpeg']) {
      const full = join(dir, rel)
      if (existsSync(full)) return full
    }
  }
  return 'ffmpeg'
}

export function findFfprobeExecutable(extraSearchDirs: string[] = []): string {
  for (const dir of extraSearchDirs) {
    if (!dir) continue
    for (const rel of ['ffprobe.exe', join('ffmpeg', 'bin', 'ffprobe.exe'), join('bin', 'ffprobe.exe'), 'ffprobe']) {
      const full = join(dir, rel)
      if (existsSync(full)) return full
    }
  }
  return 'ffprobe'
}

async function probeDurationViaFfprobe(filePath: string, extraSearchDirs: string[] = []): Promise<number | null> {
  const candidates: string[] = ['ffprobe']
  const extra = findFfprobeExecutable(extraSearchDirs)
  if (extra !== 'ffprobe' && !candidates.includes(extra)) {
    candidates.push(extra)
  }

  for (const bin of candidates) {
    try {
      const { stdout } = await execFileAsync(
        bin,
        ['-v', 'quiet', '-print_format', 'json', '-show_format', filePath],
        { timeout: 10000, windowsHide: true }
      )
      const data = JSON.parse(stdout)
      const val = parseFloat(data?.format?.duration)
      if (Number.isFinite(val) && val > 0) return val
    } catch {}
  }
  return null
}

/**
 * 探测本地视频文件的毫秒级精确浮点时长（绝不使用数据库中的网页整分钟数）。
 * 优先使用内置容器头二进制解析（<2ms，零外部依赖），其余格式回退 ffprobe 浮点输出。
 */
export async function probeExactVideoDuration(
  filePath: string,
  extraSearchDirs: string[] = []
): Promise<number | null> {
  const ext = extname(filePath).toLowerCase()
  let dur: number | null = null
  if (['.mp4', '.mov', '.m4v', '.3gp', '.f4v'].includes(ext)) {
    dur = await readMp4Duration(filePath)
  } else if (['.mkv', '.webm', '.mka'].includes(ext)) {
    dur = await readMkvDuration(filePath)
  } else if (['.avi', '.divx'].includes(ext)) {
    dur = await readAviDuration(filePath)
  }
  if (dur !== null && dur > 0) return dur
  return probeDurationViaFfprobe(filePath, extraSearchDirs)
}
