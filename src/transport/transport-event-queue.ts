import type { SDKEvent } from '../types/event.js'
import type { EnterpriseRoute } from './route-registry.js'
import { packForQueue, packedBytes, restoreEvent, snapshotBytes, snapshotEventForExit, snapshotJsonLength } from './wire-snapshot.js'

export type QueuePriority = 'high' | 'normal' | 'low'
export type QueueDropReason =
  | 'queue_full'
  | 'event_too_large'
  | 'serialization_failed'
  | 'transport_disabled'
  | 'route_unavailable'
  | 'route_unconfigured'
export type QueueOverflowStrategy = 'drop_oldest' | 'drop_newest'

export interface QueueDropInfo {
  readonly route: EnterpriseRoute
  readonly reason: QueueDropReason
  readonly count: number
  readonly eventType?: string | undefined
  readonly eventId?: string | undefined
  readonly critical?: boolean | undefined
}

export interface TransportEventQueueOptions {
  readonly route: EnterpriseRoute
  readonly maxSize: number
  /** Slots unavailable to ordinary telemetry and reserved for critical events. */
  readonly criticalReserve: number
  readonly priority: QueuePriority
  readonly onDrop?: (info: QueueDropInfo) => void
  readonly overflowStrategy: QueueOverflowStrategy
}

interface SequencedEvent {
  readonly event: SDKEvent
  readonly seq: number
  readonly bytes: number
  readonly wireBytes: number
}

export const MAX_BUFFERED_BYTES_PER_ROUTE = 16 * 1024 * 1024
const MAX_SINGLE_EVENT_BUFFER_BYTES = 1024 * 1024
const EVENT_SIZE_ESTIMATE_NODE_LIMIT = 2_000
const INITIAL_RING_CAP = 64

/** O(1) amortized circular ring buffer that grows lazily up to maxCap. */
class InternalRing {
  private buf: (SequencedEvent | undefined)[]
  private head = 0
  private len = 0
  private cap: number

  constructor(private readonly maxCap: number) {
    this.cap = Math.min(INITIAL_RING_CAP, Math.max(1, maxCap))
    this.buf = new Array<SequencedEvent | undefined>(this.cap)
  }

  get length(): number {
    return this.len
  }

  private grow(): void {
    const nextCap = Math.min(this.maxCap, this.cap * 2)
    const nextBuf = new Array<SequencedEvent | undefined>(nextCap)
    for (let i = 0; i < this.len; i++) {
      nextBuf[i] = this.buf[(this.head + i) % this.cap]
    }
    this.buf = nextBuf
    this.head = 0
    this.cap = nextCap
  }

  pushBack(item: SequencedEvent): void {
    if (this.len === this.cap && this.cap < this.maxCap) this.grow()
    const tail = (this.head + this.len) % this.cap
    this.buf[tail] = item
    this.len++
  }

  pushFront(item: SequencedEvent): void {
    if (this.len === this.cap && this.cap < this.maxCap) this.grow()
    this.head = (this.head - 1 + this.cap) % this.cap
    this.buf[this.head] = item
    this.len++
  }

  popFront(): SequencedEvent | undefined {
    if (this.len === 0) return undefined
    const item = this.buf[this.head]
    this.buf[this.head] = undefined
    this.head = (this.head + 1) % this.cap
    this.len--
    return item
  }

  peekFront(): SequencedEvent | undefined {
    return this.len === 0 ? undefined : this.buf[this.head]
  }

  clear(): void {
    this.cap = Math.min(INITIAL_RING_CAP, Math.max(1, this.maxCap))
    this.buf = new Array<SequencedEvent | undefined>(this.cap)
    this.head = 0
    this.len = 0
  }

  values(): SDKEvent[] {
    const events: SDKEvent[] = []
    for (let i = 0; i < this.len; i++) events.push(this.buf[(this.head + i) % this.cap]!.event)
    return events
  }
}

