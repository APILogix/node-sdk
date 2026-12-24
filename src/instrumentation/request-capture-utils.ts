/**
 * request-capture-utils — shared enterprise-grade helpers for HTTP request
 * instrumentation (Express, Fastify, and any future framework adapters).
 *
 * Responsibilities:
 *   1. Single decision point for killswitches, feature flags, backend route
 *      sampling, and local framework integration ignores.
 *   2. Fail-closed header/query/body capture through the active backend-owned
 *      privacy policy and SecurityScrubber.
 *   3. Common metadata extraction (request id, tenant, user, session,
 *      client IP, user agent, referer, content length).
 *
 * Every middleware in the SDK should funnel through this module rather than
 * implementing its own ad-hoc rules. The pipeline still re-applies security
 * scrubbing / sampling later — the helpers here are about (a) cheap early
 * rejection so we don't allocate a context for events we'll never send, and
 * (b) consistent shape for what we do capture.
 */

import { trace } from '@opentelemetry/api'
import { ConfigManager } from '../core/config-manager.js'
import { FeatureController } from '../core/feature-controller.js'
import { KillswitchEngine } from '../core/killswitch-engine.js'
import { SamplingEngine } from '../core/sampling-engine.js'
import { EntitlementGate } from '../core/entitlement-gate.js'
import { SecurityScrubber } from '../processors/security-scrubber.js'
import { extractTraceContext, isValidTraceContextIds } from '../tracing/context-propagation.js'
import { sha256 } from '../utils/hash.js'
import { getLogger } from '../utils/logger.js'
import { safeJsonStringify } from '../utils/safe-json.js'

/** Maximum number of bytes of a request body we will inspect. */
const MAX_BODY_INSPECT_BYTES = 64 * 1024

export interface CaptureGateInput {
  /** Normalized request path (no query string). */
  readonly path: string
  /** HTTP method (will be uppercased for comparison). */
  readonly method: string
  /**
   * Stable identifier for this request. Used by the sampling engine for
   * deterministic decisions — the same id will always produce the same
   * sampled/dropped outcome. Typically the request id resolved from
   * headers or generated upstream.
   */
  readonly sampleKey?: string | (() => string) | undefined
  /** Framework-level ignore list (string prefix or regex). */
  readonly localIgnorePaths?: readonly (string | RegExp)[] | undefined
  /** Framework-level ignored methods (strings, case-insensitive). */
  readonly localIgnoreMethods?: readonly string[] | undefined
  /** Set when caller already ran matchesIgnoredPath(path, localIgnorePaths). */
  readonly ignorePathChecked?: boolean | undefined
}

export interface CaptureGateDecision {
  /** Whether the request should be captured at all. */
  readonly capture: boolean
  /** Why the request was rejected (debug only). */
  readonly reason?: string
  /**
   * Whether sensitive payload capture is currently allowed by remote config.
   * Adapters use this to decide if they should attach `body`, `headers`, etc.
   */
  readonly allowHeaders: boolean
  readonly allowQuery: boolean
  readonly allowBody: boolean
  readonly allowResponse: boolean
  readonly allowCookies: boolean
  /**
   * Whether resolved client IPs should be hashed before being attached to
   * events. Driven by `privacy.piiDetection.maskIPs` (defaults to true).
   */
  readonly maskIp: boolean
  /**
   * The sampling rate that was applied (0..1). Useful for adapters that
   * want to attach `lynktrace.sampling.rate` as a span attribute so the
   * backend can re-weight aggregates.
   */
  readonly sampledRate: number
}

/**
 * Decide whether a request should be captured. Combines:
 *   - Global SDK killswitch (`disableSDK`)
 *   - Per-feature killswitches (`disableTracing` for the request span,
 *     plus the FeatureController gate on `tracing` since request capture
 *     is treated as part of the tracing surface).
 *   - Framework-level ignore paths/methods (cheapest, evaluated first).
 *   - Backend route sampling using longest-prefix rules.
 *
 * Tenant admission remains atomic in the canonical event pipeline.
 */
