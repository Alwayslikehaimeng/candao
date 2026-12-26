import { createConnection } from 'net'
import type { ProxyConfig } from '../../shared/types'

// 常见代理端口（Clash、V2Ray、Clash Verge 等）
const COMMON_PROXY_PORTS = [7890, 7897, 7891, 1080, 10808, 33210]

// 全局统一代理配置（由设置页或启动自动检测更新）
let currentProxy: ProxyConfig = { enabled: false, protocol: 'http', host: '', port: 0 }

export function getProxyConfig(): ProxyConfig {
  return { ...currentProxy }
}

// 缓存一次自动探测到的系统代理，避免未手动配置代理时无法访问外网
let detectedFallbackProxy: { protocol: 'http' | 'socks5'; host: string; port: number } | null | undefined = undefined

export async function resolveEffectiveProxy(
  userProxy?: ProxyConfig
): Promise<{ protocol: string; host: string; port: number } | undefined> {
  if (userProxy !== undefined) {
    if (userProxy.enabled && userProxy.host && userProxy.port) {
      return { protocol: userProxy.protocol, host: userProxy.host, port: userProxy.port }
    }
  }
  const active = getActiveProxy()
  if (active) return active

  if (detectedFallbackProxy === undefined) {
    detectedFallbackProxy = await detectSystemProxy()
    if (detectedFallbackProxy) {
      console.log('[代理] 自动回退使用系统代理:', `${detectedFallbackProxy.protocol}://${detectedFallbackProxy.host}:${detectedFallbackProxy.port}`)
    }
  }
  return detectedFallbackProxy || undefined
}

export function setProxyConfig(config: ProxyConfig): void {
  currentProxy = { ...config }
  // 用户修改代理配置后清空回退缓存
  detectedFallbackProxy = undefined
}

export function getActiveProxy(): { protocol: string; host: string; port: number } | undefined {
  if (!currentProxy.enabled || !currentProxy.host || !currentProxy.port) {
    return undefined
  }
  return {
    protocol: currentProxy.protocol,
    host: currentProxy.host,
    port: currentProxy.port
  }
}

async function checkPort(host: string, port: number, timeout = 300): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ host, port }, () => {
      socket.destroy()
      resolve(true)
    })
    socket.setTimeout(timeout)
    socket.on('timeout', () => { socket.destroy(); resolve(false) })
    socket.on('error', () => { socket.destroy(); resolve(false) })
  })
}

export async function detectSystemProxy(): Promise<{ protocol: 'http' | 'socks5'; host: string; port: number } | null> {
  // 1. 检查环境变量
  const envProxy = process.env.HTTPS_PROXY || process.env.https_proxy ||
                   process.env.HTTP_PROXY || process.env.http_proxy ||
                   process.env.ALL_PROXY || process.env.all_proxy

  if (envProxy) {
    const match = envProxy.match(/^(socks5|http|https):\/\/([^:]+):(\d+)/i)
    if (match) {
      const proto = match[1].toLowerCase() === 'socks5' ? 'socks5' : 'http'
      return { protocol: proto, host: match[2], port: parseInt(match[3]) }
    }
  }

  // 2. 检查常见本地代理端口
  for (const port of COMMON_PROXY_PORTS) {
    if (await checkPort('127.0.0.1', port)) {
      const protocol: 'http' | 'socks5' = port === 7891 ? 'socks5' : 'http'
      return { protocol, host: '127.0.0.1', port }
    }
  }

  return null
}
