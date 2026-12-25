/**
 * Unified TransportRouter.
 *
 * One singleton owns outbound telemetry delivery for the SDK lifecycle:
 * event classification, bounded queues, adaptive batchers, route health,
 * and one shared connection manager with global and per-route limits.
 */

import type { ConfigDiff, LimitsConfig, RemoteConfigResponse, TransportRemoteConfig } from '../types/config.js'
import type { SDKEvent } from '../types/event.js'
import type { MultiRouteTransportHealth, RouteTransportHealth } from '../types/transport.js'
import { getLogger } from '../utils/logger.js'
import { BatchManager, ByteRateLimiter, PostRateLimiter, type BatchManagerStats, type FlushReason, type FlushReasonCounts } from './batch-manager.js'
import { ConnectionManager } from './connection-manager.js'
import { HealthMonitor } from './health-monitor.js'
import { RouteRegistry, TransportConfigurationError, type EnterpriseRoute } from './route-registry.js'
import { TransportEventQueue, type QueueDropInfo, type QueuePriority } from './transport-event-queue.js'
import { validateApiKey } from '../core/api-key.js'
import { SerializationPool } from './serialization-pool.js'
import { SAFETY_CEILINGS } from '../constants/limits.js'
import { SharedBufferBudget, sdkBufferBudget } from '../utils/buffer-budget.js'
import { resolveMaxMemoryMb } from '../utils/memory-detector.js'

export interface ResolvedRouteTransportConfig {
  readonly route: EnterpriseRoute
  readonly batchSize: number
  readonly rawBatchSize: number
  readonly maxBatchBytes: number
  readonly maxPayloadBytes: number
  readonly flushIntervalMs: number
  readonly rawFlushIntervalMs: number
  readonly immediate: boolean
  readonly clamped: boolean
  readonly clampReasons: readonly string[]
}

export interface ClampedRouteDiagnostic {
  readonly requestedBatchSize: number
  readonly resolvedBatchSize: number
  readonly requestedFlushIntervalMs: number
  readonly resolvedFlushIntervalMs: number
  readonly reasons: readonly string[]
}

export interface TransportRouterOptions {
  readonly maxPostsPerSecond?: number
  readonly maxPostsPerRoutePerSecond?: number
  readonly maxGlobalPostsPerSecond?: number
  readonly maxBytesPerSecond?: number
  readonly budget?: SharedBufferBudget
}

interface TransportRuntime {
  readonly registry: RouteRegistry
  readonly connectionManager: ConnectionManager
  readonly healthMonitor: HealthMonitor
  readonly batchManagers: Map<EnterpriseRoute, BatchManager>
  readonly queues: Map<EnterpriseRoute, TransportEventQueue>
  readonly resolvedRoutes: Record<EnterpriseRoute, ResolvedRouteTransportConfig>
}

/** Map the wire priority onto the queue's three-tier priority. */
function toQueuePriority(priority: 'critical' | 'high' | 'normal' | 'low' | undefined): QueuePriority | undefined {
  if (priority === 'critical' || priority === 'high') return 'high'
  if (priority === 'normal') return 'normal'
  if (priority === 'low') return 'low'
  return undefined
}

export const IMMEDIATE_ROUTES: ReadonlySet<EnterpriseRoute> = new Set(['errors', 'crons'])
export const MIN_FLUSH_INTERVAL_MS = 1_000
export const DEFAULT_MAX_BYTES_PER_SECOND = 10 * 1024 * 1024 // 10 MiB/s uncompressed per transport
export const DEFAULT_MAX_POSTS_PER_ROUTE_PER_SECOND = 20 // safety ceiling
export const DEFAULT_MAX_GLOBAL_POSTS_PER_SECOND = 50 // safety ceiling
export const DEFAULT_MAX_POSTS_PER_SECOND = DEFAULT_MAX_POSTS_PER_ROUTE_PER_SECOND
export const FATAL_MAX_POSTS_PER_WINDOW = 5
export const FATAL_WINDOW_MS = 10_000
export const MIN_MAX_BATCH_BYTES = 1_048_576 // 1 MiB uncompressed floor

function emptyRouteCounts(): Record<EnterpriseRoute, number> {
  return { errors: 0, events: 0, traces: 0, spans: 0, metrics: 0, logs: 0, crons: 0, requests: 0 }
}

