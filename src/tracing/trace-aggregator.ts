/**
 * TraceAggregator — collects individual span events and reconstructs
 * complete trace trees with embedded `children` arrays.
 *
 * ## Problem
 *
 * OTel's BatchSpanProcessor exports spans individually in batches. A single trace
 * (e.g. GET /api/users that calls MongoDB, Redis, and an external API)
 * produces multiple separate span events.
 *
 * Previously, the aggregator assumed:
 *   root span arrives = trace is immediately complete
 *
 * In asynchronous Node.js execution, child spans often arrive in later batches or
 * after the root span arrives. Flushing immediately caused late child spans to
 * form orphaned partial traces. Furthermore, if a trace was not head-sampled,
 * discarding child spans individually destroyed tail-sampling (error and slow-trace capture).
 *
 * ## Solution: Bounded Finalization Coordinator
 *
 * 1. This aggregator buffers spans by traceId.
 * 2. When the root span arrives, we start a bounded grace debounce timer
 *    (default: 100ms debounce, capped at 250ms hard deadline from root arrival).
 * 3. Any in-flight or next-batch child spans joining within this window are merged
 *    into the trace tree.
 * 4. At finalization, the SDK makes the authoritative trace-level sampling decision:
 *    - KEEP if: root was head-sampled OR any span has an error/exception OR total duration >= threshold
 *    - DISCARD if: unsampled normal trace
 * 5. `spanDurationTracker.cleanupTrace(traceId)` is invoked only after the trace is finalized.
 *
 * ## Safety & Bounded Resource Controls
 *
 * - **Memory bounded**: Maximum pending traces (default: 2000), LRU eviction
 * - **Timeout safety**: Orphaned traces (no root arrives) are flushed after
 *   a configurable timeout (default: 30s) as partial traces
 * - **Deterministic timers**: Debounce timers are unref'd so they do not block process exit
 * - **Graceful shutdown**: `flushAll()` immediately cancels pending timers and flushes all traces
 */

import { getLogger } from '../utils/logger.js'
import { getPipelineHeadroom, processEvent, processTraceDocument } from '../core/event-pipeline.js'
import { SamplingEngine } from '../core/sampling-engine.js'
import type { EventMetadata } from '../types/event.js'
import { spanDurationTracker } from './span-duration.js'
import { generateId } from '../utils/uuid.js'
import { loadShedder } from '../transport/load-shedder.js'
import { SharedBufferBudget, sdkBufferBudget } from '../utils/buffer-budget.js'

const MAX_TOTAL_BUFFERED_SPANS = 10_000
const DEFAULT_MAX_BUFFERED_SPAN_BYTES = 16 * 1024 * 1024
export const SPAN_RETAINED_BYTES = Symbol('lynktrace.spanRetainedBytes')
const WHEEL_TICK_MS = 10
const DEFAULT_MAX_FINALIZATIONS_PER_TICK = 32

// ─── Types ──────────────────────────────────────────────────────────────────

/** A span with its reconstructed children hierarchy. */
export interface AggregatedSpan {
  readonly spanId: string
  readonly traceId?: string | undefined
  readonly parentSpanId?: string | undefined
  readonly name: string
  readonly kind?: string | undefined
  readonly startTime: number
  readonly endTime: number
  readonly duration: number
  readonly exclusiveDuration?: number | undefined
  readonly status: string
  readonly statusMessage?: string | undefined
  readonly attributes?: Readonly<Record<string, unknown>> | undefined
  readonly events?: readonly { name: string; timestamp: number; attributes?: Readonly<Record<string, unknown>> }[] | undefined
  readonly links?: readonly { traceId: string; spanId: string; attributes?: Readonly<Record<string, unknown>> }[] | undefined
  readonly children: AggregatedSpan[]
}

/** Complete trace document with embedded span tree. */
export interface TraceDocument {
  readonly type: 'trace'
  readonly eventId: string
  readonly traceId: string
  readonly rootSpan: AggregatedSpan
  readonly spanCount: number
  readonly totalDuration: number
  readonly isPartial: boolean
  readonly metadata?: EventMetadata | undefined
  readonly requestId?: string | undefined
  readonly sessionId?: string | undefined
  readonly userId?: string | undefined
  readonly tenantId?: string | undefined
  readonly tailSampled?: boolean | undefined
  readonly hasError?: boolean | undefined
  readonly isSlow?: boolean | undefined
  /** Internal marker for event pipeline routing during shutdown flush. */
  readonly __lynktraceInternal?: true | undefined
  readonly __pulseInternal: true
}

export type TraceState = 'OPEN' | 'ROOT_ENDED' | 'QUIESCING' | 'FINALIZED'

// ─── Internal State ─────────────────────────────────────────────────────────

