/**
 * Enterprise Priority Event Queue — 3-tier priority with adaptive shedding.
 *
 * Priority tiers:
 *   - critical (40%): errors, crashes — never shed unless hard limit
 *   - high (40%): requests, spans — shed under critical pressure
 *   - normal (20%): metrics, messages, breadcrumbs — shed first
 *
 * Features:
 *   - Per-tier capacity limits with overflow protection
 *   - Retry queue with priority preservation
 *   - Shutdown safety — rejects new events when shutting down
 *   - Drain-to-disk for graceful shutdown
 *   - Dead letter tracking
 *   - Drop handler callbacks
 */

import type { Event } from '../types/event.js'
import { persistentStorage } from '../storage/persistent-storage.js'

export type EventPriority = 'critical' | 'high' | 'normal'

interface QueueTier {
    events: FifoQueue<Event>
    maxSize: number
    droppedCount: number
}

/** Growable circular FIFO: front drains and overflow shedding do not shift the remaining queue. */
class FifoQueue<T> {
    private items: Array<T | undefined> = []
    private head = 0
    private count = 0

    constructor(initial: readonly T[] = []) {
        for (const item of initial) this.push(item)
    }

    get length(): number {
        return this.count
    }

    push(item: T): void {
        this.ensureCapacity()
        const capacity = this.items.length
        this.items[(this.head + this.count) % capacity] = item
        this.count++
    }

    shift(): T | undefined {
        if (this.count === 0) return undefined
        const item = this.items[this.head]
        this.items[this.head] = undefined
        this.head = (this.head + 1) % this.items.length
        this.count--
        if (this.count === 0) {
            this.items = []
            this.head = 0
        } else if (this.head >= this.items.length / 2 && this.count <= this.items.length / 4) {
            this.items = this.toArray()
            this.head = 0
        }
        return item
    }

    splice(start: number, deleteCount: number): T[] {
        const length = this.count
        const normalizedStart = start < 0 ? Math.max(0, length + start) : Math.min(length, Math.floor(start))
        const normalizedCount = Math.min(Math.max(0, Math.floor(deleteCount)), length - normalizedStart)
        if (normalizedCount === 0) return []

        if (normalizedStart === 0) {
            const removed: T[] = []
            for (let index = 0; index < normalizedCount; index++) {
                const item = this.shift()
                if (item !== undefined) removed.push(item)
            }
            return removed
        }

        if (normalizedStart + normalizedCount === length) {
            const removed = new Array<T>(normalizedCount)
            for (let index = normalizedCount - 1; index >= 0; index--) {
                removed[index] = this.pop() as T
            }
            return removed
        }

        const values = this.toArray()
        const removed = values.splice(normalizedStart, normalizedCount)
        this.replace(values)
        return removed
    }

    filter(predicate: (item: T) => boolean): FifoQueue<T> {
        return new FifoQueue(this.toArray().filter(predicate))
    }

    toArray(): T[] {
        const result = new Array<T>(this.count)
        for (let index = 0; index < this.count; index++) {
            result[index] = this.items[(this.head + index) % this.items.length] as T
        }
        return result
    }

    clear(): void {
        this.items = []
        this.head = 0
        this.count = 0
    }

    private pop(): T | undefined {
        if (this.count === 0) return undefined
        const index = (this.head + this.count - 1) % this.items.length
        const item = this.items[index]
        this.items[index] = undefined
        this.count--
        if (this.count === 0) {
            this.items = []
            this.head = 0
        }
        return item
    }

    private replace(values: readonly T[]): void {
        this.items = [...values]
        this.head = 0
        this.count = values.length
    }

    private ensureCapacity(): void {
        if (this.count < this.items.length) return
        const capacity = Math.max(4, this.items.length * 2, this.count + 1)
        const next = new Array<T | undefined>(capacity)
        for (let i = 0; i < this.count; i++) next[i] = this.items[(this.head + i) % this.items.length]
        this.items = next
        this.head = 0
    }
}

export interface QueueStats {
    readonly totalSize: number
    readonly criticalSize: number
    readonly highSize: number
    readonly normalSize: number
    readonly retrySize: number
    readonly droppedCount: number
    readonly deadLetterCount: number
    readonly isShuttingDown: boolean
}

export class EventQueue {
    private tiers: Record<EventPriority, QueueTier>
    private retryQueue = new FifoQueue<Event>()
    private maxSize: number
    private deadLetterCount = 0
    private shuttingDown = false
    private dropHandler: ((info: { reason: string; count: number }) => void) | null = null