/** Minimum batchSize floor for non-immediate routes so remote config cannot force micro-batch storms. */
const MIN_BATCH_SIZE_FLOOR: Readonly<Record<EnterpriseRoute, number>> = Object.freeze({
  errors: 1,
  events: 10,
  traces: 100,
  spans: 100,
  metrics: 100,
  logs: 50,
  crons: 1,
  requests: 100,
})

function emptyFlushReasons(): FlushReasonCounts {
  return { size: 0, bytes: 0, timer: 0, shutdown: 0, immediate: 0, other: 0 }
}

/** @internal Exported for unit tests verifying plan-quota batch byte clamping. */
export function clampRouteConfig(
  route: EnterpriseRoute,
  batchSize: number,
  flushIntervalMs: number,
  maxPayloadBytes: number,
): ResolvedRouteTransportConfig {
  const immediate = IMMEDIATE_ROUTES.has(route)
  const clampReasons: string[] = []
  let resolvedBatchSize = Math.floor(batchSize)
  const minFloor = MIN_BATCH_SIZE_FLOOR[route]
  if (resolvedBatchSize < minFloor) {
    resolvedBatchSize = minFloor
    clampReasons.push('batchSize_below_floor')
  }
  if (resolvedBatchSize > SAFETY_CEILINGS.batchSize) {
    resolvedBatchSize = SAFETY_CEILINGS.batchSize
    clampReasons.push('batchSize_above_ceiling')
  }

  let resolvedFlushIntervalMs = Math.floor(flushIntervalMs)
  if (!immediate && resolvedFlushIntervalMs < MIN_FLUSH_INTERVAL_MS) {
    resolvedFlushIntervalMs = MIN_FLUSH_INTERVAL_MS
    clampReasons.push('flushIntervalMs_below_min')
  }
  if (resolvedFlushIntervalMs > SAFETY_CEILINGS.flushIntervalMs) {
    resolvedFlushIntervalMs = SAFETY_CEILINGS.flushIntervalMs
    clampReasons.push('flushIntervalMs_above_ceiling')
  }

  const floorBytes = Math.min(SAFETY_CEILINGS.maxPayloadSize - 1, MIN_MAX_BATCH_BYTES)
  const hasValidMaxPayload = Number.isFinite(maxPayloadBytes) && maxPayloadBytes > 0
  const scaledBytes = hasValidMaxPayload ? Math.floor(maxPayloadBytes * 0.9) : 0
  const cappedToPlan = hasValidMaxPayload && scaledBytes < floorBytes
  const maxBatchBytes = cappedToPlan
    ? Math.max(1, Math.min(floorBytes, scaledBytes))
    : Math.min(SAFETY_CEILINGS.maxPayloadSize - 1, Math.max(floorBytes, scaledBytes))
  if (!cappedToPlan && (!hasValidMaxPayload || maxPayloadBytes <= maxBatchBytes)) {
    clampReasons.push('maxBatchBytes_raised_to_floor')
  }
  const effectiveMaxPayloadBytes = cappedToPlan
    ? Math.min(SAFETY_CEILINGS.maxPayloadSize, Math.max(1, maxPayloadBytes))
    : Math.min(SAFETY_CEILINGS.maxPayloadSize, Math.max(maxPayloadBytes, maxBatchBytes + 1))
  return {
    route,
    batchSize: resolvedBatchSize,
    rawBatchSize: batchSize,
    maxBatchBytes,
    maxPayloadBytes: effectiveMaxPayloadBytes,
    flushIntervalMs: resolvedFlushIntervalMs,
    rawFlushIntervalMs: flushIntervalMs,
    immediate,
    clamped: clampReasons.length > 0,
    clampReasons,
  }
}

export class TransportRouter {
  private static instance: TransportRouter | null = null
  private static readonly clampWarnedKeys = new Set<string>()
  private static readonly clampDebugLoggedKeys = new Set<string>()
  private static lastResolvedConfigLogKey: string | null = null

  private registry: RouteRegistry
  private connectionManager: ConnectionManager
  private healthMonitor: HealthMonitor
  private batchManagers: Map<EnterpriseRoute, BatchManager>
  private queues: Map<EnterpriseRoute, TransportEventQueue>
  private resolvedRoutes: Record<EnterpriseRoute, ResolvedRouteTransportConfig>
  private readonly maxPostsPerRoutePerSecond: number
  private readonly budget: SharedBufferBudget
  private readonly routeRateLimiters = new Map<EnterpriseRoute, PostRateLimiter>()
  private readonly globalRateLimiter: PostRateLimiter
  private readonly byteRateLimiter: ByteRateLimiter
  private readonly fatalRateLimiter: PostRateLimiter
  private reconfiguration: Promise<void> = Promise.resolve()
  private disabled = false
  private destroyed = false
  private readonly dropped: QueueDropInfo[] = []
  private readonly droppedByRoute: Record<EnterpriseRoute, number> = emptyRouteCounts()
  private dropLogCount = 0

