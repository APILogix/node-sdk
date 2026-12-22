import http from 'node:http'
import https from 'node:https'
import { context as otelContext } from '@opentelemetry/api'
import { suppressTracing } from '@opentelemetry/core'

const MAX_RESPONSE_BODY_BYTES = 256 * 1024
const NULL_BODY_STATUSES = new Set([101, 204, 205, 304])

export interface NodeHttpAgents {
  readonly http: http.Agent
  readonly https: https.Agent
}

export interface NodeHttpRequestInit {
  readonly method: string
  readonly headers: Record<string, string>
  readonly body: Uint8Array
  readonly signal?: AbortSignal | undefined
  readonly keepAlive?: boolean | undefined
}

function toAbortError(reason: unknown): Error {
  if (reason instanceof Error) return reason
  const err = new Error(typeof reason === 'string' ? reason : 'The operation was aborted')
  err.name = 'AbortError'
  return err
}

function createTimeoutError(timeoutMs: number): Error {
  const err = new Error(`Transport request timed out after ${timeoutMs}ms`)
  err.name = 'AbortError'
  return err
}

function toHeaders(raw: http.IncomingHttpHeaders): Headers {
  const headers = new Headers()
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined) continue
    if (Array.isArray(value)) {
      for (const item of value) headers.append(key, item)
    } else {
      headers.append(key, value)
    }
  }
  return headers
}

function executeOnce(
  parsed: URL,
  init: NodeHttpRequestInit,
  agents: NodeHttpAgents | undefined,
  timeoutMs: number,
): Promise<{ response: Response; reusedSocket: boolean }> {
  return new Promise((resolve, reject) => {
    const signal = init.signal
    if (signal?.aborted) {
      reject(toAbortError(signal.reason))
      return
    }

    const isHttps = parsed.protocol === 'https:'
    const requester = isHttps ? https.request : http.request
    const agent = init.keepAlive === false
      ? false
      : (isHttps ? agents?.https : agents?.http) ?? false

    const headers: http.OutgoingHttpHeaders = {
      ...init.headers,
      'Content-Length': String(init.body.byteLength),
    }

    let settled = false
    let timedOut = false
    const reqRef: { current?: http.ClientRequest } = {}

    const cleanup = () => {
      if (signal) signal.removeEventListener('abort', onAbort)
      reqRef.current?.setTimeout(0)
    }

    const fail = (err: unknown) => {
      if (settled) return
      settled = true
      cleanup()
      reject(err)
    }

    const onAbort = () => {
      const err = toAbortError(signal?.reason)
      reqRef.current?.destroy(err)
      fail(err)
    }

    const req = requester(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || undefined,
        path: `${parsed.pathname}${parsed.search}`,
        method: init.method,
        headers,
        agent,
      },
      (res) => {
        const status = res.statusCode ?? 500
        const chunks: Buffer[] = []
        let totalBytes = 0
        let overflowed = false

        res.on('data', (chunk: Buffer) => {
          if (overflowed) return
          totalBytes += chunk.byteLength
          if (totalBytes > MAX_RESPONSE_BODY_BYTES) {
            overflowed = true
            chunks.length = 0
            // Drain remaining bytes so the keep-alive socket returns cleanly.
            res.resume()
            return
          }
          chunks.push(chunk)
        })

        res.on('error', (err) => {
          res.resume()
          if (settled) return
          if (timedOut) {
            fail(createTimeoutError(timeoutMs))
          } else {
            fail(err)
          }
        })

        res.on('end', () => {
          if (settled) return
          settled = true
          cleanup()
          const merged = overflowed || NULL_BODY_STATUSES.has(status)
            ? null
            : Buffer.concat(chunks, totalBytes)
          const body = merged
            ? new Uint8Array(merged.buffer, merged.byteOffset, merged.byteLength)
            : null
          resolve({
            response: new Response(body, {
              status,
              statusText: res.statusMessage ?? '',
              headers: toHeaders(res.headers),
            }),
            reusedSocket: Boolean(req?.reusedSocket),
          })
        })
      },
    )

    reqRef.current = req

    if (signal) signal.addEventListener('abort', onAbort, { once: true })

    if (timeoutMs > 0 && Number.isFinite(timeoutMs)) {
      req.setTimeout(timeoutMs, () => {
        timedOut = true
        const err = createTimeoutError(timeoutMs)
        req?.destroy(err)
        fail(err)
      })
    }

    req.on('error', (err) => {
      if (timedOut) {
        fail(createTimeoutError(timeoutMs))
        return
      }
      const wrapped = err as NodeJS.ErrnoException & { __reusedSocket?: boolean }
      if (req?.reusedSocket) wrapped.__reusedSocket = true
      fail(wrapped)
    })

    req.end(init.body)
  })
}

/**
 * Sends a batch HTTP/HTTPS request over built-in `node:http` / `node:https`
 * with OTel self-tracing suppression, explicit timeout/abort teardown,
 * guaranteed response draining, and a single retry on `ECONNRESET` for stale
 * reused keep-alive sockets.
 */
export function sendNodeHttpRequest(
  url: string,
  init: NodeHttpRequestInit,
  agents: NodeHttpAgents | undefined,
  timeoutMs: number,
): Promise<Response> {
  const parsed = new URL(url)
  return otelContext.with(suppressTracing(otelContext.active()), async () => {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const { response } = await executeOnce(parsed, init, agents, timeoutMs)
        return response
      } catch (err) {
        const nodeErr = err as NodeJS.ErrnoException & { __reusedSocket?: boolean }
        const canRetryStaleSocket =
          attempt === 0 &&
          !init.signal?.aborted &&
          nodeErr?.code === 'ECONNRESET' &&
          Boolean(nodeErr.__reusedSocket)
        if (!canRetryStaleSocket) throw err
      }
    }
    throw new Error('Unreachable transport retry state')
  })
}