interface PendingTrace {
  readonly traceId: string
  state: TraceState
  /** Count of currently in-flight child spans. */
  activeSpanCount: number
  /** Whether the root server/HTTP span has completed. */
  rootEnded: boolean
  /** Timestamp of the most recent span start/end activity. */
  lastActivityAt: number
  /** Hard safety deadline beyond which the trace must be forcibly finalized. */
  finalizationDeadline: number | null
  /** All buffered span events for this trace, keyed by spanId. */
  spans: Map<string, Record<string, unknown>>
  retainedBytes: number
  /** The root span event, if it has arrived. */
  rootSpan: Record<string, unknown> | null
  /** When this trace entry was first created (for timeout eviction). */
  createdAt: number
  /** Scheduled finalization timestamp (performance.now ms) in the shared timer wheel. */
  finalizationDueAt: number | null
  /** Callbacks waiting for in-flight child spans to complete before ending root span. */
  childCompletionListeners?: Array<() => void>
}

// ─── Configuration ──────────────────────────────────────────────────────────

export interface TraceAggregatorConfig {
  /** Global estimated memory ceiling for finished spans held by the assembler. */
  readonly maxBufferedSpanBytes?: number
  /** Shared byte budget enforcing limits.maxMemoryMb across all queues and buffers. */
  readonly budget?: SharedBufferBudget | undefined
  /**
   * Maximum number of pending traces in the buffer.
   * When exceeded, the oldest trace is evicted and flushed as partial.
   * Default: 2000
   */
  readonly maxPendingTraces?: number
  /**
   * Timeout in milliseconds for orphaned traces (root span never arrives).
   * After this timeout, whatever spans are buffered are flushed as a partial trace.
   * Default: 30000 (30 seconds)
   */
  readonly orphanTimeoutMs?: number
  /**
   * Sweep interval in milliseconds for checking orphaned traces.
   * Default: 10000 (10 seconds)
   */
  readonly sweepIntervalMs?: number
  /**
   * Grace period in milliseconds for quiescing after active spans hit zero and root ended.
   * Default: 100
   */
  readonly gracePeriodMs?: number
  /**
   * Maximum finalization delay in milliseconds from root arrival (hard safety bound).
   * Default: 250
   */
  readonly maxFinalizationDelayMs?: number
  /**
   * Latency threshold in milliseconds above which an unsampled trace is retained by tail-sampling.
   * Default: 1000 (1 second)
   */
  readonly slowTraceThresholdMs?: number
  /**
   * Maximum number of due traces finalized per timer-wheel tick before yielding via setImmediate.
   * Default: 32
   */
  readonly maxFinalizationsPerTick?: number
}

// ─── TraceAggregator ────────────────────────────────────────────────────────

export class TraceAggregator {
  private readonly pending = new Map<string, PendingTrace>()
  private readonly finalizedTraces = new Set<string>()
  private readonly maxFinalizedHistory = 10_000
  private readonly finalizedRing: Array<string | undefined> = new Array<string | undefined>(this.maxFinalizedHistory)
  private finalizedHead = 0
  private bufferedSpanCount = 0
  private bufferedSpanBytes = 0
  private readonly maxBufferedSpanBytes: number
  private readonly budget: SharedBufferBudget
  private readonly unregisterBudget: () => void
  private lateSpansEmitted = 0
  private truncatedSpans = 0

  private readonly maxPendingTraces: number
  private readonly orphanTimeoutMs: number
  private readonly sweepIntervalMs: number
  private readonly gracePeriodMs: number
  private readonly maxFinalizationDelayMs: number
  private readonly slowTraceThresholdMs: number
  private readonly maxFinalizationsPerTick: number
  private readonly wheelBucketMs: number
  private readonly scheduled = new Map<string, number>()
  private wheelTimer: ReturnType<typeof setTimeout> | null = null
  private wheelDueAt = Infinity
  private drainImmediate: ReturnType<typeof setImmediate> | null = null
  private sweepTimer: ReturnType<typeof setInterval> | null = null

  constructor(config: TraceAggregatorConfig = {}) {
    if (config.budget) {
      this.budget = config.budget
      this.maxBufferedSpanBytes = Math.max(1, config.maxBufferedSpanBytes ?? config.budget.limit)
    } else if (config.maxBufferedSpanBytes !== undefined) {
      this.maxBufferedSpanBytes = Math.max(1, config.maxBufferedSpanBytes)
      this.budget = new SharedBufferBudget(this.maxBufferedSpanBytes)
    } else {
      this.budget = sdkBufferBudget
      this.maxBufferedSpanBytes = Math.max(1, DEFAULT_MAX_BUFFERED_SPAN_BYTES)
    }
    this.unregisterBudget = this.budget.register({
      priority: 2,
      reclaim: needed => this.reclaimPendingBytes(needed),
    })
    this.maxPendingTraces = config.maxPendingTraces ?? 2000
    this.orphanTimeoutMs = config.orphanTimeoutMs ?? 30_000
    this.sweepIntervalMs = config.sweepIntervalMs ?? 10_000
    this.gracePeriodMs = config.gracePeriodMs ?? 100
    this.maxFinalizationDelayMs = config.maxFinalizationDelayMs ?? 250
    this.slowTraceThresholdMs = config.slowTraceThresholdMs ?? 1000
    this.maxFinalizationsPerTick = Math.max(1, config.maxFinalizationsPerTick ?? DEFAULT_MAX_FINALIZATIONS_PER_TICK)
    this.wheelBucketMs = this.gracePeriodMs > 0 ? Math.max(1, Math.min(WHEEL_TICK_MS, this.gracePeriodMs)) : 1
  }

