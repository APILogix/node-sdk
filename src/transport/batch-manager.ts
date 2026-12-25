import type { SDKEvent, Event } from '../types/event.js'
import type { TransportRetryConfig } from '../types/config.js'
import { getLogger } from '../utils/logger.js'
import { TransportEventQueue, estimateEventBytes, MAX_BUFFERED_BYTES_PER_ROUTE, routeEvictionRank, type QueueDropInfo, type QueueDropReason } from './transport-event-queue.js'
import type { SharedBufferBudget } from '../utils/buffer-budget.js'
import { ConnectionManager } from './connection-manager.js'
import { HealthMonitor } from './health-monitor.js'
import type { EnterpriseRoute, RouteDefinition } from './route-registry.js'
import { withTracingSuppressed } from '../utils/otel-suppress.js'
import { SecurityScrubber } from '../processors/security-scrubber.js'
import { sanitizeEvent } from '../processors/sanitizer.js'
import { persistentStorage } from '../storage/persistent-storage.js'
import { persistenceGovernor } from '../storage/persistence-governor.js'
import { costGovernor } from '../utils/cost-governor.js'
import { compressGzip, MIN_COMPRESSION_BYTES } from '../utils/compression.js'
import { compressionStarted, compressionCompleted } from './compression-diagnostics.js'
import { ConfigManager, inspectTelemetryResponse } from '../core/config-manager.js'
import { quotaController } from '../core/quota-controller.js'
import { toError } from '../core/errors.js'
import { sdkConsoleDebug } from '../utils/console-debug.js'
import { SerializationPool } from './serialization-pool.js'
import { safeJsonStringify } from '../utils/safe-json.js'
import { generateId } from '../utils/uuid.js'
import { client } from '../core/client.js'
import { detectResources } from '../utils/resource-detector.js'
import { invokeAsyncHook } from '../utils/observe-async-result.js'
import { sanitizeResourceAttributes, type ResourceValue } from '../utils/resource-context.js'
import { getProxyDispatcher, hasProxyForTarget } from '../utils/proxy.js'
import { sendWithFallback } from './failover.js'
import { sendNodeHttpRequest } from './node-http-client.js'
import { encodeWire, prepareScrubbedBatch, restoreEvent, compactEventForWire } from './wire-snapshot.js'
import { SAFETY_CEILINGS } from '../constants/limits.js'

const WORKER_SERIALIZATION_THRESHOLD_BYTES = 50 * 1024 // 50KB

let cachedResourceInput: unknown
let cachedResourceScrubber: SecurityScrubber | null | undefined
let cachedResourceRevision = -1
let cachedResourceValue: Readonly<Record<string, ResourceValue>> | undefined

function getCachedResourceAttributes(scrubber: SecurityScrubber | null): Readonly<Record<string, ResourceValue>> {
  const raw = client.resource ?? detectResources(client.metadata.sdkVersion, client.options?.mode !== 'light' && client.initialized)
  const revision = scrubber ? scrubber.policyRevision : -1
  if (
    cachedResourceValue &&
    raw === cachedResourceInput &&
    scrubber === cachedResourceScrubber &&
    revision === cachedResourceRevision
  ) {
    return cachedResourceValue
  }
  const sanitized = Object.freeze(sanitizeResourceAttributes(raw, scrubber))
  cachedResourceInput = raw
  cachedResourceScrubber = scrubber
  cachedResourceRevision = revision
  cachedResourceValue = sanitized
  return sanitized
}

export type FlushReason = 'size' | 'bytes' | 'timer' | 'shutdown' | 'immediate' | 'other'
export type FlushReasonCounts = Record<FlushReason, number>

/** Sliding-window POST rate limiter (supports custom window durations for per-route, global, and fatal caps). */
export class PostRateLimiter {
  private readonly timestamps: number[] = []
  readonly maxPostsPerWindow: number
  readonly windowMs: number

  constructor(maxPostsPerWindow: number, windowMs = 1_000, private readonly now: () => number = Date.now) {
    this.maxPostsPerWindow = Math.max(1, Math.floor(maxPostsPerWindow))
    this.windowMs = Math.max(1, Math.floor(windowMs))
  }

  /** Backward-compatible getter for 1-second limiters. */
  get maxPostsPerSecond(): number {
    return this.maxPostsPerWindow
  }

  private prune(at: number): void {
    const cutoff = at - this.windowMs
    while (this.timestamps.length > 0 && this.timestamps[0]! <= cutoff) {
      this.timestamps.shift()
    }
  }

  canAcquire(at = this.now()): boolean {
    this.prune(at)
    return this.timestamps.length < this.maxPostsPerWindow
  }

  tryAcquire(at = this.now()): boolean {
    this.prune(at)
    if (this.timestamps.length >= this.maxPostsPerWindow) return false
    this.timestamps.push(at)
    return true
  }

  msUntilAvailable(at = this.now()): number {
    this.prune(at)
    if (this.timestamps.length < this.maxPostsPerWindow) return 0
    return Math.max(1, this.windowMs - (at - this.timestamps[0]!))
  }
}

/** Sliding-window uncompressed byte rate limiter shared across routes on a TransportRouter. */
export class ByteRateLimiter {
  private readonly entries: Array<{ at: number; bytes: number }> = []
  private head = 0
  private runningBytes = 0
  readonly maxBytesPerWindow: number
  readonly windowMs: number

  constructor(maxBytesPerWindow: number, windowMs = 1_000, private readonly now: () => number = Date.now) {
    this.maxBytesPerWindow = Math.max(1, Math.floor(maxBytesPerWindow))
    this.windowMs = Math.max(1, Math.floor(windowMs))
  }

  private prune(at: number): void {
    const cutoff = at - this.windowMs
    while (this.head < this.entries.length && this.entries[this.head]!.at <= cutoff) {
      this.runningBytes -= this.entries[this.head]!.bytes
      this.head++
    }
    if (this.head > 0 && (this.head === this.entries.length || this.head >= 128)) {
      this.entries.splice(0, this.head)
      this.head = 0
    }
    if (this.runningBytes < 0) this.runningBytes = 0
  }

  msUntilAvailable(bytes: number, at = this.now()): number {
    this.prune(at)
    if (this.runningBytes === 0 || this.runningBytes + bytes <= this.maxBytesPerWindow) return 0
    let freed = 0
    for (let i = this.head; i < this.entries.length; i++) {
      freed += this.entries[i]!.bytes
      if (this.runningBytes - freed + bytes <= this.maxBytesPerWindow) {
        return Math.max(1, this.windowMs - (at - this.entries[i]!.at))
      }
    }
    return Math.max(1, this.windowMs - (at - this.entries[this.head]!.at))
  }

  record(bytes: number, at = this.now()): void {
    this.prune(at)
    const safeBytes = Math.max(0, Math.floor(bytes))
    this.entries.push({ at, bytes: safeBytes })
    this.runningBytes += safeBytes
  }
}

function isFatalErrorEvent(event: SDKEvent): boolean {
  if (event.type !== 'error') return false
  return event.severity === 'fatal' || (event as { classification?: { fatal?: boolean } }).classification?.fatal === true
}

