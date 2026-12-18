import { createRequire } from 'node:module'
import type { ProxyAgent } from 'undici'

let cachedDispatcher: unknown = null
let cachedProxyUrl: string | null = null

/**
 * Returns an undici ProxyAgent dispatcher or undefined if no proxy is configured
 * or the target URL matches NO_PROXY. Proxy support is a runtime dependency;
 * invalid proxy configuration throws rather than silently bypassing the proxy.
 */
export function getProxyDispatcher(targetUrl: string): unknown {
  const url = new URL(targetUrl)
  const noProxy = process.env.NO_PROXY || process.env.no_proxy
  if (noProxy) {
    const parts = noProxy.split(',').map((p) => p.trim().toLowerCase())
    const host = url.hostname.toLowerCase()
    const port = url.port || (url.protocol === 'https:' ? '443' : '80')
    if (
      parts.some((part) => {
        if (part === '*') return true
        const match = part.match(/^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/)
        if (!match || (match[2] && match[2] !== port)) return false
        const domain = match[1]!.replace(/^\*?\./, '')
        return host === domain || host.endsWith('.' + domain)
      })
    ) {
      return undefined
    }
  }

  const isHttps = url.protocol === 'https:'
  const proxyUrl = isHttps
    ? process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy
    : process.env.HTTP_PROXY || process.env.http_proxy

  if (!proxyUrl) return undefined

  if (cachedDispatcher && cachedProxyUrl === proxyUrl) {
    return cachedDispatcher
  }

  const { ProxyAgent } = createRequire(import.meta.url)('undici') as typeof import('undici')
  const dispatcher = new ProxyAgent(proxyUrl)
  const previous = cachedDispatcher as ProxyAgent | null
  cachedDispatcher = dispatcher
  cachedProxyUrl = proxyUrl
  if (previous) void previous.close().catch(() => {})
  return dispatcher
}

export function resetProxyDispatcher(): void {
  const previous = cachedDispatcher as ProxyAgent | null
  cachedDispatcher = null
  cachedProxyUrl = null
  if (previous) void previous.close().catch(() => {})
}