  private constructor(
    private transportConfig: TransportRemoteConfig,
    private readonly apiKey: string,
    private readonly fetchImpl: typeof fetch | undefined,
    limitsConfig: LimitsConfig,
    options?: TransportRouterOptions,
  ) {
    this.maxPostsPerRoutePerSecond = Math.max(1, Math.floor(options?.maxPostsPerRoutePerSecond ?? options?.maxPostsPerSecond ?? DEFAULT_MAX_POSTS_PER_ROUTE_PER_SECOND))
    this.budget = options?.budget ?? sdkBufferBudget
    if (!options?.budget) {
      this.budget.setLimitBytes(resolveMaxMemoryMb(limitsConfig.maxMemoryMb) * 1024 * 1024)
    }
    this.globalRateLimiter = new PostRateLimiter(options?.maxGlobalPostsPerSecond ?? DEFAULT_MAX_GLOBAL_POSTS_PER_SECOND, 1_000)
    this.byteRateLimiter = new ByteRateLimiter(options?.maxBytesPerSecond ?? DEFAULT_MAX_BYTES_PER_SECOND, 1_000)
    this.fatalRateLimiter = new PostRateLimiter(FATAL_MAX_POSTS_PER_WINDOW, FATAL_WINDOW_MS)
    const runtime = this.buildRuntime(transportConfig, limitsConfig)
    this.registry = runtime.registry
    this.healthMonitor = runtime.healthMonitor
    this.connectionManager = runtime.connectionManager
    this.queues = runtime.queues
    this.batchManagers = runtime.batchManagers
    this.resolvedRoutes = runtime.resolvedRoutes
    this.logResolvedConfigOnce()
  }

  /**
   * Initialize the singleton transport router.
   *
   * If a previous instance exists, this method awaits its shutdown before
   * installing the new instance. This prevents a stale BatchManager from
   * sending events through an out-of-date connection manager during a warm
   * reinit.
   *
   * NOTE: This method is async because shutdown drains in-flight batches.
   * Callers must await the returned promise before sending events.
   */
  static async initialize(
    config: TransportRemoteConfig,
    apiKey: string,
    fetchImpl?: typeof fetch,
    limitsConfig?: LimitsConfig,
    options?: TransportRouterOptions,
  ): Promise<TransportRouter> {
    validateApiKey(apiKey)
    if (!limitsConfig) {
      throw new TransportConfigurationError('Complete limits config is required')
    }

    let residual: SDKEvent[] = []
    if (TransportRouter.instance) {
      try {
        residual = await TransportRouter.instance.shutdown()
      } catch (err) {
        getLogger().warn('[TransportRouter] Previous instance shutdown failed during reinit', { error: err })
      }
      TransportRouter.instance = null
    }
    SerializationPool.initialize(1)
    const router = new TransportRouter(config, apiKey, fetchImpl, limitsConfig, options)
    router.sendBatch(residual)
    TransportRouter.instance = router
    return router
  }

  static getInstance(): TransportRouter | null {
    return TransportRouter.instance
  }

  send(event: SDKEvent): boolean {
    if (this.destroyed || this.disabled) {
      let route: EnterpriseRoute = 'events'
      try { route = this.registry.resolve(event).route } catch {}
      this.recordDrop({
        route,
        reason: 'transport_disabled',
        count: 1,
        eventType: event.type,
      })
      return false
    }

    try {
      const definition = this.registry.resolve(event)
      if (!this.registry.isCanonicalType(event.type) && (event as any).customType === undefined) {
        ;(event as any).customType = event.type
      }
      const manager = this.batchManagers.get(definition.route)
      if (!manager) {
        throw new TransportConfigurationError('Route has no batch manager', {
          route: definition.route,
          eventType: event.type,
        })
      }
      return manager.enqueue(event)
    } catch (error) {
      const logger = getLogger()
      logger.error('[TransportRouter] Event dropped due to route configuration error', {
        error,
        eventType: event.type,
      })
      return false
    }
  }

  sendBatch(events: readonly SDKEvent[]): void {
    for (const event of events) {
      this.send(event)
    }
  }