export function resolveTraceIdForSampling(
  headers: Record<string, string | string[] | undefined>,
  activeSpan?: { spanContext(): { traceId: string; spanId: string; traceFlags: number } },
): string | undefined {
  const spanCtx = activeSpan?.spanContext?.()
  if (spanCtx && isValidTraceContextIds(spanCtx)) return spanCtx.traceId
  try {
    const extracted = extractTraceContext(headers)
    const extCtx = extracted ? trace.getSpanContext(extracted) : undefined
    if (extCtx && isValidTraceContextIds(extCtx)) return extCtx.traceId
  } catch {
    // Fail-open: callers fall back to requestId.
  }
  return undefined
}

export function evaluateCaptureGate(input: CaptureGateInput): CaptureGateDecision {
  const method = (input.method || '').toUpperCase()

  // 1. Local ignores (cheapest — set at middleware registration time).
  if (!input.ignorePathChecked && matchesIgnoredPath(input.path, input.localIgnorePaths)) {
    return denied('local_ignore_path')
  }
  if (input.localIgnoreMethods && input.localIgnoreMethods.some(m => m.toUpperCase() === method)) {
    return denied('local_ignore_method')
  }

  // 2. Global killswitch.
  const killswitch = KillswitchEngine.getInstance()
  if (killswitch?.isSDKDisabled()) {
    return denied('sdk_disabled')
  }

  // The request capture path is part of the tracing surface. If tracing is
  // killed we should not be emitting `request` events either — they would
  // killed we should not be emitting `request` events either - they would
  // be orphan signals without trace correlation.
  if (killswitch?.isKilled('disableTracing')) {
    return denied('tracing_disabled')
  }

  if (!EntitlementGate.isAllowed('requestCapture')) {
    return denied('request_capture_not_entitled')
  }

  // 3. Feature controller — `requestCapture` is its own remote-config flag
  // 3. Feature controller - `requestCapture` is its own remote-config flag
  // in v3. The `tracing` feature controls span emission, not request events.
  // We keep the tracing check as well because requests carry trace context;
  // disabling tracing while still emitting requests would produce orphan
  // signals.
  const featureCtrl = FeatureController.getInstance()
  if (featureCtrl) {
    if (!featureCtrl.isEnabled('requestCapture')) return denied('request_capture_feature_off')
    if (!featureCtrl.isEnabled('tracing')) return denied('tracing_feature_off')
  }

  // 4. A request adapter must never invent privacy policy. Middleware is
  // registered only after initialization, but fail closed if lifecycle races
  // make the active snapshot temporarily unavailable.
  let privacy: ReturnType<ConfigManager['getConfig']>['privacy']
  try {
    privacy = ConfigManager.getInstance().getConfig().privacy
  } catch {
    return denied('config_unavailable')
  }

  // 5. Tenant admission is performed atomically by the canonical event
  // pipeline so manual and automatic request capture share one quota.

  // 6. Backend route sampling uses longest-prefix matching.
  const samplingEngine = SamplingEngine.getInstance()
  let sampledRate = 1
  if (samplingEngine && input.sampleKey !== undefined) {
    const rate = samplingEngine.getRequestSampleRate(input.path)
    if (rate <= 0) return denied('sampling_always_drop')
    if (rate >= 1 && !samplingEngine.isAdaptive()) {
      sampledRate = 1
    } else {
      const sampleKey = typeof input.sampleKey === 'function' ? input.sampleKey() : input.sampleKey
      if (sampleKey) {
        const decision = samplingEngine.shouldSampleRequest(sampleKey, input.path)
        sampledRate = decision.rate
        if (!decision.sampled) return denied(`sampling_${decision.reason}`)
      }
    }
  }

  return {
    capture: true,
    allowHeaders: privacy.capture.headers,
    allowQuery: privacy.capture.query,
    allowBody: privacy.capture.body,
    allowResponse: privacy.capture.response,
    allowCookies: privacy.capture.cookies,
    maskIp: privacy.piiDetection.maskIPs,
    sampledRate,
  }
}

/**
 * Scrub headers using the active SecurityScrubber. If it is unavailable or
 * fails, omit headers rather than inventing local privacy policy.
 */
export function scrubHeaders(headers: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!headers) return undefined

  const scrubber = SecurityScrubber.getInstance()
  if (!scrubber) return undefined
  try {
    const wrapped = scrubber.scrub({ type: 'request', headers } as unknown as never) as unknown as { headers?: Record<string, unknown> }
    return wrapped.headers
  } catch (error) {
    getLogger().debug('SecurityScrubber.scrub(headers) failed; omitting headers', { error })
    return undefined
  }
}