  /** Drop oldest pending traces directly under global byte-budget pressure (no tree allocation or recursion). */
  private reclaimPendingBytes(neededBytes: number): number {
    let freed = 0
    while (freed < neededBytes && this.pending.size > 0) {
      const oldestTraceId = this.pending.keys().next().value
      if (!oldestTraceId) break
      const trace = this.pending.get(oldestTraceId)
      if (!trace) break
      this.scheduled.delete(oldestTraceId)
      trace.finalizationDueAt = null
      if (this.scheduled.size === 0) this.clearWheelTimers()
      this.pending.delete(oldestTraceId)
      this.bufferedSpanCount = Math.max(0, this.bufferedSpanCount - trace.spans.size)
      this.bufferedSpanBytes = Math.max(0, this.bufferedSpanBytes - trace.retainedBytes)
      this.budget.release(trace.retainedBytes)
      this.truncatedSpans += trace.spans.size
      freed += trace.retainedBytes
      this.markFinalized(oldestTraceId)
      try { spanDurationTracker.cleanupTrace(oldestTraceId) } catch {}
    }
    return freed
  }

  detachBudget(): void {
    if (this.bufferedSpanBytes > 0) {
      this.budget.release(this.bufferedSpanBytes)
      this.bufferedSpanBytes = 0
    }
    this.unregisterBudget()
  }

  /**
   * Start the background sweep timer for orphaned traces.
   * Must be called after SDK init. Timer is `.unref()`'d so it won't
   * prevent the process from exiting.
   */
  start(): void {
    if (this.sweepTimer) return
    this.sweepTimer = setInterval(() => this.sweepOrphans(), this.sweepIntervalMs)
    this.sweepTimer.unref()
  }