  disable(): void {
    this.disabled = true
    let purged = 0
    for (const manager of this.batchManagers.values()) {
      purged += manager.purge('transport_disabled')
    }
    getLogger().warn('[TransportRouter] Transport disabled', purged > 0 ? { purgedEvents: purged } : undefined)
  }

  enable(): void {
    this.disabled = false
    getLogger().debug('[TransportRouter] Transport enabled')
  }

  isDisabled(): boolean {
    return this.disabled
  }

  handleConfigChange(_diff: ConfigDiff, newConfig: Readonly<RemoteConfigResponse>): Promise<void> {
    return this.updateTransport(newConfig.transport, newConfig.limits)
  }

  /** Build-then-swap transport reconfiguration serialized across refreshes. */
  updateTransport(transport: TransportRemoteConfig, limits: LimitsConfig): Promise<void> {
    if (this.destroyed) return Promise.resolve()
    const operation = this.reconfiguration.then(async () => {
      if (this.destroyed) return

      // Candidate construction validates every route and allocates all queues
      // before any live reference changes. A failure leaves the old runtime intact.
      // Preserving this.healthMonitor prevents wiping OPEN circuit breakers during config refreshes.
      const candidate = this.buildRuntime(transport, limits, this.healthMonitor)
      const oldManagers = this.batchManagers
      const oldQueues = this.queues
      const oldConnections = this.connectionManager

      const queued: SDKEvent[] = []
      for (const queue of oldQueues.values()) {
        for (const item of queue.drain(queue.size())) queued.push(item)
      }

      // One synchronous commit point: send() observes the new runtime immediately,
      // ensuring any concurrent sends during the quiesce window are enqueued to the new managers.
      this.transportConfig = transport
      this.registry = candidate.registry
      this.connectionManager = candidate.connectionManager
      this.healthMonitor = candidate.healthMonitor
      this.batchManagers = candidate.batchManagers
      this.queues = candidate.queues
      this.resolvedRoutes = candidate.resolvedRoutes
      this.logResolvedConfigOnce()

      // Quiesce detached managers. Failed/in-flight batches are returned to
      // their old queues by BatchManager.shutdown(), then migrated exactly once.
      const shutdownResults = await Promise.allSettled(
        [...oldManagers.values()].map(manager => manager.shutdown()),
      )
      await oldConnections.shutdown()
      const residual: SDKEvent[] = []
      for (const result of shutdownResults) {
        if (result.status === 'fulfilled') {
          for (const item of result.value) residual.push(item)
        } else {
          getLogger().warn('[TransportRouter] Detached manager shutdown failed', { error: result.reason })
        }
      }
      for (const queue of oldQueues.values()) {
        for (const item of queue.drain(queue.size())) residual.push(item)
      }

      // Chronological order: older residual/in-flight events migrate first, followed by queued
      if (residual.length > 0) {
        const byRoute = new Map<EnterpriseRoute, SDKEvent[]>()
        for (const event of residual) {
          const def = this.registry.resolve(event)
          if (this.queues.has(def.route)) {
            const list = byRoute.get(def.route)
            if (list) list.push(event)
            else byRoute.set(def.route, [event])
          } else {
            this.send(event)
          }
        }
        for (const [route, routeEvents] of byRoute) {
          const q = this.queues.get(route)
          const manager = this.batchManagers.get(route)
          if (q) {
            q.requeueFront(routeEvents)
            manager?.schedulePump()
          }
        }
      }
      if (queued.length > 0) this.sendBatch(queued)
      for (const oldQueue of oldQueues.values()) oldQueue.detachBudget()
    })
    this.reconfiguration = operation.catch(error => {
      getLogger().error('[TransportRouter] Transport reconfiguration failed; previous runtime retained', { error })
    })
    return operation
  }

  getTotalBufferedBytes(): number {
    let total = 0
    for (const queue of this.queues.values()) {
      total += queue.getBufferedBytes()
    }
    return total
  }

  getHealth(): MultiRouteTransportHealth {
    const routes: Record<string, RouteTransportHealth> = {}
    for (const route of this.registry.routes()) {
      routes[route] = this.routeHealth(route)
    }

    const pool = this.connectionManager.stats()
    return {
      routes,
      globalConnectionCount: pool.totalInUse,
      maxGlobalConnections: pool.maxTotalConnections,
      transportDisabled: this.disabled,
    }
  }