/**
 * Scrub query parameters. Behaviour mirrors `scrubHeaders` — delegate to the
 * SecurityScrubber when available, fall back to the local deny-list otherwise.
 */
export function scrubQuery(query: unknown): Record<string, unknown> | undefined {
  if (!query || typeof query !== 'object' || Array.isArray(query)) return undefined
  const scrubber = SecurityScrubber.getInstance()
  if (!scrubber) return undefined

  try {
    const wrapped = scrubber.scrub({ type: 'request', query } as unknown as never) as unknown as { query?: Record<string, unknown> }
    return wrapped.query
  } catch (error) {
    getLogger().debug('SecurityScrubber.scrub(query) failed; omitting query', { error })
    return undefined
  }
}

/**
 * Best-effort body capture. Adapter-supplied raw body is bounded by
 * `MAX_BODY_INSPECT_BYTES` and always passes through scrubbing.
 *
 * Returns `undefined` if body capture is disabled by remote config or if the
 * body cannot be safely sized.
 */
function estimateJsonBytesBounded(value: unknown, maxBytes: number): { size: number; exceeded: boolean } {
  let bytes = 0
  const stack: unknown[] = [value]
  const seen = new WeakSet<object>()

  while (stack.length > 0) {
    const curr = stack.pop()
    if (curr === null || curr === undefined) {
      bytes += 4
    } else if (typeof curr === 'string') {
      bytes += curr.length + 2
    } else if (typeof curr === 'number' || typeof curr === 'boolean') {
      bytes += 8
    } else if (curr instanceof Uint8Array) {
      bytes += curr.byteLength
    } else if (typeof curr === 'object') {
      if (seen.has(curr)) {
        bytes += 12
        continue
      }
      seen.add(curr)
      if (Array.isArray(curr)) {
        bytes += 2 + curr.length
        for (let i = 0; i < curr.length; i++) stack.push(curr[i])
      } else {
        bytes += 2
        for (const [k, v] of Object.entries(curr)) {
          bytes += k.length + 4
          if (bytes > maxBytes) return { size: bytes, exceeded: true }
          stack.push(v)
        }
      }
    }
    if (bytes > maxBytes) return { size: bytes, exceeded: true }
  }

  return { size: bytes, exceeded: false }
}

export function captureBodySnapshot(rawBody: unknown, allowBody: boolean): {
  bodySize: number | undefined
  body: Record<string, unknown> | undefined
} {
  if (!allowBody) {
    const cheapSize = rawBody != null && typeof rawBody === 'object' && !(rawBody instanceof Uint8Array)
      ? undefined
      : computeBodySize(rawBody)
    return { bodySize: cheapSize, body: undefined }
  }

  if (rawBody == null) return { bodySize: 0, body: undefined }
  if (typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    return { bodySize: computeBodySize(rawBody), body: undefined }
  }

  const estimate = estimateJsonBytesBounded(rawBody, MAX_BODY_INSPECT_BYTES)
  if (estimate.exceeded) {
    return { bodySize: estimate.size, body: { __truncated: true } }
  }

  const size = computeBodySize(rawBody)

  const scrubber = SecurityScrubber.getInstance()
  if (!scrubber) return { bodySize: size, body: undefined }
  try {
    const wrapped = scrubber.scrub({ type: 'request', body: rawBody as Record<string, unknown> } as unknown as never) as unknown as { body?: Record<string, unknown> }
    return { bodySize: size, body: wrapped.body }
  } catch (error) {
    getLogger().debug('SecurityScrubber.scrub(body) failed; omitting body', { error })
    return { bodySize: size, body: undefined }
  }
}

/**
 * Extract a header value as a single string. Multi-value headers collapse to
 * the first entry — consistent with how Node's http module reports them.
 */
export function headerString(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0]
  if (typeof value === 'string') return value
  return undefined
}



/**
 * Resolve the originating client IP.
 *
 * `X-Forwarded-For` / `X-Real-IP` are client-controllable headers — any
 * caller can spoof them unless a trusted proxy overwrites them upstream.
 * They are therefore only honored when the immediate peer
 * (`socketRemoteAddress`) is in `trustedProxies` (exact IP match, or `*`
 * to trust any peer — only safe when the app is unreachable except via a
 * proxy). With no trusted proxies configured (the default), the socket
 * address is authoritative and forwarding headers are ignored.
 */