    constructor(maxSize = 1000) {
        if (!Number.isInteger(maxSize) || maxSize < 1) throw new RangeError('Invalid queue capacity')
        this.maxSize = maxSize
        this.tiers = {
            critical: { events: new FifoQueue<Event>(), maxSize: Math.max(1, Math.floor(maxSize * 0.4)), droppedCount: 0 },
            high: { events: new FifoQueue<Event>(), maxSize: Math.max(1, Math.floor(maxSize * 0.4)), droppedCount: 0 },
            normal: { events: new FifoQueue<Event>(), maxSize: Math.max(1, maxSize - 2 * Math.floor(maxSize * 0.4)), droppedCount: 0 },
        }
    }

    configure(maxSize: number) {
        if (!Number.isInteger(maxSize) || maxSize < 1) {
            throw new RangeError('Bootstrap queue maxSize must be a positive integer')
        }
        this.maxSize = maxSize
        this.tiers.critical.maxSize = Math.max(1, Math.floor(this.maxSize * 0.4))
        this.tiers.high.maxSize = Math.max(1, Math.floor(this.maxSize * 0.4))
        this.tiers.normal.maxSize = Math.max(1, this.maxSize - this.tiers.critical.maxSize - this.tiers.high.maxSize)

        // Trim any tier that now exceeds its new limit
        for (const priority of ['normal', 'high', 'critical'] as const) {
            const tier = this.tiers[priority]
            if (tier.events.length > tier.maxSize) {
                const overflow = tier.events.length - tier.maxSize
                tier.events.splice(0, overflow)
                tier.droppedCount += overflow
            }
        }
        this.trimRetries()
        // Tiny capacities still allow each tier to accept the first event.
        while (this.size() > this.maxSize) {
            if (!this.shedLowerPriority('normal') && !this.shedLowerPriority('high')) break
        }
    }

    /**
     * Add an event to the queue. Priority auto-detected from event type.
     * Returns false if the event was dropped.
     */
    add(event: Event, priority?: EventPriority): boolean {
        if (this.shuttingDown) {
            this.notifyDrop('shutdown_rejected', 1)
            return false
        }

        const p = priority ?? getPriority(event)
        const tier = this.tiers[p]

        if (tier.events.length >= tier.maxSize || this.size() >= this.maxSize) {
            // Try to make room by shedding lower-priority events
            if (p === 'critical' && this.shedLowerPriority('high')) {
                // Made room by shedding — continue
            } else if (p === 'high' && this.shedLowerPriority('normal')) {
                // Made room by shedding normal
            } else {
                tier.droppedCount += 1
                this.notifyDrop('queue_full', 1)
                return false
            }
        }

        if (this.size() >= this.maxSize) {
            tier.droppedCount += 1
            this.notifyDrop('queue_full', 1)
            return false
        }

        tier.events.push(event)
        return true
    }

    addRetry(event: Event): boolean {
        if (this.shuttingDown || this.retryQueue.length >= Math.floor(this.maxSize / 2)) {
            this.notifyDrop(this.shuttingDown ? 'shutdown_rejected' : 'retry_queue_full', 1)
            return false
        }
        if (this.size() >= this.maxSize && !this.shedLowerPriority('normal')) {
            this.notifyDrop('queue_full', 1)
            return false
        }
        this.retryQueue.push(event)
        return true
    }

    /**
     * Drain events for a batch. Retry queue has highest priority,
     * then critical, high, normal.
     */
    drain(batchSize: number): Event[] {
        const result: Event[] = []
        let remaining = batchSize

        // Retry first
        if (this.retryQueue.length > 0 && remaining > 0) {
            const batch = this.retryQueue.splice(0, remaining)
            for (const event of batch) result.push(event)
            remaining -= batch.length
        }

        // Then by priority: critical > high > normal
        for (const priority of ['critical', 'high', 'normal'] as const) {
            if (remaining <= 0) break
            const tier = this.tiers[priority]
            if (tier.events.length > 0) {
                const batch = tier.events.splice(0, remaining)
                for (const event of batch) result.push(event)
                remaining -= batch.length
            }
        }

        return result
    }

    drainAll(): Event[] {
        return this.drain(this.size())
    }

    getSize(): number {
        return (
            this.retryQueue.length +
            this.tiers.critical.events.length +
            this.tiers.high.events.length +
            this.tiers.normal.events.length
        )
    }

    size(): number {
        return (
            this.retryQueue.length +
            this.tiers.critical.events.length +
            this.tiers.high.events.length +
            this.tiers.normal.events.length
        )
    }

    isEmpty(): boolean {
        return this.size() === 0
    }