  getDebugState(): {
    inFlightSends: Readonly<Record<EnterpriseRoute, number>>
    queuedEvents: Readonly<Record<EnterpriseRoute, number>>
    batchedEvents: Readonly<Record<EnterpriseRoute, number>>
    droppedEvents: readonly QueueDropInfo[]
    droppedByRoute: Readonly<Record<EnterpriseRoute, number>>
    queueHighWaterMark: Readonly<Record<EnterpriseRoute, number>>
    rateLimitDeferrals: Readonly<Record<EnterpriseRoute, number>>
    flushReasons: Readonly<Record<EnterpriseRoute, FlushReasonCounts>>
    resolvedRoutes: Readonly<Record<EnterpriseRoute, ResolvedRouteTransportConfig>>
    clampedRoutes: Readonly<Partial<Record<EnterpriseRoute, ClampedRouteDiagnostic>>>
    maxBytesPerSecond: number
    maxPostsPerSecond: number
    maxPostsPerRoutePerSecond: number
    maxGlobalPostsPerSecond: number
  } {
    const inFlightSends = emptyRouteCounts()
    const queuedEvents = emptyRouteCounts()
    const batchedEvents = emptyRouteCounts()
    const queueHighWaterMark = emptyRouteCounts()
    const rateLimitDeferrals = emptyRouteCounts()
    const flushReasons: Record<EnterpriseRoute, FlushReasonCounts> = {
      errors: emptyFlushReasons(),
      events: emptyFlushReasons(),
      traces: emptyFlushReasons(),
      spans: emptyFlushReasons(),
      metrics: emptyFlushReasons(),
      logs: emptyFlushReasons(),
      crons: emptyFlushReasons(),
      requests: emptyFlushReasons(),
    }

    for (const route of this.registry.routes()) {
      const stats = this.batchManagers.get(route)?.stats()
      inFlightSends[route] = stats?.inFlightSends ?? 0
      queuedEvents[route] = stats?.queuedEvents ?? 0
      batchedEvents[route] = stats?.batchedEvents ?? 0
      queueHighWaterMark[route] = stats?.queueHighWaterMark ?? 0
      rateLimitDeferrals[route] = stats?.rateLimitDeferrals ?? 0
      if (stats?.flushReasons) flushReasons[route] = { ...stats.flushReasons }
    }

    const clampedRoutes: Partial<Record<EnterpriseRoute, ClampedRouteDiagnostic>> = {}
    for (const [route, cfg] of Object.entries(this.resolvedRoutes) as Array<[EnterpriseRoute, ResolvedRouteTransportConfig]>) {
      if (cfg.rawBatchSize !== cfg.batchSize || cfg.rawFlushIntervalMs !== cfg.flushIntervalMs) {
        clampedRoutes[route] = {
          requestedBatchSize: cfg.rawBatchSize,
          resolvedBatchSize: cfg.batchSize,
          requestedFlushIntervalMs: cfg.rawFlushIntervalMs,
          resolvedFlushIntervalMs: cfg.flushIntervalMs,
          reasons: [...cfg.clampReasons],
        }
      }
    }

    return {
      inFlightSends,
      queuedEvents,
      batchedEvents,
      droppedEvents: [...this.dropped],
      droppedByRoute: { ...this.droppedByRoute },
      queueHighWaterMark,
      rateLimitDeferrals,
      flushReasons,
      resolvedRoutes: { ...this.resolvedRoutes },
      clampedRoutes,
      maxBytesPerSecond: this.byteRateLimiter.maxBytesPerWindow,
      maxPostsPerSecond: this.maxPostsPerRoutePerSecond,
      maxPostsPerRoutePerSecond: this.maxPostsPerRoutePerSecond,
      maxGlobalPostsPerSecond: this.globalRateLimiter.maxPostsPerWindow,
    }
  }

  async flushAll(timeoutMs = 4_000, reason: FlushReason = 'other'): Promise<void> {
    await this.reconfiguration
    if (this.disabled) return
    await Promise.allSettled([...this.batchManagers.values()].map(manager => manager.flush(timeoutMs, reason)))
  }