/** Bounded O(1) dual-ring queue with backend-controlled critical capacity. */
export class TransportEventQueue {
  snapshot(): SDKEvent[] {
    return [...this.criticalRing.values(), ...this.ordinaryRing.values()].map(snapshotEventForExit)
  }
  readonly route: EnterpriseRoute
  readonly maxSize: number
  readonly priority: QueuePriority
  private readonly overflowStrategy: QueueOverflowStrategy
  private readonly criticalReserve: number
  private readonly capacity: number
  private readonly criticalRing: InternalRing
  private readonly ordinaryRing: InternalRing
  private nextTailSeq = 1
  private nextHeadSeq = 0
  private bufferedBytes = 0
  private bufferedWireBytes = 0
  private highWaterMark = 0
  private readonly onDrop: ((info: QueueDropInfo) => void) | undefined
  private dropped = 0

  constructor(options: TransportEventQueueOptions) {
    if (!Number.isInteger(options.maxSize) || options.maxSize < 1) {
      throw new RangeError('Transport queue maxSize must be a positive integer')
    }
    if (
      !Number.isInteger(options.criticalReserve) ||
      options.criticalReserve < 0 ||
      options.criticalReserve > options.maxSize
    ) {
      throw new RangeError('Transport queue criticalReserve must be an integer within queue capacity')
    }

    this.route = options.route
    this.maxSize = options.maxSize
    this.priority = options.priority
    this.onDrop = options.onDrop
    this.overflowStrategy = options.overflowStrategy
    this.capacity = options.maxSize
    this.criticalReserve = options.criticalReserve
    this.criticalRing = new InternalRing(this.capacity)
    this.ordinaryRing = new InternalRing(this.capacity)
  }

  enqueue(event: SDKEvent): boolean {
    event = packForQueue(event)
    const incomingCritical = isCritical(event)
    const eventBytes = estimateEventBytes(event)
    if (eventBytes > MAX_SINGLE_EVENT_BUFFER_BYTES) {
      this.notifyDrop(event, 'event_too_large')
      return false
    }
    const wireBytes = estimateWireBytes(event)

    // Keep retained queue memory bounded independently of a control-plane
    // event-count setting. Under byte pressure, preserve critical traffic by
    // shedding the oldest ordinary events first.
    if (this.bufferedBytes + eventBytes > MAX_BUFFERED_BYTES_PER_ROUTE) {
      if (incomingCritical || this.overflowStrategy === 'drop_oldest') {
        while (this.bufferedBytes + eventBytes > MAX_BUFFERED_BYTES_PER_ROUTE && this.ordinaryRing.length > 0) {
          const evicted = this.ordinaryRing.popFront()!
          this.bufferedBytes -= evicted.bytes
          this.bufferedWireBytes -= evicted.wireBytes
          this.notifyDrop(evicted.event)
        }
      }
      if (this.bufferedBytes + eventBytes > MAX_BUFFERED_BYTES_PER_ROUTE) {
        this.notifyDrop(event)
        return false
      }
    }

    const ordinaryCount = this.ordinaryRing.length
    const ordinaryCapacity = this.capacity - this.criticalReserve
    const totalCount = this.criticalRing.length + ordinaryCount

    // 1. Ordinary event hitting ordinary capacity limit (preserving criticalReserve)
    if (!incomingCritical && ordinaryCount >= ordinaryCapacity) {
      if (this.overflowStrategy === 'drop_oldest' && ordinaryCapacity > 0 && ordinaryCount > 0) {
        const evicted = this.ordinaryRing.popFront()!
        this.bufferedBytes -= evicted.bytes
        this.bufferedWireBytes -= evicted.wireBytes
        this.ordinaryRing.pushBack({ event, seq: this.nextTailSeq++, bytes: eventBytes, wireBytes })
        this.bufferedBytes += eventBytes
        this.bufferedWireBytes += wireBytes
        this.notifyDrop(evicted.event)
        return true
      }
      this.notifyDrop(event)
      return false
    }

    // 2. Total queue at full capacity
    if (totalCount >= this.capacity) {
      if ((incomingCritical || this.overflowStrategy === 'drop_oldest') && ordinaryCount > 0) {
        const evicted = this.ordinaryRing.popFront()!
        this.bufferedBytes -= evicted.bytes
        this.bufferedWireBytes -= evicted.wireBytes
        if (incomingCritical) {
          this.criticalRing.pushBack({ event, seq: this.nextTailSeq++, bytes: eventBytes, wireBytes })
        } else {
          this.ordinaryRing.pushBack({ event, seq: this.nextTailSeq++, bytes: eventBytes, wireBytes })
        }
        this.bufferedBytes += eventBytes
        this.bufferedWireBytes += wireBytes
        this.notifyDrop(evicted.event)
        return true
      }
      this.notifyDrop(event)
      return false
    }

    // 3. Normal O(1) append
    if (incomingCritical) {
      this.criticalRing.pushBack({ event, seq: this.nextTailSeq++, bytes: eventBytes, wireBytes })
    } else {
      this.ordinaryRing.pushBack({ event, seq: this.nextTailSeq++, bytes: eventBytes, wireBytes })
    }
    this.bufferedBytes += eventBytes
    this.bufferedWireBytes += wireBytes
    const newSize = this.criticalRing.length + this.ordinaryRing.length
    if (newSize > this.highWaterMark) this.highWaterMark = newSize
    return true
  }

