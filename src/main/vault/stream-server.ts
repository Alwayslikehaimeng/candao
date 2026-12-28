import http, { type IncomingMessage, type ServerResponse } from 'http'
import { createReadStream, existsSync, statSync } from 'fs'
import { randomBytes } from 'crypto'
import { Transform } from 'stream'
import {
  transformVideoSlice,
  decryptSmallFileToBuffer,
  type VideoCryptoLayout
} from './crypto'

export interface StreamSubtitleEntry {
  id: number
  vaultPath: string
  originalFilename: string
  originalExt: string
  ivHex: string
}

export interface StreamSessionEntry {
  token: string
  videoId: number
  vaultPath: string
  originalFilename: string
  originalExt: string
  fileSize: number
  iv: Buffer
  layout: VideoCryptoLayout
  subtitles: StreamSubtitleEntry[]
  createdAt: number
}

const MIME_BY_EXT: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  '.wmv': 'video/x-ms-wmv',
  '.flv': 'video/x-flv',
  '.mov': 'video/quicktime',
  '.ts': 'video/mp2t',
  '.webm': 'video/webm',
  '.rmvb': 'application/vnd.rn-realmedia-vbr',
  '.rm': 'application/vnd.rn-realmedia'
}

const SUB_MIME_BY_EXT: Record<string, string> = {
  '.srt': 'application/x-subrip; charset=utf-8',
  '.ass': 'text/x-ssa; charset=utf-8',
  '.ssa': 'text/x-ssa; charset=utf-8',
  '.vtt': 'text/vtt; charset=utf-8'
}

/**
 * 仅绑定 127.0.0.1 的本地流式解密 HTTP 服务
 * 支持 HTTP 206 Partial Content Range 实时解密视频流 + 内存解密外挂字幕
 */
export class VaultStreamServer {
  private server: http.Server | null = null
  private port: number | null = null
  private masterKey: Buffer | null = null
  private sessions = new Map<string, StreamSessionEntry>()

  public setMasterKey(key: Buffer): void {
    this.masterKey = key
  }

  public getPort(): number | null {
    return this.port
  }