  /**
   * Drain every per-route queue and return the residual events.
   *
   * Called from the shutdown lifecycle AFTER `flushAll()` has done its best
   * to deliver everything via the network. Anything still in the queues at
   * this point is undelivered and would otherwise be lost when the process
   * exits — the lifecycle layer pipes these into `persistentStorage` so they
   * are replayed on the next start.
   *
   * Returns events in arbitrary route order. The caller is responsible for
   * persisting them; this method does not touch the filesystem itself so
   * tests can run without it.
   */
  drainAllQueues(): SDKEvent[] {
    const residual: SDKEvent[] = []
    for (const queue of this.queues.values()) {
      const size = queue.size()
      if (size === 0) continue
      for (const item of queue.drain(size)) residual.push(item)
    }
    return residual
  }

  /** Snapshot queued, retrying, and active batches for a synchronous exit hook. */
  drainAllForExit(preserveQueues = false): SDKEvent[] {
    const residual: SDKEvent[] = []
    const seen = new Set<string>()
    for (const manager of this.batchManagers.values()) {
      for (const event of manager.drainForExit(preserveQueues)) {
        const id = event.eventId ?? ''
        if (id && seen.has(id)) continue
        if (id) seen.add(id)
        residual.push(event)
      }
    }
    return residual
  }

  async shutdown(budgetMs = 4_000): Promise<SDKEvent[]> {
    const deadline = Date.now() + Math.max(0, budgetMs)
    if (this.destroyed) return this.drainAllQueues()
    this.destroyed = true
    const residual: SDKEvent[] = []
    await this.reconfiguration.catch(() => undefined)

    const wasDisabled = this.disabled
    if (wasDisabled) {
      for (const manager of this.batchManagers.values()) manager.purge('transport_disabled')
    }
    // Phase 1: shut down each batch manager so in-flight HTTP sends complete.
    // We use shutdown (not flush) so the manager rejects new enqueues during
    // its own drain, bounded by the allocated budget.
    const routeBudget = Math.max(0, deadline - Date.now())
    const shutdownResults = await Promise.allSettled(
      [...this.batchManagers.values()].map(manager => manager.shutdown(routeBudget))
    )
    for (const result of shutdownResults) {
      if (result.status === 'rejected') {
        getLogger().warn('[TransportRouter] BatchManager shutdown failed', { error: result.reason })
      } else if (!wasDisabled) {
        for (const item of result.value) residual.push(item)
      }
    }

    // Phase 2: collect every undelivered item after active sends/retries have
    // quiesced. Killed events are dropped instead of persisted for replay.
    const queued = this.drainAllQueues()
    if (!wasDisabled) {
      for (const item of queued) residual.push(item)
    }
    for (const queue of this.queues.values()) queue.detachBudget()
    await this.connectionManager.shutdown(Math.max(0, deadline - Date.now()))
    this.batchManagers.clear()
    this.queues.clear()
    this.dropped.length = 0
    this.dropLogCount = 0

    if (TransportRouter.instance === this) {
      TransportRouter.instance = null
    }
    await SerializationPool.reset()
    return residual
  }

  static async reset(): Promise<void> {
    const inst = TransportRouter.instance
    if (inst) {
      try {
        await inst.shutdown()
      } catch (err) {
        getLogger().warn('[TransportRouter] reset failed', { error: err })
      }
    }
    TransportRouter.instance = null
  }

