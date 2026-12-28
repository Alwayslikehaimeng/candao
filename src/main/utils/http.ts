import http from 'http'
import https from 'https'
import net from 'net'
import tls from 'tls'
import { createWriteStream } from 'fs'
import { createGunzip, createInflate, createBrotliDecompress } from 'zlib'
import { pipeline } from 'stream/promises'
import type { Readable } from 'stream'

export interface HttpProxyOption {
  protocol: string
  host: string
  port: number
}

export interface HttpRequestOptions {
  method?: 'GET' | 'POST' | 'HEAD'
  headers?: Record<string, string>
  body?: string | Buffer
  timeoutMs?: number
  maxBytes?: number
  signal?: AbortSignal
  /** undefined: 直连；对象: 走对应 HTTP/SOCKS5 代理 */
  proxy?: HttpProxyOption | false
  maxRedirects?: number
}

export interface HttpResponse<T = Buffer> {
  status: number
  headers: http.IncomingHttpHeaders
  data: T
}

function makeHttpError(message: string, extra?: Record<string, any>): Error {
  const err: any = new Error(message)
  if (extra) Object.assign(err, extra)
  return err
}

/** 通过 HTTP CONNECT 隧道建立到目标主机端口的原始 TCP Socket */
function openHttpConnectTunnel(
  proxy: HttpProxyOption,
  targetHost: string,
  targetPort: number,
  timeoutMs: number
): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: proxy.host,
      port: proxy.port,
      method: 'CONNECT',
      path: `${targetHost}:${targetPort}`,
      timeout: timeoutMs
    })
    req.once('connect', (res, socket) => {
      if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
        resolve(socket)
      } else {
        socket.destroy()
        reject(new Error(`HTTP 代理 CONNECT 失败: status=${res.statusCode}`))
      }
    })
    req.once('timeout', () => {
      req.destroy(new Error('HTTP 代理连接超时'))
    })
    req.once('error', reject)
    req.end()
  })
}

/** 通过 SOCKS5（无认证，RFC 1928）建立到目标主机端口的原始 TCP Socket */
function openSocks5Tunnel(
  proxy: HttpProxyOption,
  targetHost: string,
  targetPort: number,
  timeoutMs: number
): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: proxy.host, port: proxy.port })
    let settled = false
    const fail = (err: Error) => {
      if (settled) return
      settled = true
      socket.destroy()
      reject(err)
    }
    socket.setTimeout(timeoutMs, () => fail(new Error('SOCKS5 代理连接超时')))
    socket.once('error', fail)

    let stage: 'greeting' | 'connect' = 'greeting'
    let buf = Buffer.alloc(0)

    const onData = (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk])
      if (stage === 'greeting') {
        if (buf.length < 2) return
        if (buf[0] !== 0x05 || buf[1] !== 0x00) {
          return fail(new Error(`SOCKS5 握手拒绝: 0x${buf[0].toString(16)} 0x${buf[1].toString(16)}`))
        }
        buf = buf.subarray(2)
        stage = 'connect'
        const hostBuf = Buffer.from(targetHost, 'utf8')
        const reqBuf = Buffer.alloc(4 + 1 + hostBuf.length + 2)
        reqBuf[0] = 0x05 // VER
        reqBuf[1] = 0x01 // CMD=CONNECT
        reqBuf[2] = 0x00 // RSV
        reqBuf[3] = 0x03 // ATYP=DOMAINNAME
        reqBuf[4] = hostBuf.length
        hostBuf.copy(reqBuf, 5)
        reqBuf.writeUInt16BE(targetPort, 5 + hostBuf.length)
        socket.write(reqBuf)
        return
      }

      if (stage === 'connect') {
        if (buf.length < 4) return
        if (buf[0] !== 0x05 || buf[1] !== 0x00) {
          return fail(new Error(`SOCKS5 CONNECT 失败: reply=0x${buf[1].toString(16)}`))
        }
        const atyp = buf[3]
        let need = 4
        if (atyp === 0x01) need = 4 + 4 + 2
        else if (atyp === 0x04) need = 4 + 16 + 2
        else if (atyp === 0x03) {
          if (buf.length < 5) return
          need = 4 + 1 + buf[4] + 2
        } else {
          return fail(new Error(`SOCKS5 不支持的地址类型: ${atyp}`))
        }
        if (buf.length < need) return
        settled = true
        socket.off('data', onData)
        socket.setTimeout(0)
        resolve(socket)
      }
    }

    socket.on('data', onData)
    socket.once('connect', () => {
      // VER=5, NMETHODS=1, METHOD=0 (No auth)
      socket.write(Buffer.from([0x05, 0x01, 0x00]))
    })
  })
}