const IP_HASH_CACHE_MAX = 1024
const ipHashCache = new Map<string, string>()

export function resolveClientIp(
  headers: Record<string, string | string[] | undefined>,
  socketRemoteAddress?: string | undefined,
  trustedProxies?: readonly string[] | undefined,
  maskIp?: boolean | undefined,
  preferredIp?: string | undefined,
): string | undefined {
  const rawIp = preferredIp ?? resolveRawClientIp(headers, socketRemoteAddress, trustedProxies)
  if (!rawIp) return undefined
  if (maskIp ?? true) {
    const cached = ipHashCache.get(rawIp)
    if (cached !== undefined) return cached
    const hashed = sha256(rawIp).slice(0, 16)
    if (ipHashCache.size >= IP_HASH_CACHE_MAX) {
      const oldest = ipHashCache.keys().next().value
      if (oldest !== undefined) ipHashCache.delete(oldest)
    }
    ipHashCache.set(rawIp, hashed)
    return hashed
  }
  return rawIp
}

function resolveRawClientIp(
  headers: Record<string, string | string[] | undefined>,
  socketRemoteAddress?: string | undefined,
  trustedProxies?: readonly string[] | undefined,
): string | undefined {
  if (!headers || typeof headers !== 'object') return socketRemoteAddress
  if (socketRemoteAddress && isTrustedProxy(socketRemoteAddress, trustedProxies)) {
    const xff = headerString(headers['x-forwarded-for'] ?? headers['X-Forwarded-For'])
    if (xff) {
      const first = xff.split(',')[0]?.trim()
      if (first) return first
    }
    const real = headerString(headers['x-real-ip'] ?? headers['X-Real-IP'])
    if (real) return real
  }
  return socketRemoteAddress
}

/** Exact-match trusted proxy check; `*` trusts every peer. */
function isTrustedProxy(
  socketRemoteAddress: string,
  trustedProxies: readonly string[] | undefined,
): boolean {
  if (!trustedProxies || trustedProxies.length === 0) return false
  const normalized = socketRemoteAddress.startsWith('::ffff:')
    ? socketRemoteAddress.slice('::ffff:'.length)
    : socketRemoteAddress
  return trustedProxies.some(proxy => {
    if (proxy === '*') return true
    const entry = proxy.startsWith('::ffff:') ? proxy.slice('::ffff:'.length) : proxy
    return entry === normalized || proxy === socketRemoteAddress
  })
}

/** Match a path against either string prefixes or regex patterns. */
export function matchesIgnoredPath(
  path: string,
  patterns: readonly (string | RegExp)[] | undefined,
): boolean {
  if (!patterns || patterns.length === 0) return false
  return patterns.some(p => (typeof p === 'string' ? path.startsWith(p) : p.test(path)))
}

// ─── Internal helpers ───────────────────────────────────────────────────────

const DENIED_CACHE = new Map<string, CaptureGateDecision>()

function denied(reason: string): CaptureGateDecision {
  let cached = DENIED_CACHE.get(reason)
  if (!cached) {
    cached = Object.freeze({
      capture: false,
      reason,
      allowHeaders: false,
      allowQuery: false,
      allowBody: false,
      allowResponse: false,
      allowCookies: false,
      maskIp: true,
      sampledRate: 0,
    })
    if (DENIED_CACHE.size < 64) DENIED_CACHE.set(reason, cached)
  }
  return cached
}

function computeBodySize(rawBody: unknown): number | undefined {
  if (rawBody == null) return 0
  if (typeof rawBody === 'string') return Buffer.byteLength(rawBody)
  if (typeof rawBody === 'number' || typeof rawBody === 'boolean' || typeof rawBody === 'bigint') {
    return Buffer.byteLength(String(rawBody))
  }
  if (rawBody instanceof Uint8Array) return rawBody.byteLength
  if (typeof rawBody === 'object') {
    try {
      return Buffer.byteLength(safeJsonStringify(rawBody))
    } catch {
      return undefined
    }
  }
  return undefined
}