  /**
   * Stop the background sweep timer.
   */
  stop(): void {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer)
      this.sweepTimer = null
    }
    this.clearWheelTimers()
  }

  private clearWheelTimers(): void {
    if (this.wheelTimer) {
      clearTimeout(this.wheelTimer)
      this.wheelTimer = null
    }
    this.wheelDueAt = Infinity
    if (this.drainImmediate) {
      clearImmediate(this.drainImmediate)
      this.drainImmediate = null
    }
  }

  /**
   * Record that a trace has been finalized.
   * Protects against resurrecting finalized traces into duplicate partial traces.
   */
  private markFinalized(traceId: string): void {
    if (this.finalizedTraces.has(traceId)) return
    this.finalizedTraces.add(traceId)
    const evicted = this.finalizedRing[this.finalizedHead]
    if (evicted !== undefined) this.finalizedTraces.delete(evicted)
    this.finalizedRing[this.finalizedHead] = traceId
    this.finalizedHead = (this.finalizedHead + 1) % this.maxFinalizedHistory
  }

  /**
   * Check whether a trace has already been finalized.
   */
  isFinalized(traceId: string): boolean {
    return this.finalizedTraces.has(traceId)
  }

  /**
   * Invoked synchronously via SpanProcessor.onStart() when a span begins execution.
   * Increments activeSpanCount and tracks activity.
   * Protects against resurrecting finalized traces.
   */
  onSpanStart(traceId: string, spanId?: string): void {
    if (!traceId) return

    // Protection: No trace resurrection!
    if (this.finalizedTraces.has(traceId)) {
      getLogger().debug('Span started for already-finalized trace — ignoring to prevent resurrection', {
        traceId,
        spanId,
      })
      return
    }

    const trace = this.getOrCreateTrace(traceId)

    trace.activeSpanCount++
    trace.lastActivityAt = Date.now()

    if (trace.state === 'QUIESCING') this.scheduleFinalization(trace)
  }

  private scheduleFinalization(trace: PendingTrace): void {
    const idle = trace.activeSpanCount <= 0
    if (!idle && trace.state === 'ROOT_ENDED' && trace.finalizationDueAt !== null) return
    const now = performance.now()
    trace.finalizationDeadline ??= now + this.maxFinalizationDelayMs
    const remaining = trace.finalizationDeadline - now
    trace.state = idle ? 'QUIESCING' : 'ROOT_ENDED'
    // Once due, preserve the pending entry. Replacing it with another
    // minimum-delay deadline on every late span could starve finalization.
    if (trace.finalizationDueAt !== null && remaining <= 0) return
    // A new child cancels the quiet period, never the original deadline.
    const delay = idle ? Math.min(this.gracePeriodMs, remaining) : remaining
    const dueAt = now + Math.max(1, Math.ceil(delay))
    trace.finalizationDueAt = dueAt
    this.scheduled.set(trace.traceId, dueAt)
    this.armWheelTimer(dueAt, now)
  }

  private armWheelTimer(dueAt: number, now: number): void {
    if (this.drainImmediate) return
    const coalescedDueAt = Math.ceil(dueAt / this.wheelBucketMs) * this.wheelBucketMs
    if (this.wheelTimer && coalescedDueAt >= this.wheelDueAt) return
    if (this.wheelTimer) clearTimeout(this.wheelTimer)
    this.wheelDueAt = coalescedDueAt
    const waitMs = Math.max(1, Math.ceil(coalescedDueAt - now))
    this.wheelTimer = setTimeout(this.onWheelTick, waitMs)
    this.wheelTimer.unref?.()
  }

  private readonly onWheelTick = (): void => {
    this.wheelTimer = null
    this.wheelDueAt = Infinity
    this.drainDueTraces()
  }

  private readonly onWheelDrain = (): void => {
    this.drainImmediate = null
    this.drainDueTraces()
  }

  private drainDueTraces(): void {
    if (this.scheduled.size === 0) return
    const now = performance.now()
    const due: string[] = []
    let hitCap = false
    let minFutureDue = Infinity
    // Keep normal ticks bounded at maxFinalizationsPerTick. Under severe
    // backlog (>= 25% of maxPendingTraces), scale up while leaving 50% of
    // remaining event-pipeline headroom for live request/span ingress.
    const backlogThreshold = Math.max(this.maxFinalizationsPerTick * 4, Math.floor(this.maxPendingTraces / 4))
    let effectiveCap = this.maxFinalizationsPerTick
    if (this.scheduled.size >= backlogThreshold) {
      const targetCap = Math.max(this.maxFinalizationsPerTick, Math.min(256, Math.ceil(this.scheduled.size / 2)))
      const minDrain = Math.min(8, this.maxFinalizationsPerTick)
      const headroomCap = Math.floor(getPipelineHeadroom() * 0.5)
      effectiveCap = Math.min(targetCap, Math.max(minDrain, headroomCap))
    }

    for (const [traceId, dueAt] of this.scheduled) {
      if (dueAt <= now) {
        if (due.length >= effectiveCap) {
          hitCap = true
          break
        }
        due.push(traceId)
      } else if (dueAt < minFutureDue) {
        minFutureDue = dueAt
      }
    }

    for (const traceId of due) {
      this.flushTrace(traceId)
    }

    if (this.scheduled.size === 0) return
    if (hitCap) {
      if (!this.drainImmediate) {
        this.drainImmediate = setImmediate(this.onWheelDrain)
        this.drainImmediate.unref?.()
      }
      return
    }
    if (minFutureDue !== Infinity) {
      this.armWheelTimer(minFutureDue, performance.now())
    }
  }

  /**
   * Invoked synchronously via SpanProcessor.onEnd() when a span completes execution.
   * Decrements activeSpanCount and evaluates state transition:
   * ROOT_ENDED -> QUIESCING -> FINALIZED
   */
  onSpanEnd(traceId: string, spanId?: string, isRoot?: boolean): void {
    if (!traceId || this.finalizedTraces.has(traceId)) return

    const trace = this.pending.get(traceId)
    if (!trace) return

    if (trace.activeSpanCount > 0) {
      trace.activeSpanCount--
    }
    trace.lastActivityAt = Date.now()

    if (isRoot) trace.rootEnded = true
    if (trace.rootEnded) this.scheduleFinalization(trace)

    // If listeners are waiting for in-flight children to complete before ending root span
    if (trace.activeSpanCount <= 1 && trace.childCompletionListeners && trace.childCompletionListeners.length > 0) {
      setImmediate(() => {
        if (trace.activeSpanCount <= 1 && trace.childCompletionListeners && trace.childCompletionListeners.length > 0) {
          const listeners = trace.childCompletionListeners.splice(0)
          for (const listener of listeners) {
            try { listener() } catch (err) { getLogger().error('Error in childCompletionListener', { error: err }) }
          }
        }
      })
    }
  }

  /**
   * Explicitly notify aggregator that root server span has ended.
   */
  onRootEnd(traceId: string): void {
    this.onSpanEnd(traceId, undefined, true)
  }

  /**
   * Get the count of currently in-flight spans for a trace.
   */
  getActiveSpanCount(traceId: string): number {
    if (!traceId) return 0
    const trace = this.pending.get(traceId)
    return trace ? trace.activeSpanCount : 0
  }

  /**
   * Register a callback to be invoked when all active child spans for a trace complete.
   * If there are currently no active child spans (activeSpanCount <= 1), invokes callback after setImmediate.
   * Includes a safety timeout to guarantee execution even if child spans fail to end.
   */
  waitForActiveChildren(traceId: string, callback: () => void, maxWaitMs = 5000): void {
    if (!traceId) {
      callback()
      return
    }

    const trace = this.pending.get(traceId)
    if (!trace || trace.activeSpanCount <= 1) {
      setImmediate(() => {
        const t = this.pending.get(traceId)
        if (!t || t.activeSpanCount <= 1) {
          callback()
        } else {
          this.waitForActiveChildren(traceId, callback, maxWaitMs)
        }
      })
      return
    }

    if (!trace.childCompletionListeners) {
      trace.childCompletionListeners = []
    }

    let invoked = false
    const wrappedCallback = () => {
      if (invoked) return
      invoked = true
      clearTimeout(safetyTimer)
      if (trace.childCompletionListeners) {
        const idx = trace.childCompletionListeners.indexOf(wrappedCallback)
        if (idx !== -1) trace.childCompletionListeners.splice(idx, 1)
      }
      callback()
    }

    trace.childCompletionListeners.push(wrappedCallback)

    const safetyTimer = setTimeout(() => {
      getLogger().warn('waitForActiveChildren reached safety timeout; invoking callback', {
        traceId,
        activeSpanCount: trace.activeSpanCount,
        maxWaitMs,
      })
      wrappedCallback()
    }, maxWaitMs)
    safetyTimer.unref?.()
  }

  /**
   * Add a span event to the aggregator.
   *
   * Buffers the span by traceId. Rejects spans belonging to finalized traces
   * to guarantee no trace resurrection.
   *
   * @param spanEvent - The flat span event from PipelineSpanExporter
   */
  addSpan(spanEvent: Record<string, unknown>, endImmediatelyFollows = false): 'buffered' | 'late' | 'ignored' {
    const traceId = spanEvent.traceId as string
    const spanId = spanEvent.spanId as string
    const parentSpanId = spanEvent.parentSpanId as string | undefined

    if (!traceId || !spanId) return 'ignored'

    // Protection: No trace resurrection! Caller emits late span standalone.
    if (this.finalizedTraces.has(traceId)) {
      getLogger().debug('Late span arrived after trace finalized — bypassing aggregation to prevent resurrection', {
        traceId,
        spanId,
        spanName: spanEvent.name,
      })
      return 'late'
    }

    let trace = this.pending.get(traceId)
    const estimatedBytes = retainedSpanBytes(spanEvent)
    const previous = trace?.spans.get(spanId)
    const byteDelta = estimatedBytes - (previous ? retainedSpanBytes(previous) : 0)
    if (estimatedBytes > this.budget.limit) {
      this.recordTruncatedSpan()
      return 'ignored'
    }
    if (byteDelta > 0 && !this.budget.ensureSpace(byteDelta, 2)) {
      this.recordTruncatedSpan()
      return 'ignored'
    }
    if (!previous && this.bufferedSpanCount >= MAX_TOTAL_BUFFERED_SPANS) {
      this.evictOldest()
      // Eviction can finalize the very trace being admitted. Never recreate
      // that trace or exceed the global span budget if eviction freed no spans.
      if (this.finalizedTraces.has(traceId)) return 'late'
      if (!previous && this.bufferedSpanCount >= MAX_TOTAL_BUFFERED_SPANS) {
        this.recordTruncatedSpan()
        return 'ignored'
      }
      trace = this.pending.get(traceId)
    }
    if (this.finalizedTraces.has(traceId)) return 'late'
    if (!trace) trace = this.getOrCreateTrace(traceId)

    if (!trace.spans.has(spanId)) this.bufferedSpanCount++
    trace.spans.set(spanId, spanEvent)
    trace.retainedBytes += byteDelta
    this.bufferedSpanBytes += byteDelta
    if (byteDelta > 0) this.budget.charge(byteDelta)
    else if (byteDelta < 0) this.budget.release(-byteDelta)
    // The synchronous OTel processor immediately calls onSpanEnd, which
    // owns the activity timestamp, deadline and quiescence transition.
    if (endImmediatelyFollows) {
      if (!parentSpanId || spanEvent.parentIsRemote === true) trace.rootSpan = spanEvent
      return 'buffered'
    }
    trace.lastActivityAt = Date.now()

    // Root span detection (in-process root or remote-parent entry span)
    const isRootSpan = !parentSpanId || spanEvent.parentIsRemote === true
    if (isRootSpan) {
      trace.rootSpan = spanEvent
      trace.rootEnded = true
    }
    if (trace.rootEnded) this.scheduleFinalization(trace)
    return 'buffered'
  }

  /**
   * Called by the exporter at the end of a batch process.
   * Ensures the trace is evaluated within the grace period if root has ended.
   */
  flushIfComplete(traceId: string): void {
    const trace = this.pending.get(traceId)
    if (!trace || !trace.rootEnded) return

    if (trace.activeSpanCount <= 0) this.scheduleFinalization(trace)
  }

  /**
   * Immediately flush a specific trace without waiting for the grace period.
   * Useful for testing and synchronous completion scenarios.
   */
  flushTraceImmediately(traceId: string): void {
    this.flushTrace(traceId)
  }

  /**
   * Flush up to `maxTraces` pending traces synchronously, returning how many were flushed.
   * Async callers (e.g. flushTracer) drain between chunks so large backlogs do not
   * overflow the event pipeline's MAX_PENDING_PIPELINES admission cap.
   */
  flushBatch(maxTraces: number): number {
    const limit = Math.max(1, Math.floor(maxTraces))
    let flushed = 0
    const traceIds: string[] = []
    for (const traceId of this.pending.keys()) {
      traceIds.push(traceId)
      if (traceIds.length >= limit) break
    }
    for (const traceId of traceIds) {
      this.flushTrace(traceId)
      flushed++
    }
    return flushed
  }

  /**
   * Flush all pending traces (for shutdown or test tear-down).
   * Emits whatever is buffered, marking incomplete traces as partial.
   */
  flushAll(): void {
    const traceIds = Array.from(this.pending.keys())
    for (const traceId of traceIds) {
      this.flushTrace(traceId)
    }
  }

  /**
   * Get the number of pending traces in the buffer.
   */
  get pendingCount(): number {
    return this.pending.size
  }

  get bufferedBytes(): number { return this.bufferedSpanBytes }

  recordLateSpanEmitted(): void {
    this.lateSpansEmitted++
  }

  recordTruncatedSpan(): void {
    this.truncatedSpans++
  }

  getCounters(): { lateSpansEmitted: number; truncatedSpans: number } {
    return {
      lateSpansEmitted: this.lateSpansEmitted,
      truncatedSpans: this.truncatedSpans,
    }
  }

  resetCounters(): void {
    this.lateSpansEmitted = 0
    this.truncatedSpans = 0
  }

  /**
   * Get the current state of a trace.
   */
  getTraceState(traceId: string): TraceState | 'UNKNOWN' {
    if (this.finalizedTraces.has(traceId)) return 'FINALIZED'
    const trace = this.pending.get(traceId)
    return trace ? trace.state : 'UNKNOWN'
  }

  // ─── Private ──────────────────────────────────────────────────────────────

  private getOrCreateTrace(traceId: string): PendingTrace {
    const existing = this.pending.get(traceId)
    if (existing) return existing
    if (this.pending.size >= this.maxPendingTraces) this.evictOldest()
    const created: PendingTrace = {
      traceId,
      state: 'OPEN',
      activeSpanCount: 0,
      rootEnded: false,
      lastActivityAt: Date.now(),
      finalizationDeadline: null,
      spans: new Map(),
      retainedBytes: 0,
      rootSpan: null,
      createdAt: Date.now(),
      finalizationDueAt: null,
    }
    this.pending.set(traceId, created)
    return created
  }

  /**
   * Build the span tree, evaluate tail-sampling, and emit or discard the trace.
   */
  private flushTrace(traceId: string): void {
    const trace = this.pending.get(traceId)
    if (!trace) return

    this.scheduled.delete(traceId)
    trace.finalizationDueAt = null
    if (this.scheduled.size === 0) this.clearWheelTimers()
    if (trace.childCompletionListeners && trace.childCompletionListeners.length > 0) {
      const listeners = trace.childCompletionListeners.splice(0)
      for (const listener of listeners) {
        try { listener() } catch {}
      }
    }

    trace.state = 'FINALIZED'
    // Remove from pending before processing to prevent re-entry
    this.pending.delete(traceId)
    this.bufferedSpanCount = Math.max(0, this.bufferedSpanCount - trace.spans.size)
    this.bufferedSpanBytes = Math.max(0, this.bufferedSpanBytes - trace.retainedBytes)
    this.budget.release(trace.retainedBytes)
    this.markFinalized(traceId)

    // Clean up span duration tracker synchronously to avoid timer handle churn under load
    try {
      spanDurationTracker.cleanupTrace(traceId)
    } catch {}

    const logger = getLogger()

    try {
      const spanCount = trace.spans.size
      if (spanCount === 0) return

      // Single pass over retained spans to resolve root, duration bounds, and
      // error status without allocating intermediate arrays or closure frames.
      let rootSpanEvent = trace.rootSpan
      let earliestSpan: Record<string, unknown> | null = null
      let earliestStart = Infinity
      let minStart = Infinity
      let maxEnd = -Infinity
      let hasError = false
      for (const s of trace.spans.values()) {
        if (!rootSpanEvent && (!s.parentSpanId || s.parentIsRemote === true)) {
          rootSpanEvent = s
        }
        const sStart = s.startTime as number
        const sEnd = s.endTime as number
        if (typeof sStart === 'number') {
          if (sStart < earliestStart) {
            earliestStart = sStart
            earliestSpan = s
          }
          if (sStart < minStart) minStart = sStart
        } else if (!earliestSpan) {
          earliestSpan = s
        }
        if (typeof sEnd === 'number' && sEnd > maxEnd) maxEnd = sEnd
        if (!hasError) {
          hasError = s.status === 'error' ||
            (Array.isArray(s.events) && s.events.some((e: any) => e.name === 'exception'))
        }
      }

      const isPartial = !rootSpanEvent
      // If no root, pick the span with earliest startTime as synthetic root
      if (!rootSpanEvent) {
        rootSpanEvent = earliestSpan!
      }

      // Calculate total duration from root (or max child end minus min start)
      let totalDuration = (rootSpanEvent.duration as number) ?? 0
      if (spanCount > 1 && minStart !== Infinity && maxEnd !== -Infinity && maxEnd > minStart) {
        totalDuration = Math.max(totalDuration, maxEnd - minStart)
      }

      // Tail-sampling decision:
      // 1. Was root head-sampled?
      const isHeadSampled = Boolean(
        rootSpanEvent['isSampled'] ??
        ((rootSpanEvent as any).traceFlags !== undefined ? ((rootSpanEvent as any).traceFlags & 1) === 1 : false)
      )

      // Preserve error groups and shed ordinary traces before allocating the
      // span tree and its transport document under critical pressure.
      if (loadShedder.shouldShedEarlySpan(traceId, hasError)) return

      // 3. Did total duration exceed the slow trace threshold?
      const isSlow = totalDuration >= this.slowTraceThresholdMs

      // Tail-sampling rule: keep if head-sampled, has errors, or is slow
      const shouldKeep = isHeadSampled || hasError || isSlow

      if (!shouldKeep) {
        logger.debug('Trace dropped by tail sampling (unsampled, no errors, normal duration)', {
          traceId,
          isHeadSampled,
          hasError,
          isSlow,
          totalDuration,
          spanCount,
        })
        return
      }

      const isTailPromoted = !isHeadSampled && (hasError || isSlow)

      let rootAggregated: AggregatedSpan
      if (spanCount === 1) {
        rootAggregated = createAggregatedNode(rootSpanEvent)
      } else {
        // Build the tree: Index children by parentSpanId once (O(n))
        const childrenByParent = new Map<string, Record<string, unknown>[]>()
        for (const span of trace.spans.values()) {
          const parentId = span.parentSpanId as string | undefined
          if (!parentId) continue
          const list = childrenByParent.get(parentId)
          if (list) {
            list.push(span)
          } else {
            childrenByParent.set(parentId, [span])
          }
        }
        for (const list of childrenByParent.values()) {
          if (list.length > 1) list.sort((a, b) => (a.startTime as number) - (b.startTime as number))
        }
        const visitedSpanIds = new Set<string>()
        const rootMutable = this.buildTree(rootSpanEvent, childrenByParent, visitedSpanIds)

        // Ensure all collected spans are included in the trace tree even if an intermediate parent was dropped or filtered upstream
        if (visitedSpanIds.size < spanCount) {
          for (const orphan of trace.spans.values()) {
            if (!visitedSpanIds.has(orphan.spanId as string)) {
              rootMutable.children.push(this.buildTree(orphan, childrenByParent, visitedSpanIds))
            }
          }

          rootMutable.children.sort((a, b) => a.startTime - b.startTime)
        }
        rootAggregated = rootMutable
      }

      const traceDocument: TraceDocument = {
        type: 'trace',
        eventId: generateId(),
        traceId,
        rootSpan: rootAggregated,
        spanCount,
        totalDuration,
        isPartial,
        metadata: rootSpanEvent.metadata as EventMetadata | undefined,
        requestId: rootSpanEvent.requestId as string | undefined,
        sessionId: rootSpanEvent.sessionId as string | undefined,
        userId: rootSpanEvent.userId as string | undefined,
        tenantId: rootSpanEvent.tenantId as string | undefined,
        tailSampled: isTailPromoted,
        hasError,
        isSlow,
        __lynktraceInternal: true,
        __pulseInternal: true,
      }

      // If this trace was unsampled at head time but promoted by tail-sampling,
      // also emit the individual spans marked with tailSampled only when standalone spans are enabled.
      if (isTailPromoted && !SamplingEngine.getInstance()?.standaloneSpansDisabled()) {
        for (const span of trace.spans.values()) {
          try {
            const spanToEmit = { ...span, eventId: span.eventId ?? generateId(), tailSampled: true, __lynktraceInternal: true, __pulseInternal: true }
            processEvent(spanToEmit as unknown as import('../types/event.js').SDKEvent)
          } catch {}
        }
      }

      // Emit the aggregated trace event
      processTraceDocument(traceDocument as unknown as import('../types/event.js').SDKEvent)

      logger.debug('Trace aggregated and emitted', {
        traceId,
        spanCount,
        isPartial,
        totalDuration,
        tailSampled: isTailPromoted,
      })
    } catch (err) {
      logger.error('Failed to aggregate trace', { traceId, error: err })
    }
  }

  /**
   * Iteratively build the span tree using the pre-built parentSpanId →
   * children index. Children lists are already sorted by startTime.
   */
  private buildTree(
    rootEvent: Record<string, unknown>,
    childrenByParent: ReadonlyMap<string, Record<string, unknown>[]>,
    visited?: Set<string>,
  ): MutableAggregatedSpan {
    const visitedSpanIds = visited ?? new Set<string>()
    const root = createAggregatedNode(rootEvent)
    visitedSpanIds.add(root.spanId)
    // Keep just node references. Reverse order visits each child before
    // its parent without recursive calls or pairs of traversal frames.
    const nodes = [root]
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i]!
      const children = childrenByParent.get(node.spanId)
      if (!children) continue
      for (const child of children) {
        const id = child.spanId as string
        if (visitedSpanIds.has(id)) continue
        visitedSpanIds.add(id)
        const next = createAggregatedNode(child)
        node.children.push(next)
        nodes.push(next)
      }
    }

    for (let i = nodes.length - 1; i >= 0; i--) {
      const node = nodes[i]!
      for (const child of node.children) {
        if (child.startTime < node.startTime) node.startTime = child.startTime
        if (child.endTime > node.endTime) node.endTime = child.endTime
      }
      node.duration = Math.max(node.duration, node.endTime - node.startTime)
    }

    return root
  }

  /**
   * Sweep for orphaned traces that have exceeded the timeout.
   */
  private sweepOrphans(): void {
    const now = Date.now()
    const toFlush: string[] = []

    for (const [traceId, trace] of this.pending) {
      if (now - trace.createdAt > this.orphanTimeoutMs) {
        toFlush.push(traceId)
      }
    }

    if (toFlush.length > 0) {
      const logger = getLogger()
      logger.debug(`Sweeping ${toFlush.length} orphaned traces`, {
        orphanTimeoutMs: this.orphanTimeoutMs,
      })
      for (const traceId of toFlush) {
        this.flushTrace(traceId)
      }
    }
  }

  /**
   * Evict the oldest pending trace to make room for a new one.
   */
  private evictOldest(): void {
    const oldestTraceId = this.pending.keys().next().value
    if (oldestTraceId) {
      getLogger().debug('Evicting oldest pending trace due to buffer overflow', {
        traceId: oldestTraceId,
      })
      this.flushTrace(oldestTraceId as string)
    }
  }
}