export interface BatchManagerOptions {
  readonly route: EnterpriseRoute
  readonly definition: RouteDefinition
  readonly apiKey: string
  readonly queue: TransportEventQueue
  readonly connectionManager: ConnectionManager
  readonly healthMonitor: HealthMonitor
  readonly maxBatchSize: number
  /** @deprecated No longer triggers flushes; retained for option compatibility. */
  readonly minBatchSize?: number
  readonly maxWaitTimeMs: number
  readonly maxPayloadBytes: number
  /** Byte threshold strictly below maxPayloadBytes that triggers/caps a batch. */
  readonly maxBatchBytes?: number
  /** True only for explicit immediate routes (errors, crons). */
  readonly immediate?: boolean
  readonly postRateLimiter?: PostRateLimiter
  readonly globalRateLimiter?: PostRateLimiter
  readonly byteRateLimiter?: ByteRateLimiter
  readonly fatalRateLimiter?: PostRateLimiter
  /** Maximum batch event count when deferred by rate limiting (defaults to SAFETY_CEILINGS.batchSize = 5,000). */
  readonly maxDeferredBatchSize?: number
  readonly socketTimeoutMs: number
  /** Compression algorithm used. Defaults to 'none' for crons, 'gzip' for all other telemetry routes. */
  readonly compression?: 'gzip' | 'none' | undefined
  readonly keepAlive: boolean
  readonly retry: TransportRetryConfig
  readonly onDrop?: (info: QueueDropInfo) => void
  readonly fetchImpl?: typeof fetch
  readonly budget?: SharedBufferBudget | undefined
}

export interface BatchManagerStats {
  readonly route: EnterpriseRoute
  readonly queuedEvents: number
  readonly batchedEvents: number
  readonly inFlightSends: number
  readonly totalSent: number
  readonly totalDropped: number
  readonly totalFailed: number
  readonly totalRetries: number
  readonly totalRequests: number
  readonly avgBatchSize: number
  readonly flushReasons: Readonly<FlushReasonCounts>
  readonly queueHighWaterMark: number
  readonly rateLimitDeferrals: number
}

const WARMUP_SUCCESS_THRESHOLD = 5
const MAX_BATCH_RETENTION_AGE_MS = 300_000 // 5 minutes max retention before dropping stale retries

export class BatchManager {
  private timer: ReturnType<typeof setTimeout> | null = null
  private rateLimitTimer: ReturnType<typeof setTimeout> | null = null
  private activeSends = 0
  private readonly activeSendPromises = new Set<Promise<void>>()
  private readonly activeBatches = new Set<readonly SDKEvent[]>()
  private readonly activeAbortControllers = new Set<AbortController>()
  private purgedGeneration = 0
  private readonly handedOffEvents = new WeakSet<object>()
  private delayedEventCount = 0
  private delayedBytes = 0
  private readonly pendingRetryPromises = new Set<Promise<void>>()
  private readonly pendingRetryTimers = new Map<ReturnType<typeof setTimeout>, { events: SDKEvent[]; bytes: number; resolve: () => void }>()
  private readonly retryAttempts = new Map<string, number>()
  private readonly firstAttemptTimestamps = new Map<string, number>()
  private readonly persistedEvents = new WeakSet<object>()
  private batched = 0
  private totalSent = 0
  private totalDropped = 0
  private totalFailed = 0
  private totalRetries = 0
  private totalRequests = 0
  private totalBatchEvents = 0
  private readonly flushReasons: FlushReasonCounts = {
    size: 0,
    bytes: 0,
    timer: 0,
    shutdown: 0,
    immediate: 0,
    other: 0,
  }
  private destroyed = false
  private firstQueuedAt = 0
  private deferredByRateLimit = false
  private rateLimitDeferrals = 0
  private serializationBatchSizeLimit = Number.POSITIVE_INFINITY
  private readonly maxBatchBytes: number
  private readonly maxDeferredBatchSize: number
  private readonly fetchImpl: typeof fetch
  private readonly hasCustomFetch: boolean

  constructor(private readonly options: BatchManagerOptions) {
    this.hasCustomFetch = options.fetchImpl !== undefined
    this.fetchImpl = options.fetchImpl ?? fetch
    const fallbackBytes = Math.max(1, Math.min(options.maxPayloadBytes - 1, Math.floor(options.maxPayloadBytes * 0.9)))
    this.maxBatchBytes = options.maxBatchBytes !== undefined
      ? Math.max(1, Math.min(options.maxPayloadBytes - 1, Math.floor(options.maxBatchBytes)))
      : fallbackBytes
    this.maxDeferredBatchSize = Math.max(
      options.maxBatchSize,
      Math.min(SAFETY_CEILINGS.batchSize, Math.floor(options.maxDeferredBatchSize ?? SAFETY_CEILINGS.batchSize)),
    )
  }

  enqueue(event: SDKEvent): boolean {
    if (this.destroyed) return false
    const accepted = this.options.queue.enqueue(event)
    if (!accepted) return false
    const currentQueueSize = this.options.queue.size()
    const maxSize = this.options.queue.maxSize
    if (currentQueueSize <= 50 || (currentQueueSize < maxSize && currentQueueSize % 500 === 0)) {
      sdkConsoleDebug('event batched', {
        route: this.options.route,
        eventType: event.type,
        eventId: event.eventId,
        queueSize: currentQueueSize,
      })
    }
    sdkConsoleDebug('batch enqueue', {
      route: this.options.route,
      eventType: event.type,
      eventId: event.eventId,
      queueSize: this.options.queue.size(),
      minBatchSize: this.options.minBatchSize,
      maxBatchSize: this.options.maxBatchSize,
    })

    if (!this.firstQueuedAt) this.firstQueuedAt = Date.now()

    if (this.isImmediateDispatch() || (this.options.route === 'errors' && isFatalErrorEvent(event))) {
      this.pump(false, undefined, 'immediate')
    } else if (this.deferredByRateLimit) {
      // Rate limit timer is armed; let the batch grow up to the clamp maximum without busy-pumping.
      this.ensureTimer()
    } else if (this.options.queue.size() >= this.getEffectiveMaxBatchSize()) {
      this.pump(false, undefined, 'size')
    } else if (this.options.queue.getBufferedWireBytes() >= this.maxBatchBytes) {
      this.pump(false, undefined, 'bytes')
    } else {
      this.ensureTimer()
    }
    return true
  }