  /** Internal wire path. Use drain() when returning events to other consumers. */
  drainForSend(maxEvents: number): SDKEvent[] {
    return this.drain(maxEvents, true)
  }

  /** Internal wire path capped by both event count and estimated buffered bytes. */
  drainForSendByBytes(maxEvents: number, maxBytes: number): SDKEvent[] {
    const totalCount = this.criticalRing.length + this.ordinaryRing.length
    const limit = Math.min(maxEvents, totalCount)
    if (limit <= 0) return []

    const events: SDKEvent[] = []
    let usedBytes = 0
    for (let i = 0; i < limit; i++) {
      const crit = this.criticalRing.peekFront()
      const ord = this.ordinaryRing.peekFront()
      const takeCrit = Boolean(crit && (!ord || crit.seq < ord.seq))
      const next = takeCrit ? crit! : ord!
      if (events.length > 0 && usedBytes + next.wireBytes > maxBytes) break
      const item = takeCrit ? this.criticalRing.popFront()! : this.ordinaryRing.popFront()!
      events.push(item.event)
      this.bufferedBytes -= item.bytes
      this.bufferedWireBytes -= item.wireBytes
      usedBytes += item.wireBytes
    }
    return events
  }

  getBufferedBytes(): number {
    return this.bufferedBytes
  }

  getBufferedWireBytes(): number {
    return this.bufferedWireBytes
  }

  hasCritical(): boolean {
    return this.criticalRing.length > 0
  }

  getHighWaterMark(): number {
    return this.highWaterMark
  }

  drain(maxEvents: number, forSend = false): SDKEvent[] {
    const totalCount = this.criticalRing.length + this.ordinaryRing.length
    const amount = Math.min(maxEvents, totalCount)
    if (amount <= 0) return []

    const events: SDKEvent[] = new Array(amount)
    for (let i = 0; i < amount; i++) {
      const crit = this.criticalRing.peekFront()
      const ord = this.ordinaryRing.peekFront()

      if (crit && (!ord || crit.seq < ord.seq)) {
        const item = this.criticalRing.popFront()!
        events[i] = item.event
        this.bufferedBytes -= item.bytes
        this.bufferedWireBytes -= item.wireBytes
      } else {
        const item = this.ordinaryRing.popFront()!
        events[i] = item.event
        this.bufferedBytes -= item.bytes
        this.bufferedWireBytes -= item.wireBytes
      }
    }
    if (!forSend) for (const event of events) restoreEvent(event)
    return events
  }