async function createTunnelConnection(
  urlObj: URL,
  proxy: HttpProxyOption,
  timeoutMs: number
): Promise<{ socket: net.Socket | tls.TLSSocket; isDirectViaHttpProxy: boolean }> {
  const isHttps = urlObj.protocol === 'https:'
  const port = Number(urlObj.port) || (isHttps ? 443 : 80)

  if (proxy.protocol === 'socks5') {
    const raw = await openSocks5Tunnel(proxy, urlObj.hostname, port, timeoutMs)
    if (isHttps) {
      const tlsSock = tls.connect({ socket: raw, servername: urlObj.hostname })
      await new Promise<void>((resolve, reject) => {
        tlsSock.once('secureConnect', resolve)
        tlsSock.once('error', reject)
      })
      return { socket: tlsSock, isDirectViaHttpProxy: false }
    }
    return { socket: raw, isDirectViaHttpProxy: false }
  }

  // HTTP / HTTPS 代理
  if (isHttps) {
    const raw = await openHttpConnectTunnel(proxy, urlObj.hostname, port, timeoutMs)
    const tlsSock = tls.connect({ socket: raw, servername: urlObj.hostname })
    await new Promise<void>((resolve, reject) => {
      tlsSock.once('secureConnect', resolve)
      tlsSock.once('error', reject)
    })
    return { socket: tlsSock, isDirectViaHttpProxy: false }
  }

  // 明文 HTTP 经 HTTP 代理可直接发送完整 URL
  return { socket: null as any, isDirectViaHttpProxy: true }
}

function wrapDecompress(res: http.IncomingMessage): Readable {
  const enc = String(res.headers['content-encoding'] || '').toLowerCase().trim()
  if (enc === 'gzip') return res.pipe(createGunzip())
  if (enc === 'deflate') return res.pipe(createInflate())
  if (enc === 'br') return res.pipe(createBrotliDecompress())
  return res
}

async function openResponseStream(
  rawUrl: string,
  options: HttpRequestOptions = {},
  redirectCount = 0
): Promise<{ res: http.IncomingMessage; stream: Readable }> {
  if (options.signal?.aborted) {
    throw makeHttpError('请求已取消', { name: 'AbortError', code: 'ERR_CANCELED' })
  }

  const urlObj = new URL(rawUrl)
  const isHttps = urlObj.protocol === 'https:'
  const timeoutMs = options.timeoutMs ?? 30000
  const proxy = options.proxy && options.proxy.host && options.proxy.port ? options.proxy : undefined
  const headers: Record<string, string> = {
    'Accept-Encoding': 'gzip, deflate, br',
    ...(options.headers || {})
  }
  const bodyBuf =
    options.body === undefined
      ? undefined
      : Buffer.isBuffer(options.body)
        ? options.body
        : Buffer.from(options.body, 'utf8')
  if (bodyBuf && !headers['Content-Length'] && !headers['content-length']) {
    headers['Content-Length'] = String(bodyBuf.length)
  }

  let reqOpts: http.RequestOptions
  let transport: typeof http | typeof https = isHttps ? https : http

  if (proxy) {
    const tunnel = await createTunnelConnection(urlObj, proxy, timeoutMs)
    if (tunnel.isDirectViaHttpProxy) {
      transport = http
      reqOpts = {
        host: proxy.host,
        port: proxy.port,
        path: urlObj.toString(),
        method: options.method || 'GET',
        headers: { Host: urlObj.host, ...headers },
        timeout: timeoutMs
      }
    } else {
      reqOpts = {
        host: urlObj.hostname,
        port: Number(urlObj.port) || (isHttps ? 443 : 80),
        path: `${urlObj.pathname}${urlObj.search}`,
        method: options.method || 'GET',
        headers,
        timeout: timeoutMs,
        createConnection: () => tunnel.socket
      }
    }
  } else {
    reqOpts = {
      protocol: urlObj.protocol,
      hostname: urlObj.hostname,
      port: Number(urlObj.port) || (isHttps ? 443 : 80),
      path: `${urlObj.pathname}${urlObj.search}`,
      method: options.method || 'GET',
      headers,
      timeout: timeoutMs
    }
  }

  const res = await new Promise<http.IncomingMessage>((resolve, reject) => {
    const req = transport.request(reqOpts, resolve)
    const onAbort = () => {
      req.destroy(makeHttpError('请求已取消', { name: 'AbortError', code: 'ERR_CANCELED' }))
    }
    if (options.signal) {
      options.signal.addEventListener('abort', onAbort, { once: true })
    }
    req.once('timeout', () => {
      req.destroy(makeHttpError(`请求超时 (${timeoutMs}ms)`, { code: 'ECONNABORTED' }))
    })
    req.once('error', (err) => {
      options.signal?.removeEventListener('abort', onAbort)
      reject(err)
    })
    req.once('response', () => {
      options.signal?.removeEventListener('abort', onAbort)
    })
    if (bodyBuf) req.write(bodyBuf)
    req.end()
  })

  const status = res.statusCode || 0
  const maxRedirects = options.maxRedirects ?? 5
  if ([301, 302, 303, 307, 308].includes(status) && res.headers.location && redirectCount < maxRedirects) {
    res.resume()
    const nextUrl = new URL(res.headers.location, urlObj).toString()
    const nextMethod = status === 303 ? 'GET' : options.method
    return openResponseStream(
      nextUrl,
      { ...options, method: nextMethod, body: nextMethod === 'GET' ? undefined : options.body },
      redirectCount + 1
    )
  }

  return { res, stream: wrapDecompress(res) }
}

