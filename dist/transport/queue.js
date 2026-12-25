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
import { persistentStorage } from '../storage/persistent-storage.js';
import { sdkBufferBudget } from '../utils/buffer-budget.js';
/** Growable circular FIFO: front drains and overflow shedding do not shift the remaining queue. */
class FifoQueue {
    items = [];
    head = 0;
    count = 0;
    constructor(initial = []) {
        for (const item of initial)
            this.push(item);
    }
    get length() {
        return this.count;
    }
    push(item) {
        this.ensureCapacity();
        const capacity = this.items.length;
        this.items[(this.head + this.count) % capacity] = item;
        this.count++;
    }
    shift() {
        if (this.count === 0)
            return undefined;
        const item = this.items[this.head];
        this.items[this.head] = undefined;
        this.head = (this.head + 1) % this.items.length;
        this.count--;
        if (this.count === 0) {
            this.items = [];
            this.head = 0;
        }
        else if (this.head >= this.items.length / 2 && this.count <= this.items.length / 4) {
            this.items = this.toArray();
            this.head = 0;
        }
        return item;
    }
    splice(start, deleteCount) {
        const length = this.count;
        const normalizedStart = start < 0 ? Math.max(0, length + start) : Math.min(length, Math.floor(start));
        const normalizedCount = Math.min(Math.max(0, Math.floor(deleteCount)), length - normalizedStart);
        if (normalizedCount === 0)
            return [];
        if (normalizedStart === 0) {
            const removed = [];
            for (let index = 0; index < normalizedCount; index++) {
                const item = this.shift();
                if (item !== undefined)
                    removed.push(item);
            }
            return removed;
        }
        if (normalizedStart + normalizedCount === length) {
            const removed = new Array(normalizedCount);
            for (let index = normalizedCount - 1; index >= 0; index--) {
                removed[index] = this.pop();
            }
            return removed;
        }
        const values = this.toArray();
        const removed = values.splice(normalizedStart, normalizedCount);
        this.replace(values);
        return removed;
    }
    filter(predicate) {
        return new FifoQueue(this.toArray().filter(predicate));
    }
    toArray() {
        const result = new Array(this.count);
        for (let index = 0; index < this.count; index++) {
            result[index] = this.items[(this.head + index) % this.items.length];
        }
        return result;
    }
    clear() {
        this.items = [];
        this.head = 0;
        this.count = 0;
    }
    pop() {
        if (this.count === 0)
            return undefined;
        const index = (this.head + this.count - 1) % this.items.length;
        const item = this.items[index];
        this.items[index] = undefined;
        this.count--;
        if (this.count === 0) {
            this.items = [];
            this.head = 0;
        }
        return item;
    }
    replace(values) {
        this.items = [...values];
        this.head = 0;
        this.count = values.length;
    }
    ensureCapacity() {
        if (this.count < this.items.length)
            return;
        const capacity = Math.max(4, this.items.length * 2, this.count + 1);
        const next = new Array(capacity);
        for (let i = 0; i < this.count; i++)
            next[i] = this.items[(this.head + i) % this.items.length];
        this.items = next;
        this.head = 0;
    }
}
export class EventQueue {
    tiers;
    retryQueue = new FifoQueue();
    maxSize;
    deadLetterCount = 0;
    shuttingDown = false;
    dropHandler = null;
    bufferedBytes = 0;
    itemBytes = new WeakMap();
    constructor(maxSize = 1000) {
        if (!Number.isInteger(maxSize) || maxSize < 1)
            throw new RangeError('Invalid queue capacity');
        this.maxSize = maxSize;
        this.tiers = {
            critical: { events: new FifoQueue(), maxSize: Math.max(1, Math.floor(maxSize * 0.4)), droppedCount: 0 },
            high: { events: new FifoQueue(), maxSize: Math.max(1, Math.floor(maxSize * 0.4)), droppedCount: 0 },
            normal: { events: new FifoQueue(), maxSize: Math.max(1, maxSize - 2 * Math.floor(maxSize * 0.4)), droppedCount: 0 },
        };
        sdkBufferBudget.register({
            priority: 1,
            reclaim: needed => this.reclaimNormalOrHigh(needed),
        });
    }
    measureQueueEvent(event) {
        const cached = this.itemBytes.get(event);
        if (cached !== undefined)
            return cached;
        let bytes = 256;
        try {
            const raw = JSON.stringify(event);
            if (raw)
                bytes = Math.max(64, raw.length * 2);
        }
        catch {
            bytes = 1024;
        }
        this.itemBytes.set(event, bytes);
        return bytes;
    }
    chargeEvent(event) {
        const bytes = this.measureQueueEvent(event);
        this.bufferedBytes += bytes;
        sdkBufferBudget.charge(bytes);
    }
    releaseEvent(event) {
        const bytes = this.measureQueueEvent(event);
        this.bufferedBytes = Math.max(0, this.bufferedBytes - bytes);
        sdkBufferBudget.release(bytes);
    }
    releaseEvents(events) {
        for (const event of events)
            this.releaseEvent(event);
    }
    reclaimNormalOrHigh(neededBytes) {
        let freed = 0;
        for (const priority of ['normal', 'high']) {
            const tier = this.tiers[priority];
            while (freed < neededBytes && tier.events.length > 0) {
                const evicted = tier.events.shift();
                if (!evicted)
                    break;
                const bytes = this.measureQueueEvent(evicted);
                this.releaseEvent(evicted);
                tier.droppedCount += 1;
                freed += bytes;
                this.notifyDrop(`shed_${priority}`, 1);
            }
        }
        return freed;
    }
    getBufferedBytes() {
        return this.bufferedBytes;
    }
    configure(maxSize) {
        if (!Number.isInteger(maxSize) || maxSize < 1) {
            throw new RangeError('Bootstrap queue maxSize must be a positive integer');
        }
        this.maxSize = maxSize;
        this.tiers.critical.maxSize = Math.max(1, Math.floor(this.maxSize * 0.4));
        this.tiers.high.maxSize = Math.max(1, Math.floor(this.maxSize * 0.4));
        this.tiers.normal.maxSize = Math.max(1, this.maxSize - this.tiers.critical.maxSize - this.tiers.high.maxSize);
        // Trim any tier that now exceeds its new limit
        for (const priority of ['normal', 'high', 'critical']) {
            const tier = this.tiers[priority];
            if (tier.events.length > tier.maxSize) {
                const overflow = tier.events.length - tier.maxSize;
                const removed = tier.events.splice(0, overflow);
                this.releaseEvents(removed);
                tier.droppedCount += overflow;
            }
        }
        this.trimRetries();
        // Tiny capacities still allow each tier to accept the first event.
        while (this.size() > this.maxSize) {
            if (!this.shedLowerPriority('normal') && !this.shedLowerPriority('high'))
                break;
        }
    }
    /**
     * Add an event to the queue. Priority auto-detected from event type.
     * Returns false if the event was dropped.
     */
    add(event, priority) {
        if (this.shuttingDown) {
            this.notifyDrop('shutdown_rejected', 1);
            return false;
        }
        const p = priority ?? getPriority(event);
        const tier = this.tiers[p];
        if (tier.events.length >= tier.maxSize || this.size() >= this.maxSize) {
            // Try to make room by shedding lower-priority events
            if (p === 'critical' && this.shedLowerPriority('high')) {
                // Made room by shedding — continue
            }
            else if (p === 'high' && this.shedLowerPriority('normal')) {
                // Made room by shedding normal
            }
            else {
                tier.droppedCount += 1;
                this.notifyDrop('queue_full', 1);
                return false;
            }
        }
        if (this.size() >= this.maxSize) {
            tier.droppedCount += 1;
            this.notifyDrop('queue_full', 1);
            return false;
        }
        const bytes = this.measureQueueEvent(event);
        const maxEvictRank = p === 'critical' ? 3 : p === 'high' ? 2 : 1;
        if (!sdkBufferBudget.ensureSpace(bytes, maxEvictRank)) {
            tier.droppedCount += 1;
            this.notifyDrop('queue_full', 1);
            return false;
        }
        tier.events.push(event);
        this.chargeEvent(event);
        return true;
    }
    addRetry(event) {
        if (this.shuttingDown || this.retryQueue.length >= Math.floor(this.maxSize / 2)) {
            this.notifyDrop(this.shuttingDown ? 'shutdown_rejected' : 'retry_queue_full', 1);
            return false;
        }
        if (this.size() >= this.maxSize && !this.shedLowerPriority('normal')) {
            this.notifyDrop('queue_full', 1);
            return false;
        }
        const bytes = this.measureQueueEvent(event);
        if (!sdkBufferBudget.ensureSpace(bytes, 3)) {
            this.notifyDrop('queue_full', 1);
            return false;
        }
        this.retryQueue.push(event);
        this.chargeEvent(event);
        return true;
    }
    /**
     * Drain events for a batch. Retry queue has highest priority,
     * then critical, high, normal.
     */
    drain(batchSize) {
        const result = [];
        let remaining = batchSize;
        // Retry first
        if (this.retryQueue.length > 0 && remaining > 0) {
            const batch = this.retryQueue.splice(0, remaining);
            this.releaseEvents(batch);
            for (const event of batch)
                result.push(event);
            remaining -= batch.length;
        }
        // Then by priority: critical > high > normal
        for (const priority of ['critical', 'high', 'normal']) {
            if (remaining <= 0)
                break;
            const tier = this.tiers[priority];
            if (tier.events.length > 0) {
                const batch = tier.events.splice(0, remaining);
                this.releaseEvents(batch);
                for (const event of batch)
                    result.push(event);
                remaining -= batch.length;
            }
        }
        return result;
    }
    drainAll() {
        return this.drain(this.size());
    }
    getSize() {
        return (this.retryQueue.length +
            this.tiers.critical.events.length +
            this.tiers.high.events.length +
            this.tiers.normal.events.length);
    }
    size() {
        return (this.retryQueue.length +
            this.tiers.critical.events.length +
            this.tiers.high.events.length +
            this.tiers.normal.events.length);
    }
    isEmpty() {
        return this.size() === 0;
    }
    getDroppedCount() {
        return (this.tiers.critical.droppedCount +
            this.tiers.high.droppedCount +
            this.tiers.normal.droppedCount);
    }
    getDeadLetterCount() {
        return this.deadLetterCount;
    }
    drop(count) {
        const normalizedCount = Math.max(0, Math.floor(count));
        this.deadLetterCount += normalizedCount;
        this.notifyDrop('dead_letter', normalizedCount);
    }
    filter(predicate) {
        const beforeSize = this.size();
        this.retryQueue = this.retryQueue.filter(event => {
            const keep = predicate(event);
            if (!keep)
                this.releaseEvent(event);
            return keep;
        });
        for (const priority of ['critical', 'high', 'normal']) {
            const tier = this.tiers[priority];
            const before = tier.events.length;
            tier.events = tier.events.filter(event => {
                const keep = predicate(event);
                if (!keep)
                    this.releaseEvent(event);
                return keep;
            });
            tier.droppedCount += before - tier.events.length;
        }
        const dropped = beforeSize - this.size();
        if (dropped > 0) {
            this.notifyDrop('filtered', dropped);
        }
    }
    snapshot() {
        return [...this.retryQueue.toArray(), ...this.tiers.critical.events.toArray(),
            ...this.tiers.high.events.toArray(), ...this.tiers.normal.events.toArray()];
    }
    clear() {
        if (this.bufferedBytes > 0) {
            sdkBufferBudget.release(this.bufferedBytes);
            this.bufferedBytes = 0;
        }
        this.retryQueue.clear();
        for (const priority of ['critical', 'high', 'normal']) {
            this.tiers[priority].events.clear();
            this.tiers[priority].droppedCount = 0;
        }
    }
    onDrop(handler) {
        this.dropHandler = handler;
    }
    requeueFront(events) {
        if (events.length > 0) {
            const valid = events.filter((event) => event !== undefined);
            for (const event of valid)
                this.chargeEvent(event);
            this.retryQueue = new FifoQueue([
                ...valid,
                ...this.retryQueue.toArray(),
            ]);
        }
        this.trimRetries();
    }
    trimRetries() {
        const available = this.maxSize - (this.size() - this.retryQueue.length);
        const maxRetry = Math.max(0, Math.min(available, Math.floor(this.maxSize / 2)));
        if (this.retryQueue.length > maxRetry) {
            const spilled = this.retryQueue.length - maxRetry;
            const spilledEvents = this.retryQueue.splice(maxRetry, spilled);
            this.releaseEvents(spilledEvents);
            if (persistentStorage.isInitialized) {
                persistentStorage.persistBatch(spilledEvents);
            }
            else {
                this.notifyDrop('retry_queue_full', spilled);
            }
        }
    }
    /** Mark the queue as shutting down — rejects new events. */
    setShuttingDown(value) {
        this.shuttingDown = value;
    }
    isShuttingDown() {
        return this.shuttingDown;
    }
    /** Persist all remaining events to storage for crash recovery. */
    async persistRemaining(persist) {
        const all = this.drainAll();
        for (const event of all) {
            persist(event);
        }
    }
    getStats() {
        return {
            totalSize: this.size(),
            criticalSize: this.tiers.critical.events.length,
            highSize: this.tiers.high.events.length,
            normalSize: this.tiers.normal.events.length,
            retrySize: this.retryQueue.length,
            droppedCount: this.getDroppedCount(),
            deadLetterCount: this.deadLetterCount,
            isShuttingDown: this.shuttingDown,
        };
    }
    /** Get queue utilization as a ratio (0.0–1.0) for pressure monitoring. */
    getUtilization() {
        return this.maxSize > 0 ? this.size() / this.maxSize : 0;
    }
    shedLowerPriority(priority) {
        const tier = this.tiers[priority];
        if (tier.events.length > 0) {
            const removed = tier.events.shift();
            if (removed)
                this.releaseEvent(removed);
            tier.droppedCount += 1;
            this.notifyDrop(`shed_${priority}`, 1);
            return true;
        }
        // Try even lower
        if (priority === 'high') {
            return this.shedLowerPriority('normal');
        }
        return false;
    }
    notifyDrop(reason, count) {
        if (count <= 0)
            return;
        try {
            this.dropHandler?.({ reason, count });
        }
        catch { /* diagnostics are best effort */ }
    }
}
/**
 * Classify an event's priority based on its type.
 */
export function getPriority(event) {
    const type = event.type;
    switch (type) {
        case 'error':
            return 'critical';
        case 'request':
        case 'span':
            return 'high';
        case 'metric':
        case 'message':
        default:
            return 'normal';
    }
}
export const eventQueue = new EventQueue();