  private buildRuntime(
    config: TransportRemoteConfig,
    limits: LimitsConfig,
    existingHealthMonitor?: HealthMonitor,
  ): TransportRuntime {
    const registry = new RouteRegistry(config)
    const healthMonitor = existingHealthMonitor ?? new HealthMonitor(registry.routes())
    const connectionManager = this.createConnectionManager(config)
    const queues = new Map<EnterpriseRoute, TransportEventQueue>()
    const batchManagers = new Map<EnterpriseRoute, BatchManager>()
    const resolvedRoutes = {} as Record<EnterpriseRoute, ResolvedRouteTransportConfig>
    const overflowStrategy = config.queue.overflowStrategy

    for (const route of registry.routes()) {
      const routeRemote = config.routes[route]
      const priority = toQueuePriority(routeRemote.priority)
      if (!priority) throw new TransportConfigurationError('Route priority is invalid', { route })
      const maxSize = config.queue.maxSize
      const resolved = clampRouteConfig(route, routeRemote.batchSize, routeRemote.flushIntervalMs, limits.maxPayloadSize)
      resolvedRoutes[route] = resolved
      if (resolved.clamped) {
        const warnKey = `${route}:${resolved.rawBatchSize}:${resolved.rawFlushIntervalMs}:${resolved.batchSize}:${resolved.flushIntervalMs}`
        if (!TransportRouter.clampWarnedKeys.has(warnKey)) {
          TransportRouter.clampWarnedKeys.add(warnKey)
          getLogger().warn('[TransportRouter] Clamped out-of-range transport config', {
            route,
            rawBatchSize: resolved.rawBatchSize,
            batchSize: resolved.batchSize,
            rawFlushIntervalMs: resolved.rawFlushIntervalMs,
            flushIntervalMs: resolved.flushIntervalMs,
            maxBatchBytes: resolved.maxBatchBytes,
            maxPayloadBytes: resolved.maxPayloadBytes,
            reasons: resolved.clampReasons,
          })
        }
      }
      if (resolved.rawBatchSize !== resolved.batchSize || resolved.rawFlushIntervalMs !== resolved.flushIntervalMs) {
        const debugKey = `${route}:${resolved.rawBatchSize}:${resolved.batchSize}:${resolved.rawFlushIntervalMs}:${resolved.flushIntervalMs}`
        if (!TransportRouter.clampDebugLoggedKeys.has(debugKey)) {
          TransportRouter.clampDebugLoggedKeys.add(debugKey)
          getLogger().debug('[TransportRouter] Requested vs resolved transport batch/flush settings differ', {
            route,
            requestedBatchSize: resolved.rawBatchSize,
            resolvedBatchSize: resolved.batchSize,
            requestedFlushIntervalMs: resolved.rawFlushIntervalMs,
            resolvedFlushIntervalMs: resolved.flushIntervalMs,
            reasons: resolved.clampReasons,
          })
        }
      }
      // Authoritative Enterprise Compression Policy:
      // - 'crons' is NEVER compressed ('none') — tiny single check-ins (~150B); avoids negative gzip expansion.
      // - All other telemetry routes ('traces', 'spans', 'requests', 'metrics', 'logs', 'errors', 'events')
      //   are ALWAYS gzip-compressed ('gzip') irrespective of remote config.
      const effectiveCompression: 'gzip' | 'none' = route === 'crons' ? 'none' : 'gzip'

      getLogger().debug('[TransportRouter] Configured route', {
        route,
        batchSize: resolved.batchSize,
        flushIntervalMs: resolved.flushIntervalMs,
        maxBatchBytes: resolved.maxBatchBytes,
        immediate: resolved.immediate,
        timeoutMs: routeRemote.timeoutMs,
        configuredCompression: routeRemote.compression,
        effectiveCompression,
        priority: routeRemote.priority,
      })

      const queue = new TransportEventQueue({
        route,
        maxSize,
        criticalReserve: config.queue.criticalReserve,
        priority,
        overflowStrategy,
        budget: this.budget,
        onDrop: info => this.recordDrop(info),
      })
      let routeLimiter = this.routeRateLimiters.get(route)
      if (!routeLimiter) {
        routeLimiter = new PostRateLimiter(this.maxPostsPerRoutePerSecond, 1_000)
        this.routeRateLimiters.set(route, routeLimiter)
      }
      const manager = new BatchManager({
        route,
        definition: registry.get(route),
        apiKey: this.apiKey,
        queue,
        connectionManager,
        healthMonitor,
        maxBatchSize: resolved.batchSize,
        maxBatchBytes: resolved.maxBatchBytes,
        maxWaitTimeMs: resolved.flushIntervalMs,
        maxPayloadBytes: resolved.maxPayloadBytes,
        immediate: resolved.immediate,
        postRateLimiter: routeLimiter,
        globalRateLimiter: this.globalRateLimiter,
        byteRateLimiter: this.byteRateLimiter,
        maxDeferredBatchSize: SAFETY_CEILINGS.batchSize,
        ...(route === 'errors' ? { fatalRateLimiter: this.fatalRateLimiter } : {}),
        socketTimeoutMs: routeRemote.timeoutMs,
        compression: effectiveCompression,
        keepAlive: config.keepAlive,
        retry: config.retry,
        budget: this.budget,
        onDrop: info => this.recordDrop(info),
        ...(this.fetchImpl !== undefined ? { fetchImpl: this.fetchImpl } : {}),
      })
      queues.set(route, queue)
      batchManagers.set(route, manager)
    }

    return { registry, healthMonitor, connectionManager, queues, batchManagers, resolvedRoutes }
  }