  /**
   * Requeue failed events at the front while preserving critical reserve.
   * Strict O(k) time with zero full-buffer allocations or array shifts.
   */
  requeueFront(events: readonly SDKEvent[]): void {
    if (!events || events.length === 0) return
    const ordinaryCapacity = this.capacity - this.criticalReserve

    for (let index = events.length - 1; index >= 0; index--) {
      const event = events[index]
      if (!event) continue
      const bytes = estimateEventBytes(event)
      if (bytes > MAX_SINGLE_EVENT_BUFFER_BYTES) {
        this.notifyDrop(event, 'event_too_large')
        continue
      }
      const wireBytes = estimateWireBytes(event)
      const critical = isCritical(event)

      if (this.bufferedBytes + bytes > MAX_BUFFERED_BYTES_PER_ROUTE && critical) {
        while (this.bufferedBytes + bytes > MAX_BUFFERED_BYTES_PER_ROUTE && this.ordinaryRing.length > 0) {
          const evicted = this.ordinaryRing.popFront()!
          this.bufferedBytes -= evicted.bytes
          this.bufferedWireBytes -= evicted.wireBytes
          this.notifyDrop(evicted.event)
        }
      }
      const totalCount = this.criticalRing.length + this.ordinaryRing.length

      if (!critical) {
        if (
          this.ordinaryRing.length >= ordinaryCapacity ||
          totalCount >= this.capacity ||
          this.bufferedBytes + bytes > MAX_BUFFERED_BYTES_PER_ROUTE
        ) {
          this.notifyDrop(event)
          continue
        }
        this.ordinaryRing.pushFront({ event, seq: this.nextHeadSeq--, bytes, wireBytes })
        this.bufferedBytes += bytes
        this.bufferedWireBytes += wireBytes
      } else {
        if (totalCount >= this.capacity) {
          if (this.ordinaryRing.length > 0) {
            const evicted = this.ordinaryRing.popFront()!
            this.bufferedBytes -= evicted.bytes
            this.bufferedWireBytes -= evicted.wireBytes
            this.notifyDrop(evicted.event)
            if (this.bufferedBytes + bytes > MAX_BUFFERED_BYTES_PER_ROUTE) {
              this.notifyDrop(event)
              continue
            }
            this.criticalRing.pushFront({ event, seq: this.nextHeadSeq--, bytes, wireBytes })
            this.bufferedBytes += bytes
            this.bufferedWireBytes += wireBytes
          } else {
            this.notifyDrop(event)
          }
        } else if (this.bufferedBytes + bytes > MAX_BUFFERED_BYTES_PER_ROUTE) {
          this.notifyDrop(event)
        } else {
          this.criticalRing.pushFront({ event, seq: this.nextHeadSeq--, bytes, wireBytes })
          this.bufferedBytes += bytes
          this.bufferedWireBytes += wireBytes
        }
      }
      const newSize = this.criticalRing.length + this.ordinaryRing.length
      if (newSize > this.highWaterMark) this.highWaterMark = newSize
    }
  }

  private notifyDrop(event: SDKEvent, reason: QueueDropReason = 'queue_full'): void {
    this.dropped++
    try {
      this.onDrop?.({
        route: this.route,
        reason,
        count: 1,
        eventType: event.type,
        eventId: event.eventId,
        critical: isCritical(event),
      })
    } catch { /* A diagnostic callback must not interrupt ring accounting. */ }
  }

  getSize(): number {
    return this.criticalRing.length + this.ordinaryRing.length
  }

  size(): number {
    return this.criticalRing.length + this.ordinaryRing.length
  }

  isEmpty(): boolean {
    return this.size() === 0
  }

  clear(): void {
    this.criticalRing.clear()
    this.ordinaryRing.clear()
    this.nextTailSeq = 1
    this.nextHeadSeq = 0
    this.bufferedBytes = 0
    this.bufferedWireBytes = 0
    this.highWaterMark = 0
  }

  droppedCount(): number {
    return this.dropped
  }
}

function isCritical(event: SDKEvent): boolean {
  if (event.type === 'error') {
    return event.severity === 'fatal' || (event as any).classification?.fatal === true
  }
  if (event.type === 'log') return event.level === 'fatal'
  return event.type === 'cron_checkin' && event.status === 'error'
}