  /** Drain without event-loop polling; waits only on tracked work promises. */
  async flush(timeoutMs = 4_000, reason: FlushReason = 'other'): Promise<void> {
    this.clearTimer()
    this.clearRateLimitTimer()
    const deadline = Date.now() + Math.max(0, timeoutMs)
    let failedRounds = 0
    let deferBackoffRetries = quotaController.isExhausted(this.options.route)

    while (true) {
      // A Retry-After timer is not useful work during an active quota
      // backoff: its event is already durable, and waiting for that timer
      // makes explicit flush/shutdown consume the whole lifecycle budget.
      // Continue draining queued and active work (including fatal events),
      // but leave delayed retries for automatic recovery after the backoff.
      if (quotaController.isExhausted(this.options.route)) deferBackoffRetries = true
      const hasWork = !this.options.queue.isEmpty()
        || this.activeSendPromises.size > 0
        || (!deferBackoffRetries && this.pendingRetryPromises.size > 0)
      if (!hasWork) break

      if (Date.now() >= deadline) break
      const failuresBeforeRound = this.totalFailed + this.totalDropped
      this.pump(true, deadline, reason)
      const work = [
        ...this.activeSendPromises,
        ...(deferBackoffRetries ? [] : this.pendingRetryPromises),
      ]
      if (work.length === 0) break
      const remainingMs = deadline - Date.now()
      if (remainingMs <= 0) break
      const completed = await settleWithin(work, remainingMs)
      if (!completed) break
      // Counters measure events, not attempts. A single failed batch can hold
      // hundreds of events and must not consume the entire flush retry budget.
      if (this.totalFailed + this.totalDropped > failuresBeforeRound) {
        if (++failedRounds >= Math.max(5, this.options.retry.maxRetries + 1)) break
      }
    }
  }

  /**
   * Drop every queued and retrying event immediately and abort in-flight sends
   * without requeuing or persisting them (used when transport/SDK killswitches activate).
   */
  purge(reason: QueueDropReason = 'transport_disabled'): number {
    this.purgedGeneration++
    this.clearTimer()
    this.clearRateLimitTimer()

    let dropped = 0
    for (const [timer, pending] of this.pendingRetryTimers) {
      clearTimeout(timer)
      this.options.budget?.release(pending.bytes)
      dropped += pending.events.length
      pending.resolve()
    }
    this.delayedEventCount = 0
    this.delayedBytes = 0
    this.pendingRetryTimers.clear()
    this.pendingRetryPromises.clear()
    this.retryAttempts.clear()
    this.firstAttemptTimestamps.clear()

    const queued = this.options.queue.size()
    if (queued > 0) {
      this.options.queue.clear()
      dropped += queued
    }
    this.firstQueuedAt = 0

    for (const controller of this.activeAbortControllers) controller.abort()

    if (dropped > 0) {
      this.totalDropped += dropped
      this.options.onDrop?.({
        route: this.options.route,
        reason,
        count: dropped,
      })
    }
    return dropped
  }

  /**
   * Stop new work, cancel delayed retries, abort active requests, and return
   * any batches that could not be quiesced within the bounded wait.
   */
  async shutdown(timeoutMs = 4_000): Promise<SDKEvent[]> {
    this.destroyed = true
    this.clearTimer()
    this.clearRateLimitTimer()
    this.cancelPendingRetries()
    for (const controller of this.activeAbortControllers) controller.abort()

    const completed = await settleWithin([...this.activeSendPromises], Math.max(1, timeoutMs))
    this.cancelPendingRetries()
    this.retryAttempts.clear()
    this.firstAttemptTimestamps.clear()
    if (completed) return []

    const residual = [...this.activeBatches].flatMap(events => [...events])
    for (const event of residual) this.handedOffEvents.add(restoreEvent(event))
    return residual
  }

  getStats(): BatchManagerStats {
    return {
      route: this.options.route,
      queuedEvents: this.options.queue.size(),
      batchedEvents: this.batched,
      inFlightSends: this.activeSends,
      totalSent: this.totalSent,
      totalDropped: this.totalDropped + this.options.queue.droppedCount(),
      totalFailed: this.totalFailed,
      totalRetries: this.totalRetries,
      totalRequests: this.totalRequests,
      avgBatchSize: this.totalRequests > 0 ? this.totalBatchEvents / this.totalRequests : 0,
      flushReasons: { ...this.flushReasons },
      queueHighWaterMark: this.options.queue.getHighWaterMark(),
      rateLimitDeferrals: this.rateLimitDeferrals,
    }
  }