    getDroppedCount(): number {
        return (
            this.tiers.critical.droppedCount +
            this.tiers.high.droppedCount +
            this.tiers.normal.droppedCount
        )
    }

    getDeadLetterCount(): number {
        return this.deadLetterCount
    }

    drop(count: number) {
        const normalizedCount = Math.max(0, Math.floor(count))
        this.deadLetterCount += normalizedCount
        this.notifyDrop('dead_letter', normalizedCount)
    }

    filter(predicate: (event: Event) => boolean) {
        const beforeSize = this.size()

        this.retryQueue = this.retryQueue.filter(predicate)
        for (const priority of ['critical', 'high', 'normal'] as const) {
            const tier = this.tiers[priority]
            const before = tier.events.length
            tier.events = tier.events.filter(predicate)
            tier.droppedCount += before - tier.events.length
        }

        const dropped = beforeSize - this.size()
        if (dropped > 0) {
            this.notifyDrop('filtered', dropped)
        }
    }

    snapshot(): Event[] {
        return [...this.retryQueue.toArray(), ...this.tiers.critical.events.toArray(),
            ...this.tiers.high.events.toArray(), ...this.tiers.normal.events.toArray()]
    }

    clear() {
        this.retryQueue.clear()
        for (const priority of ['critical', 'high', 'normal'] as const) {
            this.tiers[priority].events.clear()
            this.tiers[priority].droppedCount = 0
        }
    }

    onDrop(handler: ((info: { reason: string; count: number }) => void) | null) {
        this.dropHandler = handler
    }

    requeueFront(events: Event[]) {
        // O(n) prepend: the previous per-event unshift loop was O(n²) —
        // each unshift shifted every existing element. One concat does a
        // single allocation + copy instead. Undefined holes are dropped,
        // matching the old loop's guard.
        if (events.length > 0) {
            this.retryQueue = new FifoQueue([
                ...events.filter((event): event is Event => event !== undefined),
                ...this.retryQueue.toArray(),
            ])
        }

        this.trimRetries()
    }

    private trimRetries(): void {
        const available = this.maxSize - (this.size() - this.retryQueue.length)
        const maxRetry = Math.max(0, Math.min(available, Math.floor(this.maxSize / 2)))
        if (this.retryQueue.length > maxRetry) {
            const spilled = this.retryQueue.length - maxRetry
            const spilledEvents = this.retryQueue.splice(maxRetry, spilled)
            if (persistentStorage.isInitialized) {
                persistentStorage.persistBatch(spilledEvents)
            } else {
                this.notifyDrop('retry_queue_full', spilled)
            }
        }
    }

    /** Mark the queue as shutting down — rejects new events. */
    setShuttingDown(value: boolean): void {
        this.shuttingDown = value
    }

    isShuttingDown(): boolean {
        return this.shuttingDown
    }

    /** Persist all remaining events to storage for crash recovery. */
    async persistRemaining(persist: (event: Event) => void): Promise<void> {
        const all = this.drainAll()
        for (const event of all) {
            persist(event)
        }
    }

    getStats(): QueueStats {
        return {
            totalSize: this.size(),
            criticalSize: this.tiers.critical.events.length,
            highSize: this.tiers.high.events.length,
            normalSize: this.tiers.normal.events.length,
            retrySize: this.retryQueue.length,
            droppedCount: this.getDroppedCount(),
            deadLetterCount: this.deadLetterCount,
            isShuttingDown: this.shuttingDown,
        }
    }

    /** Get queue utilization as a ratio (0.0–1.0) for pressure monitoring. */
    getUtilization(): number {
        return this.maxSize > 0 ? this.size() / this.maxSize : 0
    }

    private shedLowerPriority(priority: EventPriority): boolean {
        const tier = this.tiers[priority]
        if (tier.events.length > 0) {
            tier.events.shift()
            tier.droppedCount += 1
            this.notifyDrop(`shed_${priority}`, 1)
            return true
        }
        // Try even lower
        if (priority === 'high') {
            return this.shedLowerPriority('normal')
        }
        return false
    }

    private notifyDrop(reason: string, count: number) {
        if (count <= 0) return
        try { this.dropHandler?.({ reason, count }) } catch { /* diagnostics are best effort */ }
    }
}

/**
 * Classify an event's priority based on its type.
 */
export function getPriority(event: Event | Record<string, unknown>): EventPriority {
    const type = (event as Record<string, unknown>).type
    switch (type) {
        case 'error':
            return 'critical'
        case 'request':
        case 'span':
            return 'high'
        case 'metric':
        case 'message':
        default:
            return 'normal'
    }
}

export const eventQueue = new EventQueue()
