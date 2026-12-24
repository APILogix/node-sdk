import { createRequire } from 'node:module'
import { context as otelContext } from '@opentelemetry/api'
import { client } from '../core/client.js'

type SuppressFn = (ctx: ReturnType<typeof otelContext.active>) => ReturnType<typeof otelContext.active>

let cachedSuppressTracing: SuppressFn | null = null

function getSuppressTracing(): SuppressFn | null {
  if (client.options?.mode === 'light') return null
  if (cachedSuppressTracing) return cachedSuppressTracing
  try {
    const req = createRequire(import.meta.url)
    const core = req('@opentelemetry/core') as typeof import('@opentelemetry/core')
    cachedSuppressTracing = core.suppressTracing
  } catch {
    return null
  }
  return cachedSuppressTracing
}

/** Run `fn` with OpenTelemetry tracing suppressed outside light mode. */
export function withTracingSuppressed<T>(fn: () => T): T {
  const suppress = getSuppressTracing()
  if (!suppress) return fn()
  return otelContext.with(suppress(otelContext.active()), fn)
}