export async function httpGetBuffer(url: string, options: HttpRequestOptions = {}): Promise<HttpResponse<Buffer>> {
  const { res, stream } = await openResponseStream(url, { ...options, method: options.method || 'GET' })
  const status = res.statusCode || 0
  const maxBytes = options.maxBytes ?? 50 * 1024 * 1024

  const data = await new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    const onAbort = () => {
      stream.destroy(makeHttpError('请求已取消', { name: 'AbortError', code: 'ERR_CANCELED' }))
    }
    options.signal?.addEventListener('abort', onAbort, { once: true })
    stream.on('data', (chunk: Buffer) => {
      total += chunk.length
      if (total > maxBytes) {
        stream.destroy(new Error(`响应体超过最大限制 ${maxBytes} 字节`))
        return
      }
      chunks.push(chunk)
    })
    stream.once('end', () => {
      options.signal?.removeEventListener('abort', onAbort)
      resolve(Buffer.concat(chunks))
    })
    stream.once('error', (err) => {
      options.signal?.removeEventListener('abort', onAbort)
      reject(err)
    })
  })

  if (status < 200 || status >= 300) {
    throw makeHttpError(`Request failed with status code ${status}`, {
      response: { status, data: data.toString('utf8').slice(0, 500) }
    })
  }
  return { status, headers: res.headers, data }
}

export async function httpGetText(url: string, options: HttpRequestOptions = {}): Promise<HttpResponse<string>> {
  const res = await httpGetBuffer(url, options)
  return { status: res.status, headers: res.headers, data: res.data.toString('utf8') }
}

export async function httpGetJson<T = any>(url: string, options: HttpRequestOptions = {}): Promise<HttpResponse<T>> {
  const res = await httpGetText(url, options)
  return { status: res.status, headers: res.headers, data: JSON.parse(res.data) as T }
}

export async function httpPostJson<T = any>(
  url: string,
  payload: unknown,
  options: HttpRequestOptions = {}
): Promise<HttpResponse<T>> {
  const res = await httpGetText(url, {
    ...options,
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    body: JSON.stringify(payload)
  })
  return { status: res.status, headers: res.headers, data: JSON.parse(res.data) as T }
}

export async function downloadToFile(
  url: string,
  savePath: string,
  options: HttpRequestOptions = {}
): Promise<void> {
  const { res, stream } = await openResponseStream(url, { ...options, method: 'GET' })
  const status = res.statusCode || 0
  if (status < 200 || status >= 300) {
    res.resume()
    throw makeHttpError(`Download failed with status code ${status}`, { response: { status } })
  }
  const writer = createWriteStream(savePath)
  await pipeline(stream, writer)
}