type MutableAggregatedSpan = {
  -readonly [Key in keyof AggregatedSpan]: AggregatedSpan[Key] extends readonly (infer Item)[]
    ? Item[]
    : AggregatedSpan[Key]
}

function createAggregatedNode(event: Record<string, unknown>): MutableAggregatedSpan {
  return {
    spanId: event.spanId as string,
    traceId: event.traceId as string | undefined,
    parentSpanId: event.parentSpanId as string | undefined,
    name: event.name as string,
    kind: event.kind as string | undefined,
    startTime: event.startTime as number,
    endTime: event.endTime as number,
    duration: (event.duration as number) ?? 0,
    exclusiveDuration: event.exclusiveDuration as number | undefined,
    status: event.status as string,
    statusMessage: event.statusMessage as string | undefined,
    attributes: event.attributes as Record<string, unknown> | undefined,
    events: event.events as AggregatedSpan['events'],
    links: event.links as AggregatedSpan['links'],
    children: [],
  }
}

function retainedSpanBytes(event: Record<string, unknown>): number {
  const estimateDesc = Object.getOwnPropertyDescriptor(event, SPAN_RETAINED_BYTES)
  const estimate = estimateDesc && 'value' in estimateDesc ? estimateDesc.value : undefined
  if (typeof estimate === 'number' && Number.isFinite(estimate)) return Math.max(1, estimate)
  return estimateSpanBytesNoGetters(event)
}