export function estimateWireBytes(event: SDKEvent): number {
  const jsonLen = snapshotJsonLength(event)
  if (jsonLen > 0) return jsonLen + 1
  const nodeLimit = event.type === 'trace' ? 50_000 : EVENT_SIZE_ESTIMATE_NODE_LIMIT
  const stack: unknown[] = [event]
  const seen = new WeakSet<object>()
  let bytes = 2
  let visited = 0
  while (stack.length > 0 && visited < nodeLimit && bytes <= MAX_SINGLE_EVENT_BUFFER_BYTES) {
    const value = stack.pop()
    visited++
    if (typeof value === 'string') {
      bytes += value.length + 3
      continue
    }
    if (typeof value === 'number') {
      bytes += 12
      continue
    }
    if (typeof value === 'boolean') {
      bytes += 6
      continue
    }
    if (typeof value !== 'object' || value === null) {
      bytes += 5
      continue
    }
    if (seen.has(value)) continue
    seen.add(value)
    if (Array.isArray(value)) {
      bytes += 2
      const limit = Math.min(value.length, event.type === 'trace' ? 10_000 : 100)
      if (value.length > limit) bytes += MAX_SINGLE_EVENT_BUFFER_BYTES
      for (let i = 0; i < limit; i++) stack.push(value[i])
      continue
    }
    bytes += 2
    let keyCount = 0
    for (const key in value as Record<string, unknown>) {
      if (!Object.prototype.hasOwnProperty.call(value, key)) continue
      if (keyCount >= 100) {
        bytes += MAX_SINGLE_EVENT_BUFFER_BYTES
        break
      }
      keyCount++
      bytes += key.length + 4
      try {
        stack.push((value as Record<string, unknown>)[key])
      } catch {
        bytes += 16
      }
    }
  }
  return Math.ceil(bytes)
}

/** Conservative, traversal-bounded estimate used only for retained queue memory. */
export function estimateEventBytes(event: SDKEvent): number {
  try {
    return packedBytes(event) || measureEvent(event)
  } catch {
    return MAX_SINGLE_EVENT_BUFFER_BYTES + 1
  }
}

function measureEvent(event: SDKEvent): number {
  const nodeLimit = event.type === 'trace' ? 50_000 : EVENT_SIZE_ESTIMATE_NODE_LIMIT

  const stack: unknown[] = [event]
  const seen = new WeakSet<object>()
  let bytes = 64 + snapshotBytes(event)
  let visited = 0

  while (stack.length > 0 && visited < nodeLimit && bytes <= MAX_SINGLE_EVENT_BUFFER_BYTES) {
    const value = stack.pop()
    visited++
    bytes += 32

    if (typeof value === 'string') {
      bytes += value.length * 2
      continue
    }
    if (typeof value === 'number') {
      bytes += 16
      continue
    }
    if (typeof value === 'boolean') {
      bytes += 8
      continue
    }
    if (typeof value !== 'object' || value === null) continue
    if (seen.has(value)) continue
    seen.add(value)

    // A small view can keep its entire backing allocation alive.
    if (ArrayBuffer.isView(value)) {
      bytes += value.buffer.byteLength
      continue
    }
    if (value instanceof ArrayBuffer || value instanceof SharedArrayBuffer) {
      bytes += value.byteLength
      continue
    }

    if (Array.isArray(value)) {
      const limit = Math.min(value.length, event.type === 'trace' ? 10_000 : 100)
      bytes += 24 + limit * 8
      if (value.length > limit) bytes += MAX_SINGLE_EVENT_BUFFER_BYTES
      for (let index = 0; index < limit; index++) stack.push(value[index])
      continue
    }

    let keyCount = 0
    for (const key in value as Record<string, unknown>) {
      if (!Object.prototype.hasOwnProperty.call(value, key)) continue
      if (keyCount >= 100) {
        bytes += MAX_SINGLE_EVENT_BUFFER_BYTES
        break
      }
      keyCount++
      bytes += key.length * 2 + 16
      try {
        stack.push((value as Record<string, unknown>)[key])
      } catch {
        bytes += 64
      }
    }
  }

  if (stack.length > 0 || visited >= nodeLimit) {
    return MAX_SINGLE_EVENT_BUFFER_BYTES + 1
  }
  return Math.ceil(bytes)
}
