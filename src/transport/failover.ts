import { getProxyDispatcher } from '../utils/proxy.js'

export function validFallback(primary: string, secondary: string): boolean {
  try {
    const from = new URL(primary)
    const to = new URL(secondary)
    return !to.username && !to.password && !to.search && !to.hash &&
      to.origin !== from.origin && to.pathname === from.pathname &&
      (to.protocol === 'https:' || (from.protocol === 'http:' && to.protocol === 'http:' &&
        ['localhost', '127.0.0.1', '[::1]'].includes(to.hostname)))
  } catch { return false }
}

/** A single retry under the original abort signal. Never replay quota or auth errors. */
export async function sendWithFallback(
  send: typeof fetch, primary: string, secondary: string, init: RequestInit,
  signal: AbortSignal, budgetMs: number, expected?: number,
): Promise<Response> {
  if (!validFallback(primary, secondary)) throw new Error('Invalid fallback route')
  const first = new AbortController()
  const timer = setTimeout(() => first.abort(), Math.max(1, Math.floor(budgetMs * 0.6)))
  timer.unref?.()
  let response: Response | undefined
  try {
    response = await send(primary, { ...init, signal: AbortSignal.any([signal, first.signal]), redirect: 'manual' })
  } catch (error) {
    if (signal.aborted) throw error
  } finally { clearTimeout(timer) }
  if (!response || response.status === 408 || response.status >= 500) {
    if (response?.headers.has('retry-after')) return response
    void response?.body?.cancel().catch(() => {})
    signal.throwIfAborted()
    const dispatcher = getProxyDispatcher(secondary)
    response = await send(secondary, {
      method: init.method, headers: init.headers, body: init.body, signal,
      redirect: 'manual', ...(dispatcher ? { dispatcher } : {}),
    } as RequestInit)
  }
  if (expected !== undefined && response.ok &&
      (response.status !== 202 || response.headers.get('x-lynktrace-queued') !== String(expected))) {
    void response.body?.cancel().catch(() => {})
    throw new Error('Incomplete durable ingestion receipt')
  }
  return response
}