function estimateSpanBytesNoGetters(root: Record<string, unknown>): number {
  let bytes = 512
  const seen = new WeakSet<object>()
  const stack: Array<{ value: unknown; depth: number }> = [{ value: root, depth: 0 }]
  while (stack.length > 0 && bytes <= 64 * 1024 * 1024) {
    const { value, depth } = stack.pop()!
    if (value === null || value === undefined) continue
    const type = typeof value
    if (type === 'string') {
      bytes += (value as string).length * 2
    } else if (type === 'number' || type === 'boolean' || type === 'bigint') {
      bytes += 8
    } else if (type === 'object' && depth < 6) {
      const obj = value as Record<string, unknown>
      if (seen.has(obj)) continue
      seen.add(obj)
      if (Array.isArray(obj)) {
        bytes += obj.length * 16
        const limit = Math.min(obj.length, 512)
        for (let i = 0; i < limit; i++) {
          const desc = Object.getOwnPropertyDescriptor(obj, i)
          if (desc && 'value' in desc) stack.push({ value: desc.value, depth: depth + 1 })
        }
      } else {
        const keys = Object.keys(obj)
        bytes += keys.length * 32
        const limit = Math.min(keys.length, 512)
        for (let i = 0; i < limit; i++) {
          const key = keys[i]!
          bytes += key.length * 2
          // Never trigger accessor getters on unmaterialized or unsampled spans.
          const desc = Object.getOwnPropertyDescriptor(obj, key)
          if (desc && 'value' in desc) stack.push({ value: desc.value, depth: depth + 1 })
        }
      }
    }
  }
  return Math.max(1, bytes)
}

// ─── Singleton ──────────────────────────────────────────────────────────────

let instance: TraceAggregator | null = null

/**
 * Get or create the singleton TraceAggregator instance.
 */
export function getTraceAggregator(config?: TraceAggregatorConfig): TraceAggregator {
  if (!instance) {
    instance = new TraceAggregator(config)
  }
  return instance
}

export function getTraceAggregatorCounters(): { lateSpansEmitted: number; truncatedSpans: number } {
  return instance ? instance.getCounters() : { lateSpansEmitted: 0, truncatedSpans: 0 }
}

/**
 * Reset the singleton (for shutdown/reinit).
 */
export function resetTraceAggregator(): void {
  if (instance) {
    instance.stop()
    instance.flushAll()
    instance.detachBudget()
    instance = null
  }
}