  private logResolvedConfigOnce(): void {
    const summary = Object.fromEntries(
      Object.entries(this.resolvedRoutes).map(([route, cfg]) => [
        route,
        {
          batchSize: cfg.batchSize,
          flushIntervalMs: cfg.flushIntervalMs,
          maxBatchBytes: cfg.maxBatchBytes,
          immediate: cfg.immediate,
          ...(cfg.clamped ? { clamped: true, rawBatchSize: cfg.rawBatchSize, rawFlushIntervalMs: cfg.rawFlushIntervalMs } : {}),
        },
      ]),
    )
    const key = JSON.stringify({
      maxBytesPerSecond: this.byteRateLimiter.maxBytesPerWindow,
      maxPostsPerRoutePerSecond: this.maxPostsPerRoutePerSecond,
      maxGlobalPostsPerSecond: this.globalRateLimiter.maxPostsPerWindow,
      summary,
    })
    if (TransportRouter.lastResolvedConfigLogKey === key) return
    TransportRouter.lastResolvedConfigLogKey = key
    getLogger().debug('[TransportRouter] Resolved transport config', {
      maxBytesPerSecond: this.byteRateLimiter.maxBytesPerWindow,
      maxPostsPerSecond: this.maxPostsPerRoutePerSecond,
      maxPostsPerRoutePerSecond: this.maxPostsPerRoutePerSecond,
      maxGlobalPostsPerSecond: this.globalRateLimiter.maxPostsPerWindow,
      fatalCap: { maxPosts: FATAL_MAX_POSTS_PER_WINDOW, windowMs: FATAL_WINDOW_MS },
      routes: summary,
    })
  }

  private createConnectionManager(config: TransportRemoteConfig): ConnectionManager {
    const requested = config.connections.maxConnectionsPerRoute
    const activeRoutes: readonly EnterpriseRoute[] = ['errors', 'events', 'traces', 'spans', 'metrics', 'logs', 'crons', 'requests']
    const perRoute = Object.fromEntries(
      activeRoutes.map(route => [route, requested?.[route] ?? config.connections.maxTotalConnections]),
    ) as Record<EnterpriseRoute, number>
    return new ConnectionManager({
      maxTotalConnections: config.connections.maxTotalConnections,
      maxConnectionsPerRoute: perRoute,
      connectionTimeoutMs: config.connections.acquireTimeoutMs,
      socketTimeoutMs: 30_000,
      connectionTTLMs: 60_000,
      idleConnectionTimeoutMs: 30_000,
    })
  }

  private routeHealth(route: EnterpriseRoute): RouteTransportHealth {
    const definition = this.registry.get(route)
    const stats = this.batchManagers.get(route)?.stats() ?? createEmptyStats(route)
    const health = this.healthMonitor.snapshot(route)
    const priority = toQueuePriority(this.transportConfig.routes[route].priority)
    if (!priority) throw new TransportConfigurationError('Route priority is invalid', { route })
    return {
      route,
      url: definition.url,
      priority,
      queueSize: stats.queuedEvents,
      queueCapacity: this.queues.get(route)?.maxSize ?? 0,
      inFlightCount: stats.inFlightSends,
      totalSent: stats.totalSent,
      totalFailed: stats.totalFailed,
      totalDropped: stats.totalDropped,
      totalRetries: stats.totalRetries,
      circuitState: health.circuitState === 'OPEN'
        ? 'OPEN'
        : health.circuitState === 'HALF_OPEN'
          ? 'HALF_OPEN'
          : 'CLOSED',
      lastSendAt: health.lastSuccessAt,
      lastErrorAt: health.lastErrorAt,
      avgLatencyMs: health.avgLatencyMs,
    }
  }

  private recordDrop(info: QueueDropInfo): void {
    this.droppedByRoute[info.route] = (this.droppedByRoute[info.route] ?? 0) + info.count
    this.dropped.push(info)
    if (this.dropped.length > 500) this.dropped.shift()
    this.dropLogCount++
    if (this.dropLogCount <= 10 || this.dropLogCount % 1000 === 0) {
      getLogger().warn('[TransportRouter] Event dropped', { ...info, totalDropNotifications: this.dropLogCount })
    }
  }
}

function createEmptyStats(route: EnterpriseRoute): BatchManagerStats {
  return {
    route,
    queuedEvents: 0,
    batchedEvents: 0,
    inFlightSends: 0,
    totalSent: 0,
    totalDropped: 0,
    totalFailed: 0,
    totalRetries: 0,
    totalRequests: 0,
    avgBatchSize: 0,
    flushReasons: emptyFlushReasons(),
    queueHighWaterMark: 0,
    rateLimitDeferrals: 0,
  }
}