  /** Snapshot all unsent work synchronously for the process `exit` hook. */
  drainForExit(preserveQueue = false): SDKEvent[] {
    const events = preserveQueue ? this.options.queue.snapshot() : this.options.queue.drain(this.options.queue.size())
    for (const batch of this.activeBatches) {
      for (const item of batch) events.push(item)
    }
    for (const retry of this.pendingRetryTimers.values()) {
      for (const item of retry.events) events.push(item)
    }
    const seen = new Set<string>()
    return events.filter(event => {
      restoreEvent(event)
      const key = event.eventId ?? ''
      if (!key) return true
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
  }

  /** Backward-compatible alias */
  stats(): BatchManagerStats {
    return this.getStats()
  }

  /** Trigger a non-forced pump for externally requeued items (e.g. during transport reconfiguration). */
  schedulePump(): void {
    this.pump()
  }

  private pump(force = false, deadline?: number, reason: FlushReason = 'other'): void {
    if (this.destroyed && !force) return
    if (!this.options.healthMonitor.canSend(this.options.route)) {
      this.ensureTimer(true)
      return
    }

    let batchesSent = 0
    try {
      const concurrency = this.getEffectiveConcurrency()
      const bypassRateLimit = force && (reason === 'shutdown' || reason === 'other')
      while (this.activeSends < concurrency && !this.options.queue.isEmpty()) {
        const triggerReason = this.resolveFlushReason(force, reason)
        if (!triggerReason) {
          this.ensureTimer()
          break
        }
        if (!bypassRateLimit) {
          const isFatalFlush = this.options.route === 'errors' && this.options.queue.hasCritical()
          const now = Date.now()
          if (isFatalFlush) {
            if (this.options.fatalRateLimiter && !this.options.fatalRateLimiter.tryAcquire(now)) {
              this.rateLimitDeferrals++
              this.deferredByRateLimit = true
              this.ensureRateLimitTimer(this.options.fatalRateLimiter.msUntilAvailable(now))
              break
            }
          } else {
            const estBytes = Math.min(this.options.queue.getBufferedWireBytes(), this.maxBatchBytes)
            const byteWait = this.options.byteRateLimiter ? this.options.byteRateLimiter.msUntilAvailable(estBytes, now) : 0
            const routeWait = this.options.postRateLimiter ? this.options.postRateLimiter.msUntilAvailable(now) : 0
            const globalWait = this.options.globalRateLimiter ? this.options.globalRateLimiter.msUntilAvailable(now) : 0
            const waitMs = Math.max(byteWait, routeWait, globalWait)
            if (waitMs > 0) {
              this.rateLimitDeferrals++
              this.deferredByRateLimit = true
              this.ensureRateLimitTimer(waitMs)
              break
            }
            const beforeWire = this.options.queue.getBufferedWireBytes()
            const batch = this.nextSerializableBatch()
            if (!batch) break
            const drainedWireBytes = Math.max(0, beforeWire - this.options.queue.getBufferedWireBytes())
            this.options.byteRateLimiter?.record(drainedWireBytes || estBytes, now)
            this.options.postRateLimiter?.tryAcquire(now)
            this.options.globalRateLimiter?.tryAcquire(now)
            if (this.options.queue.size() < this.getEffectiveMaxBatchSize()) {
              this.deferredByRateLimit = false
            }
            if (this.options.queue.isEmpty()) {
              this.firstQueuedAt = 0
              this.clearTimer()
            } else {
              this.firstQueuedAt = Date.now()
            }
            this.flushReasons[triggerReason]++
            batchesSent++
            this.activeSends++
            this.batched += batch.events.length
            this.activeBatches.add(batch.events)
            const sendPromise = this.sendBatch(batch, deadline)
            this.activeSendPromises.add(sendPromise)
            void sendPromise.then(
              () => this.activeSendPromises.delete(sendPromise),
              error => {
                this.activeSendPromises.delete(sendPromise)
                getLogger().warn('[TransportRouter] Unhandled batch send failure', { route: this.options.route, error })
              },
            )
            continue
          }
        }

        const beforeWire = this.options.queue.getBufferedWireBytes()
        const batch = this.nextSerializableBatch()
        if (!batch) break
        if (!bypassRateLimit && this.options.byteRateLimiter) {
          const drainedWireBytes = Math.max(0, beforeWire - this.options.queue.getBufferedWireBytes())
          this.options.byteRateLimiter.record(drainedWireBytes, Date.now())
        }
        if (this.options.queue.size() < this.getEffectiveMaxBatchSize()) {
          this.deferredByRateLimit = false
        }
        if (this.options.queue.isEmpty()) {
          this.firstQueuedAt = 0
          this.clearTimer()
        } else {
          this.firstQueuedAt = Date.now()
        }
        this.flushReasons[triggerReason]++
        batchesSent++
        this.activeSends++
        this.batched += batch.events.length
        this.activeBatches.add(batch.events)
        const sendPromise = this.sendBatch(batch, deadline)
        this.activeSendPromises.add(sendPromise)
        void sendPromise.then(
          () => this.activeSendPromises.delete(sendPromise),
          error => {
            this.activeSendPromises.delete(sendPromise)
            getLogger().warn('[TransportRouter] Unhandled batch send failure', { route: this.options.route, error })
          },
        )
      }

      // If a probe permit was granted by canSend() but no batch was sent (empty queue, below threshold, or rate-limited),
      // cancel the probe so the route is not permanently stuck in HALF_OPEN probe-in-flight deadlock.
    } finally {
      if (batchesSent === 0) {
        this.options.healthMonitor.cancelProbe(this.options.route)
      }
    }
  }

  private isImmediateDispatch(): boolean {
    return Boolean(this.options.immediate && (this.options.maxWaitTimeMs === 0 || this.getEffectiveMaxBatchSize() === 1))
  }

  private resolveFlushReason(force: boolean, reason: FlushReason): FlushReason | null {
    if (force) return reason
    if (this.isImmediateDispatch()) return 'immediate'
    if (this.options.route === 'errors' && this.options.queue.hasCritical()) return 'immediate'
    if (this.options.queue.size() >= this.getEffectiveMaxBatchSize()) return 'size'
    if (this.options.queue.getBufferedWireBytes() >= this.maxBatchBytes) return 'bytes'
    if (this.hasMaxWaitElapsed()) return 'timer'
    return null
  }

  private nextSerializableBatch(): { events: SDKEvent[] } | null {
    const targetSize = this.deferredByRateLimit
      ? this.getDeferredMaxBatchSize()
      : this.getEffectiveMaxBatchSize()
    const batch = this.options.queue.drainForSendByBytes(targetSize, this.maxBatchBytes)
    if (batch.length === 0) return null
    return { events: batch }
  }

  private getDeferredMaxBatchSize(): number {
    const scaled = Math.floor(this.maxDeferredBatchSize * this.options.healthMonitor.batchScale(this.options.route))
    return Math.max(this.getEffectiveMaxBatchSize(), Math.min(scaled, this.serializationBatchSizeLimit))
  }

  private async sendBatch(batch: { events: SDKEvent[] }, deadline?: number): Promise<void> {
    const startedAt = Date.now()
    const purgeGen = this.purgedGeneration
    const { events } = batch
    let lease: Awaited<ReturnType<ConnectionManager['acquire']>> = null
    try {
      lease = await this.options.connectionManager.acquire(this.options.route)
    } catch (error) {
      getLogger().warn('[TransportRouter] Connection acquisition failed', { route: this.options.route, error })
    }
    if (this.purgedGeneration !== purgeGen) {
      this.options.healthMonitor.cancelProbe(this.options.route)
      this.activeBatches.delete(events)
      lease?.release(true)
      this.activeSends--
      this.batched -= events.length
      return
    }
    if (!lease) {
      this.options.healthMonitor.cancelProbe(this.options.route)
      this.activeBatches.delete(events)
      this.activeSends--
      this.batched -= events.length
      this.totalFailed += events.length
      await this.persistOnFailure(events, 'connection_acquire_failed')
      if (this.purgedGeneration === purgeGen) this.retryOrRetain(events)
      return
    }

    try {
      const isGzip = (this.options.compression ?? (this.options.route === 'crons' ? 'none' : 'gzip')) === 'gzip'
      const compressionAlgo = isGzip ? 'gzip' : 'none'
      const scrubber = SecurityScrubber.getInstance()
      const pool = SerializationPool.getInstance()

      let wireBody: Buffer
      let originalPayloadBytes: number
      let effectiveCompression: 'gzip' | 'brotli' | 'none' = compressionAlgo

      try {
        const compressionStart = isGzip ? compressionStarted() : undefined
        let serializeResult: import('./serialization-pool.js').SerializeBatchResult
        let offloadThreshold = WORKER_SERIALIZATION_THRESHOLD_BYTES
        let explicitOffload = false
        try {
          const remoteThreshold = ConfigManager.getCurrent()?.getConfigOrNull()?.transport?.workerOffloadThresholdBytes
          if (typeof remoteThreshold === 'number') {
            offloadThreshold = remoteThreshold
            explicitOffload = true
          }
        } catch {}
        // Attach detected resource attributes to batch envelope, omitting undefined values
        const resource = getCachedResourceAttributes(scrubber)

        const prepared = scrubber && prepareScrubbedBatch(events, scrubber, this.options.route, resource)
        if (!prepared) for (const event of events) restoreEvent(event)
        const processed = prepared && pool && prepared.chars >= offloadThreshold
          ? await pool.tryPrepared(prepared, compressionAlgo, this.options.maxPayloadBytes, explicitOffload) : undefined
        if (processed) {
          serializeResult = processed
        } else if (prepared) {
          const encoded = encodeWire(prepared)
          const tooLarge = encoded.byteLength > this.options.maxPayloadBytes
          const shouldCompress = isGzip && !tooLarge && encoded.byteLength >= MIN_COMPRESSION_BYTES
          const compressed = shouldCompress ? await compressGzip(encoded) : encoded
          const useCompressed = shouldCompress && compressed.byteLength < encoded.byteLength
          serializeResult = {
            buffer: useCompressed ? compressed : encoded,
            algorithm: useCompressed ? 'gzip' : 'none',
            originalSize: encoded.byteLength,
            compressedSize: useCompressed ? compressed.byteLength : encoded.byteLength,
            tooLarge,
          }
        } else if (pool && (events.length > 5 ||
          events.reduce((bytes, event) => bytes + ('message' in event && typeof event.message === 'string' ? event.message.length : 256), 0) >= offloadThreshold)) {
          serializeResult = await pool.serializeBatch({
            events,
            route: this.options.route,
            timestamp: Date.now(),
            privacyConfig: scrubber?.getPrivacyConfig(),
            compression: compressionAlgo,
            maxPayloadBytes: this.options.maxPayloadBytes,
            resource,
            canonicalMetadata: client.metadata,
          })
        } else {
          const scrubbedBatch = scrubber ? scrubber.scrubBatch(events) : events.map(e => sanitizeEvent(e))
          const safeBatch = scrubbedBatch.map(e => compactEventForWire(e, resource, client.metadata))
          const payload = { events: safeBatch, route: this.options.route, timestamp: Date.now(), resource }
          const jsonStr = safeJsonStringify(payload)
          const rawBuf = Buffer.from(jsonStr, 'utf8')
          const tooLarge = rawBuf.byteLength > this.options.maxPayloadBytes
          const shouldCompress = isGzip && !tooLarge && rawBuf.byteLength >= MIN_COMPRESSION_BYTES
          const compressed = shouldCompress ? await compressGzip(rawBuf) : rawBuf
          const useCompressed = shouldCompress && compressed.byteLength < rawBuf.byteLength
          serializeResult = {
            buffer: useCompressed ? compressed : rawBuf,
            algorithm: useCompressed ? 'gzip' : 'none',
            originalSize: rawBuf.byteLength,
            compressedSize: useCompressed ? compressed.byteLength : rawBuf.byteLength,
            tooLarge,
          }
        }

        effectiveCompression = serializeResult.algorithm
        if (effectiveCompression === 'gzip' && !serializeResult.tooLarge) compressionCompleted(compressionStart)
        if (serializeResult.tooLarge) {
          if (events.length === 1) {
            this.totalDropped++
            this.options.onDrop?.({
              route: this.options.route,
              reason: 'event_too_large',
              count: 1,
              eventType: events[0]?.type,
            })
            return
          }

          const half = Math.max(1, Math.floor(events.length / 2))
          // Requeueing two halves into the same queue is not sufficient: the
          // next drain would immediately combine them into the original large
          // batch. Bound subsequent drains until a smaller batch succeeds.
          this.serializationBatchSizeLimit = Math.min(this.serializationBatchSizeLimit, half)
          const firstHalf = events.slice(0, half)
          const secondHalf = events.slice(half)
          // Requeue in order so finally -> this.pump() processes them with proper lease & concurrency tracking
          this.options.queue.requeueFront(secondHalf)
          this.options.queue.requeueFront(firstHalf)
          return
        }

        wireBody = serializeResult.buffer
        originalPayloadBytes = serializeResult.originalSize
      } catch (serializeErr) {
        for (const event of events) restoreEvent(event)

        if (events.length > 1) {
          getLogger().warn('[TransportRouter] Batch serialization failed, isolating problematic events', {
            route: this.options.route,
            error: serializeErr,
            eventCount: events.length,
          })
          const validEvents: SDKEvent[] = []
          for (const ev of events) {
            try {
              const testSafe = scrubber ? scrubber.scrubBatch([ev]) : [sanitizeEvent(ev)]
              safeJsonStringify(testSafe[0])
              validEvents.push(ev)
            } catch {
              this.totalDropped++
              this.options.onDrop?.({
                route: this.options.route,
                reason: 'serialization_failed',
                count: 1,
                eventType: ev?.type,
              })
            }
          }
          if (validEvents.length > 0 && validEvents.length < events.length) {
            this.options.queue.requeueFront(validEvents)
            return
          }
          // Every individual event is JSON-serializable, so failure came from batch
          // compression or worker/payload constraints; drop rather than spinning in a zero-delay loop.
          this.totalDropped += events.length
          this.options.onDrop?.({
            route: this.options.route,
            reason: 'serialization_failed',
            count: events.length,
          })
          return
        }

        this.totalDropped += events.length
        this.options.onDrop?.({
          route: this.options.route,
          reason: 'serialization_failed',
          count: events.length,
          eventType: events[0]?.type,
        })
        return
      }

      const eventTypes = [...new Set(events.map(event => event.type))]
      getLogger().debug('[TransportRouter] Batch captured', {
        route: this.options.route,
        eventCount: events.length,
        eventTypes,
        queueSize: this.options.queue.size(),
        payloadBytes: originalPayloadBytes,
      })
      sdkConsoleDebug('batch captured', {
        route: this.options.route,
        eventCount: events.length,
        eventTypes,
        payloadBytes: originalPayloadBytes,
      })
      sdkConsoleDebug('batch built', {
        route: this.options.route,
        eventCount: events.length,
        eventTypes,
        payloadBytes: originalPayloadBytes,
      })

      const configMgr = ConfigManager.getCurrent()
      const activeRev = configMgr?.getConfigRevision()
      const activeHash = configMgr?.getConfigHash()

      const headers: Record<string, string> = {
        'Content-Type': this.options.definition.contentType,
        Authorization: `Bearer ${this.options.apiKey}`,
        'X-Route': this.options.route,
        'x-lynktrace-internal': '1',
        'x-pulse-internal': '1',
        Connection: this.options.keepAlive ? 'keep-alive' : 'close',
        ...(effectiveCompression === 'gzip' ? { 'Content-Encoding': 'gzip' } : effectiveCompression === 'brotli' ? { 'Content-Encoding': 'br' } : {}),
        ...(typeof activeRev === 'number' ? { 'X-Config-Revision': String(activeRev) } : {}),
        ...(activeHash ? { 'X-Config-Hash': activeHash } : {}),
      }

      const controller = new AbortController()
      this.activeAbortControllers.add(controller)
      if (this.destroyed) {
        controller.abort()
      }
      const timeout = setTimeout(() => {
        controller.abort()
      }, this.options.socketTimeoutMs)
      if (typeof timeout?.unref === 'function') timeout.unref()
      // This timer bounds an active request whose promise may be awaited by
      // flush()/shutdown(). Keep it referenced so Node cannot exit while the
      // lifecycle is waiting for the request to settle.

      try {
        // Zero-copy Uint8Array view over existing wireBody buffer for fetch BodyInit compatibility
        const requestBody = new Uint8Array(wireBody.buffer, wireBody.byteOffset, wireBody.byteLength)

        getLogger().debug('[TransportRouter] Sending batch', {
          route: this.options.route,
          method: this.options.definition.method,
          eventCount: events.length,
          eventTypes,
          compression: effectiveCompression,
          configuredCompression: this.options.compression,
        })
      sdkConsoleDebug('batch sending', {
          route: this.options.route,
          method: this.options.definition.method,
          eventCount: events.length,
          eventTypes,
          compression: effectiveCompression,
        })
        logTransportConsole('request', {
          route: this.options.route,
          method: this.options.definition.method,
          eventCount: events.length,
          eventTypes,
          compression: effectiveCompression,
        })
        sdkConsoleDebug('batch send request', {
          route: this.options.route,
          method: this.options.definition.method,
          eventCount: events.length,
          eventTypes,
          compression: effectiveCompression,
        })

        const { url, fallbackUrl } = this.options.definition
        const useNodeHttp = !this.hasCustomFetch
        const sendImpl: typeof fetch = useNodeHttp
          ? (input, reqInit) => {
              const target = String(input)
              if (hasProxyForTarget(target)) {
                const dispatcher = getProxyDispatcher(target)
                return this.fetchImpl(input, { ...reqInit, ...(dispatcher ? { dispatcher } : {}) } as RequestInit)
              }
              return sendNodeHttpRequest(
                target,
                {
                  method: reqInit?.method ?? this.options.definition.method,
                  headers,
                  body: requestBody,
                  signal: reqInit?.signal ?? controller.signal,
                  keepAlive: this.options.keepAlive,
                },
                this.options.connectionManager.getNodeAgents?.(),
                this.options.socketTimeoutMs,
              )
            }
          : this.fetchImpl

        const dispatcher = !useNodeHttp
          ? (getProxyDispatcher(url) ?? this.options.connectionManager.getDispatcher?.(this.options.route))
          : undefined
        const request = {
          method: this.options.definition.method,
          headers,
          body: requestBody as unknown as BodyInit,
          signal: controller.signal,
          redirect: 'manual',
          ...(dispatcher ? { dispatcher } : {}),
        } as RequestInit
        const response = await withTracingSuppressed(() =>
          fallbackUrl
            ? sendWithFallback(sendImpl, url, fallbackUrl, request, controller.signal,
              Math.min(this.options.socketTimeoutMs, deadline === undefined ? Infinity : Math.max(1, deadline - Date.now())), events.length)
            : sendImpl(url, request)
        )

        const latency = Date.now() - startedAt

        // Inspect response status and headers for Quota Controller signals & Retry-After
        quotaController.inspectResponse(response.status, response.headers, this.options.route)

        logTransportConsole('response', {
          route: this.options.route,
          statusCode: response.status,
          ok: response.ok,
          latencyMs: latency,
          eventCount: events.length,
          contentType: response.headers.get('content-type') ?? undefined,
        })
        sdkConsoleDebug('batch send response', {
          route: this.options.route,
          statusCode: response.status,
          ok: response.ok,
          latencyMs: latency,
          eventCount: events.length,
        })

        if (response.ok) {
          this.options.healthMonitor.recordSuccess(this.options.route, latency)
          // Recover throughput when later events are much smaller; growth stays
          // conservative so every emitted batch still passes the byte ceiling.
          if (this.serializationBatchSizeLimit < this.options.maxBatchSize
            && originalPayloadBytes < this.options.maxPayloadBytes / 2) {
            this.serializationBatchSizeLimit = Math.min(this.options.maxBatchSize,
              Math.max(this.serializationBatchSizeLimit + 1, Math.floor(this.serializationBatchSizeLimit * 1.25)))
          }
          this.totalSent += events.length
          this.totalRequests++
          this.totalBatchEvents += events.length
          for (const event of events) {
            const key = event.eventId ?? ''
            this.retryAttempts.delete(key)
            this.firstAttemptTimestamps.delete(key)
          }
          costGovernor.recordBytesSent(originalPayloadBytes)
          await this.discardOnSuccess(events)

          getLogger().debug('[TransportRouter] Batch send successful', {
            route: this.options.route,
            statusCode: response.status,
            latencyMs: latency,
            eventCount: events.length,
            payloadBytes: originalPayloadBytes,
            wireBytes: wireBody.byteLength,
          })
          sdkConsoleDebug('batch send successful', {
            route: this.options.route,
            statusCode: response.status,
            latencyMs: latency,
            eventCount: events.length,
            payloadBytes: originalPayloadBytes,
            wireBytes: wireBody.byteLength,
          })

          inspectTelemetryResponse(response)
          for (const plugin of client.plugins) {
            if (typeof plugin.afterSend === 'function') {
              for (const event of events) restoreEvent(event)
              try {
                const hookId = `plugin:${plugin.meta.name}:afterSend`
                invokeAsyncHook(hookId, () => plugin.afterSend!(events), 'Plugin afterSend', {
                  pluginName: plugin.meta.name,
                })
              } catch (pluginErr) {
                getLogger().error('Plugin afterSend failed', { plugin: plugin.meta.name, error: pluginErr })
              }
            }
          }
          try {
            await response.text().catch(() => undefined)
          } catch {}
        } else if (response.status >= 500 || response.status === 429 || response.status === 408) {
          const retryAfterHeader = response.headers.get('retry-after')
          await response.body?.cancel().catch(() => undefined)
          getLogger().warn('[TransportRouter] Retryable batch response', {
            route: this.options.route,
            statusCode: response.status,
            eventCount: events.length,
          })
          sdkConsoleDebug('batch send failed', {
            route: this.options.route,
            statusCode: response.status,
            retryable: true,
            failureKind: 'http_response',
            eventCount: events.length,
          })
          if (this.purgedGeneration !== purgeGen) return
          this.options.healthMonitor.recordFailure(this.options.route)
          this.totalFailed += events.length

          await this.persistOnFailure(events, `http_${response.status}`)

          if (this.purgedGeneration === purgeGen) {
            const retryAfterMs = retryAfterHeader ? parseRetryAfterHeader(retryAfterHeader) : null
            this.retryOrRetain(events, retryAfterMs)
          }
        } else {
          await response.body?.cancel().catch(() => undefined)
          getLogger().warn('[TransportRouter] Non-retryable batch response', {
            route: this.options.route,
            statusCode: response.status,
            eventCount: events.length,
          })
          sdkConsoleDebug('batch send failed', {
            route: this.options.route,
            statusCode: response.status,
            retryable: false,
            failureKind: 'http_response',
            eventCount: events.length,
          })
          this.options.healthMonitor.recordFailure(this.options.route)
          this.totalDropped += events.length
          for (const event of events) {
            const key = event.eventId ?? ''
            this.retryAttempts.delete(key)
            this.firstAttemptTimestamps.delete(key)
          }

          const nonRetryErr = new Error(`Transport non-retryable response (status ${response.status})`)
          for (const plugin of client.plugins) {
            if (typeof plugin.onTransportError === 'function') {
              try {
                const hookId = `plugin:${plugin.meta.name}:onTransportError`
                for (const event of events) restoreEvent(event)
                invokeAsyncHook(hookId, () => plugin.onTransportError!(nonRetryErr, events), 'Plugin onTransportError', {
                  pluginName: plugin.meta.name,
                })
              } catch (pluginErr) {
                getLogger().error('Plugin onTransportError failed', { plugin: plugin.meta.name, error: pluginErr })
              }
            }
          }

          this.options.onDrop?.({
            route: this.options.route,
            reason: 'route_unavailable',
            count: events.length,
            eventType: events[0]?.type,
          })
        }
      } finally {
        clearTimeout(timeout)
        this.activeAbortControllers.delete(controller)
      }
    } catch (error) {
      const normalizedError = toError(error)
      const aborted = normalizedError.name === 'AbortError'
        || normalizedError.message.toLowerCase().includes('aborted')
      const abortReason = aborted ? (this.destroyed ? 'shutdown' : 'timeout') : undefined
      if (this.purgedGeneration !== purgeGen) {
        this.totalDropped += events.length
        return
      }
      this.options.healthMonitor.recordFailure(this.options.route)
      this.totalFailed += events.length

      await this.persistOnFailure(events, 'network_error')
      if (this.purgedGeneration === purgeGen) this.retryOrRetain(events)
      getLogger().warn('[TransportRouter] Batch send failed', {
        route: this.options.route,
        error: normalizedError,
        errorName: normalizedError.name,
        errorMessage: normalizedError.message,
        errorCode: getErrorCode(normalizedError),
        errorCause: summarizeErrorCause(normalizedError.cause),
        abortReason,
        aborted,
        eventCount: events.length,
      })
    } finally {
      // Serialization/drop paths can finish before recording a network result.
      // They must release a HALF_OPEN permit just like a completed request.
      this.options.healthMonitor.cancelProbe(this.options.route)
      this.activeBatches.delete(events)
      lease.release(true)
      this.activeSends--
      this.batched -= events.length
      if (this.options.queue.isEmpty()) {
        this.firstQueuedAt = 0
      } else if (this.firstQueuedAt === 0) {
        this.firstQueuedAt = Date.now()
      }
      if (this.purgedGeneration === purgeGen) this.pump()
    }
  }

  private retryOrRetain(events: readonly SDKEvent[], retryAfterMs?: number | null): void {
    if (this.destroyed) {
      const retained = events.filter(event => !this.handedOffEvents.has(event))
      this.options.queue.requeueFront(retained)
      for (const event of events) {
        const key = event.eventId ?? ''
        if (key) {
          this.retryAttempts.delete(key)
          this.firstAttemptTimestamps.delete(key)
        }
      }
      return
    }
    if (!this.options.retry.enabled || this.options.retry.maxRetries <= 0) return

    const now = Date.now()
    if (this.firstAttemptTimestamps.size > 1000) {
      for (const [k, timestamp] of this.firstAttemptTimestamps.entries()) {
        if (now - timestamp > MAX_BATCH_RETENTION_AGE_MS) {
          this.firstAttemptTimestamps.delete(k)
          this.retryAttempts.delete(k)
        }
      }
    }
    const MAX_TRACKED_RETRIES = 5000
    if (this.firstAttemptTimestamps.size > MAX_TRACKED_RETRIES) {
      const excess = this.firstAttemptTimestamps.size - MAX_TRACKED_RETRIES
      let evicted = 0
      for (const k of this.firstAttemptTimestamps.keys()) {
        this.firstAttemptTimestamps.delete(k)
        this.retryAttempts.delete(k)
        evicted++
        if (evicted >= excess) break
      }
    }
    const retryable: SDKEvent[] = []
    let retryBytes = 0
    let highestAttempt = 0

    for (const event of events) {
      const key = event.eventId || ((event as { eventId?: string }).eventId = generateId())
      const firstAttempt = this.firstAttemptTimestamps.get(key) ?? now
      this.firstAttemptTimestamps.delete(key)
      this.firstAttemptTimestamps.set(key, firstAttempt)

      // Delayed events live outside the ring; charge them to the shared byte budget when configured.
      const bytes = estimateEventBytes(event)
      const budget = this.options.budget
      const overByteBudget = budget
        ? !budget.ensureSpace(bytes, routeEvictionRank(this.options.route))
        : this.delayedBytes + retryBytes + bytes > MAX_BUFFERED_BYTES_PER_ROUTE
      if (now - firstAttempt > MAX_BATCH_RETENTION_AGE_MS ||
          overByteBudget ||
          this.delayedEventCount + retryable.length >= Math.min(MAX_TRACKED_RETRIES, this.options.queue.maxSize)) {
        this.retryAttempts.delete(key)
        this.firstAttemptTimestamps.delete(key)
        this.totalDropped++
        this.options.onDrop?.({
          route: this.options.route,
          reason: 'route_unavailable',
          count: 1,
          eventType: event.type,
          eventId: event.eventId,
        })
        continue
      }

      const attempt = (this.retryAttempts.get(key) ?? 0) + 1
      if (attempt > this.options.retry.maxRetries) {
        this.retryAttempts.delete(key)
        this.firstAttemptTimestamps.delete(key)
        this.totalDropped++
        const exhaustedErr = new Error(`Transport retry limit (${this.options.retry.maxRetries}) exceeded`)
        for (const plugin of client.plugins) {
          if (typeof plugin.onTransportError === 'function') {
            try {
              const hookId = `plugin:${plugin.meta.name}:onTransportError`
              invokeAsyncHook(hookId, () => plugin.onTransportError!(exhaustedErr, [event]), 'Plugin onTransportError', {
                pluginName: plugin.meta.name,
              })
            } catch (pluginErr) {
              getLogger().error('Plugin onTransportError failed', { plugin: plugin.meta.name, error: pluginErr })
            }
          }
        }
        this.options.onDrop?.({
          route: this.options.route,
          reason: 'route_unavailable',
          count: 1,
          eventType: event.type,
          eventId: event.eventId,
        })
        continue
      }

      this.retryAttempts.set(key, attempt)
      highestAttempt = Math.max(highestAttempt, attempt)
      retryable.push(event)
      retryBytes += bytes
      this.options.budget?.charge(bytes)
    }

    if (retryable.length === 0) return

    this.delayedEventCount += retryable.length
    this.delayedBytes += retryBytes
    this.totalRetries += retryable.length
    const delayMs = retryDelay(this.options.retry, highestAttempt, retryAfterMs)
    let resolveRetry!: () => void
    const pending = new Promise<void>(resolve => { resolveRetry = resolve })
    this.pendingRetryPromises.add(pending)

    const timer = setTimeout(() => {
      this.delayedEventCount -= retryable.length
      this.delayedBytes -= retryBytes
      this.options.budget?.release(retryBytes)
      this.pendingRetryTimers.delete(timer)
      this.pendingRetryPromises.delete(pending)
      this.options.queue.requeueFront(retryable)
      if (!this.destroyed) this.ensureTimer(true)
      resolveRetry()
    }, delayMs)
    timer.unref?.()
    this.pendingRetryTimers.set(timer, { events: retryable, bytes: retryBytes, resolve: resolveRetry })
  }

  private cancelPendingRetries(): void {
    for (const [timer, pending] of this.pendingRetryTimers) {
      clearTimeout(timer)
      this.options.budget?.release(pending.bytes)
      this.options.queue.requeueFront(pending.events)
      pending.resolve()
    }
    this.delayedEventCount = 0
    this.delayedBytes = 0
    this.pendingRetryTimers.clear()
    this.pendingRetryPromises.clear()
  }

  private async persistOnFailure(batch: readonly SDKEvent[], reason: string): Promise<void> {
    try {
      for (const event of batch) restoreEvent(event)
      if (!persistentStorage.isInitialized) return
      const survivable = batch.filter(event => {
        if (this.persistedEvents.has(event)) return false
        if (!persistenceGovernor.shouldPersist(event as Event)) return false
        this.persistedEvents.add(event)
        return true
      })
      if (survivable.length > 0) {
        persistentStorage.persistBatch(survivable as readonly Event[])
        // Failed sends leave the hot path here, so persist asynchronously and
        // wait for the durable write before scheduling an in-memory retry.
        await persistentStorage.flush()
      }
    } catch (error) {
      getLogger().debug('[TransportRouter] Failed to persist failed batch', {
        route: this.options.route,
        reason,
        eventCount: batch.length,
        error,
      })
    }
  }

  private async discardOnSuccess(batch: readonly SDKEvent[]): Promise<void> {
    if (!persistentStorage.isInitialized) return
    await persistentStorage.discard(batch as readonly Event[]).catch(error => {
      getLogger().debug('[TransportRouter] Failed to discard delivered batch', {
        route: this.options.route,
        eventCount: batch.length,
        error,
      })
    })
  }

  private getEffectiveMaxBatchSize(): number {
    return this.effectiveMaxBatchSize()
  }

  private effectiveMaxBatchSize(): number {
    const scaled = Math.floor(this.options.maxBatchSize * this.options.healthMonitor.batchScale(this.options.route))
    return Math.max(1, Math.min(scaled, this.serializationBatchSizeLimit))
  }

  private getEffectiveConcurrency(): number {
    return this.effectiveConcurrency()
  }

  private effectiveConcurrency(): number {
    const limit = this.options.connectionManager.maxForRoute(this.options.route)
    const scaled = Math.floor(limit * this.options.healthMonitor.concurrencyScale(this.options.route))
    // A slow first ACK must not serialize a burst behind one cold socket.
    // Ramp up only for a backlog of complete batches and respect both the
    // health-scaled route limit and the global connection semaphore.
    const warmed = this.totalRequests >= WARMUP_SUCCESS_THRESHOLD
      ? scaled
      : Math.min(scaled, this.totalRequests + 1 +
          Math.min(3, Math.floor(this.options.queue.size() / this.getEffectiveMaxBatchSize())))
    return Math.max(1, warmed)
  }

  private hasMaxWaitElapsed(): boolean {
    return this.maxWaitElapsed()
  }

  private maxWaitElapsed(): boolean {
    if (!this.firstQueuedAt) return false
    return Date.now() - this.firstQueuedAt >= this.getEffectiveMaxWaitMs()
  }

  private getEffectiveMaxWaitMs(forceExtended = false): number {
    return this.effectiveMaxWaitMs(forceExtended)
  }

  private effectiveMaxWaitMs(forceExtended = false): number {
    const state = this.options.healthMonitor.snapshot(this.options.route).healthState
    return forceExtended || state !== 'HEALTHY'
      ? this.options.maxWaitTimeMs * 2
      : this.options.maxWaitTimeMs
  }

  private ensureTimer(extended = false): void {
    if (this.timer) return
    const waitMs = this.getEffectiveMaxWaitMs(extended)
    this.timer = setTimeout(() => {
      this.timer = null
      withTracingSuppressed(() => {
        this.pump(true, undefined, 'timer')
      })
    }, waitMs)
    this.timer.unref?.()
  }

  private ensureRateLimitTimer(waitMs: number): void {
    if (this.rateLimitTimer || this.destroyed) return
    this.rateLimitTimer = setTimeout(() => {
      this.rateLimitTimer = null
      withTracingSuppressed(() => {
        this.pump(false, undefined, 'other')
      })
    }, Math.max(5, waitMs))
    this.rateLimitTimer.unref?.()
  }

  private clearTimer(): void {
    if (!this.timer) return
    clearTimeout(this.timer)
    this.timer = null
  }

  private clearRateLimitTimer(): void {
    if (!this.rateLimitTimer) return
    clearTimeout(this.rateLimitTimer)
    this.rateLimitTimer = null
  }
}

function getErrorCode(error: Error): unknown {
  return (error as Error & { code?: unknown }).code
}

function summarizeErrorCause(cause: unknown): Record<string, unknown> | string | undefined {
  if (cause === undefined) return undefined
  if (cause instanceof Error) {
    return {
      name: cause.name,
      message: cause.message,
      code: getErrorCode(cause),
    }
  }
  if (typeof cause === 'string') return cause
  if (cause && typeof cause === 'object') {
    const code = (cause as { code?: unknown }).code
    const message = (cause as { message?: unknown }).message
    return {
      type: cause.constructor?.name,
      ...(code !== undefined ? { code } : {}),
      ...(message !== undefined ? { message } : {}),
    }
  }
  return String(cause)
}

async function settleWithin(promises: readonly Promise<void>[], timeoutMs: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      Promise.allSettled(promises).then(() => true),
      new Promise<boolean>(resolve => {
        timer = setTimeout(() => resolve(false), timeoutMs)
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

function logTransportConsole(direction: 'request' | 'response', details: Readonly<Record<string, unknown>>): void {
  if (process.env['LYNKTRACE_TRANSPORT_CONSOLE'] !== 'true' && process.env['PULSE_TRANSPORT_CONSOLE'] !== 'true') return
  const status = typeof details['statusCode'] === 'number' ? details['statusCode'] : undefined
  const count = typeof details['eventCount'] === 'number' ? details['eventCount'] : undefined
  console.log(`[Telemetry transport] ${direction}`, {
    ...(status !== undefined ? { statusCode: status } : {}),
    ...(count !== undefined ? { eventCount: count } : {}),
  })
}

function retryDelay(config: TransportRetryConfig, attempt: number, retryAfterMs?: number | null): number {
  if (typeof retryAfterMs === 'number' && retryAfterMs > 0) {
    return Math.min(60_000, retryAfterMs)
  }
  const base = Math.max(0, config.baseDelayMs)
  let delay = base
  if (config.backoff === 'fixed') {
    delay = base
  } else if (config.backoff === 'linear') {
    delay = Math.min(30_000, base * attempt)
  } else {
    delay = Math.min(30_000, base * 2 ** Math.max(0, attempt - 1))
  }
  const jitter = 0.8 + Math.random() * 0.4
  return Math.max(50, Math.floor(delay * jitter))
}

function parseRetryAfterHeader(headerValue: string): number | null {
  const trimmed = headerValue.trim()
  if (!trimmed) return null
  const seconds = Number(trimmed)
  if (!Number.isNaN(seconds) && seconds >= 0) {
    return Math.min(3_600_000, Math.floor(seconds * 1000))
  }
  const dateMs = Date.parse(trimmed)
  if (!Number.isNaN(dateMs)) {
    const diff = dateMs - Date.now()
    return Math.max(0, Math.min(3_600_000, diff))
  }
  return null
}