  public async start(): Promise<number> {
    if (this.server && this.port !== null) {
      return this.port
    }

    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        this.handleRequest(req, res)
      })

      server.on('error', (err) => {
        console.error('[VaultStream] HTTP 服务错误:', err)
        reject(err)
      })

      server.listen(0, '127.0.0.1', () => {
        const addr = server.address()
        if (addr && typeof addr === 'object') {
          this.server = server
          this.port = addr.port
          console.log(`[VaultStream] 本地解密流服务已启动: http://127.0.0.1:${this.port}`)
          resolve(this.port)
        } else {
          reject(new Error('无法获取本地解密流服务端口'))
        }
      })
    })
  }

  public stop(): void {
    if (this.server) {
      try {
        this.server.close()
      } catch {}
      this.server = null
      this.port = null
    }
    this.sessions.clear()
  }

  public issueSession(params: {
    videoId: number
    vaultPath: string
    originalFilename: string
    originalExt: string
    fileSize: number
    ivHex: string
    headSize: number
    tailSize: number
    subtitles: StreamSubtitleEntry[]
  }): {
    token: string
    videoUrl: string
    subtitleUrls: string[]
  } {
    if (this.port === null) {
      throw new Error('本地解密流服务尚未启动')
    }

    // 清理同 videoId 过多的旧 token（保留最近 20 个会话防止内存增长）
    if (this.sessions.size > 40) {
      const entries = [...this.sessions.entries()].sort((a, b) => a[1].createdAt - b[1].createdAt)
      for (const [oldToken] of entries.slice(0, entries.length - 20)) {
        this.sessions.delete(oldToken)
      }
    }

    const token = randomBytes(24).toString('hex')
    const safeExt = (params.originalExt || '.mp4').toLowerCase()
    const actualSize = existsSync(params.vaultPath) ? statSync(params.vaultPath).size : params.fileSize

    const entry: StreamSessionEntry = {
      token,
      videoId: params.videoId,
      vaultPath: params.vaultPath,
      originalFilename: params.originalFilename,
      originalExt: safeExt,
      fileSize: actualSize,
      iv: Buffer.from(params.ivHex, 'hex'),
      layout: {
        fileSize: actualSize,
        headSize: params.headSize,
        tailSize: params.tailSize
      },
      subtitles: params.subtitles,
      createdAt: Date.now()
    }
    this.sessions.set(token, entry)

    const videoUrl = `http://127.0.0.1:${this.port}/stream/${token}/video${safeExt}`
    const subtitleUrls = params.subtitles.map((sub) => {
      const subExt = (sub.originalExt || '.srt').toLowerCase()
      return `http://127.0.0.1:${this.port}/subtitle/${token}/${sub.id}${subExt}`
    })

    return { token, videoUrl, subtitleUrls }
  }

  public revokeVideoSessions(videoId: number): void {
    for (const [token, session] of this.sessions.entries()) {
      if (session.videoId === videoId) {
        this.sessions.delete(token)
      }
    }
  }

  private handleRequest(req: IncomingMessage, res: ServerResponse): void {
    const urlPath = (req.url || '').split('?')[0]
    const method = (req.method || 'GET').toUpperCase()

    if (method !== 'GET' && method !== 'HEAD') {
      res.writeHead(405)
      res.end()
      return
    }

    if (!this.masterKey) {
      res.writeHead(503)
      res.end('Vault key not ready')
      return
    }

    // 路由 1: /stream/:token/video.:ext
    const streamMatch = /^\/stream\/([a-f0-9]{48})\/[^/]+$/i.exec(urlPath)
    if (streamMatch) {
      const session = this.sessions.get(streamMatch[1])
      if (!session || !existsSync(session.vaultPath)) {
        res.writeHead(404)
        res.end('Stream not found')
        return
      }
      this.serveVideoStream(req, res, session, method === 'HEAD')
      return
    }

    // 路由 2: /subtitle/:token/:subId.:ext
    const subMatch = /^\/subtitle\/([a-f0-9]{48})\/(\d+)(\.[a-z0-9]+)$/i.exec(urlPath)
    if (subMatch) {
      const session = this.sessions.get(subMatch[1])
      const subId = Number(subMatch[2])
      if (!session) {
        res.writeHead(404)
        res.end('Session not found')
        return
      }
      const sub = session.subtitles.find((s) => s.id === subId)
      if (!sub || !existsSync(sub.vaultPath)) {
        res.writeHead(404)
        res.end('Subtitle not found')
        return
      }
      this.serveSubtitle(res, sub, method === 'HEAD')
      return
    }

    res.writeHead(403)
    res.end('Forbidden')
  }

  private serveVideoStream(
    req: IncomingMessage,
    res: ServerResponse,
    session: StreamSessionEntry,
    headOnly: boolean
  ): void {
    const totalSize = session.fileSize
    const mime = MIME_BY_EXT[session.originalExt] || 'application/octet-stream'
    const rangeHeader = req.headers.range

    let start = 0
    let end = totalSize - 1
    let statusCode = 200

    if (rangeHeader) {
      const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim())
      if (!match) {
        res.writeHead(416, { 'Content-Range': `bytes */${totalSize}` })
        res.end()
        return
      }
      const startStr = match[1]
      const endStr = match[2]

      // RFC 9110 §14.1.2: "bytes=-" (两侧均空) 或 "bytes=-0" 均属非法/不可满足 Range
      if ((startStr === '' && endStr === '') || (startStr === '' && Number(endStr) === 0)) {
        res.writeHead(416, { 'Content-Range': `bytes */${totalSize}` })
        res.end()
        return
      }

      if (startStr === '' && endStr !== '') {
        // bytes=-500 (最后 500 字节)
        const suffixLen = Number(endStr)
        start = Math.max(0, totalSize - suffixLen)
        end = totalSize - 1
      } else {
        start = startStr ? Number(startStr) : 0
        end = endStr ? Math.min(Number(endStr), totalSize - 1) : totalSize - 1
      }

      if (
        !Number.isFinite(start) ||
        !Number.isFinite(end) ||
        start < 0 ||
        start >= totalSize ||
        end < start
      ) {
        res.writeHead(416, { 'Content-Range': `bytes */${totalSize}` })
        res.end()
        return
      }
      statusCode = 206
    }

    const contentLength = end - start + 1
    const headers: Record<string, string | number> = {
      'Content-Type': mime,
      'Accept-Ranges': 'bytes',
      'Content-Length': contentLength,
      'Cache-Control': 'no-store'
    }
    if (statusCode === 206) {
      headers['Content-Range'] = `bytes ${start}-${end}/${totalSize}`
    }

    res.writeHead(statusCode, headers)
    if (headOnly || contentLength <= 0) {
      res.end()
      return
    }

    const key = this.masterKey!
    let cursor = start

    const decryptTransform = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        try {
          const out = transformVideoSlice(chunk, cursor, key, session.iv, session.layout)
          cursor += chunk.length
          callback(null, out)
        } catch (err: any) {
          callback(err)
        }
      }
    })

    const fileStream = createReadStream(session.vaultPath, {
      start,
      end,
      highWaterMark: 256 * 1024
    })

    fileStream.on('error', () => {
      if (!res.headersSent) res.writeHead(500)
      res.destroy()
    })

    res.on('close', () => {
      fileStream.destroy()
      decryptTransform.destroy()
    })

    fileStream.pipe(decryptTransform).pipe(res)
  }

  private serveSubtitle(res: ServerResponse, sub: StreamSubtitleEntry, headOnly: boolean): void {
    try {
      const iv = Buffer.from(sub.ivHex, 'hex')
      const plain = decryptSmallFileToBuffer(sub.vaultPath, this.masterKey!, iv)
      const mime = SUB_MIME_BY_EXT[sub.originalExt.toLowerCase()] || 'text/plain; charset=utf-8'
      res.writeHead(200, {
        'Content-Type': mime,
        'Content-Length': plain.length,
        'Cache-Control': 'no-store'
      })
      if (headOnly) {
        res.end()
      } else {
        res.end(plain)
      }
    } catch (err) {
      console.error('[VaultStream] 字幕解密失败:', sub.vaultPath, err)
      res.writeHead(500)
      res.end('Subtitle decrypt failed')
    }
  }
}

export const vaultStreamServer = new VaultStreamServer()
