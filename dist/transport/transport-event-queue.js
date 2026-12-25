import { packForQueue, packedBytes, restoreEvent, snapshotBytes, snapshotEventForExit, snapshotJsonLength } from './wire-snapshot.js';
import { SharedBufferBudget } from '../utils/buffer-budget.js';
export const MAX_BUFFERED_BYTES_PER_ROUTE = 16 * 1024 * 1024;
const MAX_SINGLE_EVENT_BUFFER_BYTES = 1024 * 1024;
const EVENT_SIZE_ESTIMATE_NODE_LIMIT = 4_000;
const INITIAL_RING_CAP = 64;
/** O(1) amortized circular ring buffer that grows lazily up to maxCap. */
class InternalRing {
    maxCap;
    buf;
    head = 0;
    len = 0;
    cap;
    constructor(maxCap) {
        this.maxCap = maxCap;
        this.cap = Math.min(INITIAL_RING_CAP, Math.max(1, maxCap));
        this.buf = new Array(this.cap);
    }
    get length() {
        return this.len;
    }
    grow() {
        const nextCap = Math.min(this.maxCap, this.cap * 2);
        const nextBuf = new Array(nextCap);
        for (let i = 0; i < this.len; i++) {
            nextBuf[i] = this.buf[(this.head + i) % this.cap];
        }
        this.buf = nextBuf;
        this.head = 0;
        this.cap = nextCap;
    }
    pushBack(item) {
        if (this.len === this.cap && this.cap < this.maxCap)
            this.grow();
        const tail = (this.head + this.len) % this.cap;
        this.buf[tail] = item;
        this.len++;
    }
    pushFront(item) {
        if (this.len === this.cap && this.cap < this.maxCap)
            this.grow();
        this.head = (this.head - 1 + this.cap) % this.cap;
        this.buf[this.head] = item;
        this.len++;
    }
    popFront() {
        if (this.len === 0)
            return undefined;
        const item = this.buf[this.head];
        this.buf[this.head] = undefined;
        this.head = (this.head + 1) % this.cap;
        this.len--;
        return item;
    }
    peekFront() {
        return this.len === 0 ? undefined : this.buf[this.head];
    }
    clear() {
        this.cap = Math.min(INITIAL_RING_CAP, Math.max(1, this.maxCap));
        this.buf = new Array(this.cap);
        this.head = 0;
        this.len = 0;
    }
    values() {
        const events = [];
        for (let i = 0; i < this.len; i++)
            events.push(this.buf[(this.head + i) % this.cap].event);
        return events;
    }
}
/** Bounded O(1) dual-ring queue with backend-controlled critical capacity. */
export class TransportEventQueue {
    snapshot() {
        return [...this.criticalRing.values(), ...this.ordinaryRing.values()].map(snapshotEventForExit);
    }
    route;
    maxSize;
    priority;
    overflowStrategy;
    criticalReserve;
    capacity;
    criticalRing;
    ordinaryRing;
    nextTailSeq = 1;
    nextHeadSeq = 0;
    bufferedBytes = 0;
    bufferedWireBytes = 0;
    highWaterMark = 0;
    onDrop;
    budget;
    evictionRank;
    unregisterBudget;
    dropped = 0;
    constructor(options) {
        if (!Number.isInteger(options.maxSize) || options.maxSize < 1) {
            throw new RangeError('Transport queue maxSize must be a positive integer');
        }
        if (!Number.isInteger(options.criticalReserve) ||
            options.criticalReserve < 0 ||
            options.criticalReserve > options.maxSize) {
            throw new RangeError('Transport queue criticalReserve must be an integer within queue capacity');
        }
        this.route = options.route;
        this.maxSize = options.maxSize;
        this.priority = options.priority;
        this.onDrop = options.onDrop;
        this.overflowStrategy = options.overflowStrategy;
        this.capacity = options.maxSize;
        this.criticalReserve = options.criticalReserve;
        this.criticalRing = new InternalRing(this.capacity);
        this.ordinaryRing = new InternalRing(this.capacity);
        this.budget = options.budget ?? new SharedBufferBudget(MAX_BUFFERED_BYTES_PER_ROUTE);
        this.evictionRank = routeEvictionRank(options.route);
        this.unregisterBudget = this.budget.register({
            priority: this.evictionRank,
            reclaim: needed => this.reclaimOrdinary(needed),
        });
    }
    addBytes(bytes, wireBytes) {
        this.bufferedBytes += bytes;
        this.bufferedWireBytes += wireBytes;
        this.budget.charge(bytes);
    }
    removeBytes(bytes, wireBytes) {
        this.bufferedBytes = Math.max(0, this.bufferedBytes - bytes);
        this.bufferedWireBytes = Math.max(0, this.bufferedWireBytes - wireBytes);
        this.budget.release(bytes);
    }
    reclaimOrdinary(neededBytes) {
        let freed = 0;
        while (freed < neededBytes && this.ordinaryRing.length > 0) {
            const evicted = this.ordinaryRing.popFront();
            this.removeBytes(evicted.bytes, evicted.wireBytes);
            freed += evicted.bytes;
            this.notifyDrop(evicted.event);
        }
        return freed;
    }
    detachBudget() {
        this.clear();
        this.unregisterBudget();
    }
    enqueue(event) {
        event = packForQueue(event);
        const incomingCritical = isCritical(event);
        const eventBytes = estimateEventBytes(event);
        if (eventBytes > MAX_SINGLE_EVENT_BUFFER_BYTES) {
            this.notifyDrop(event, 'event_too_large');
            return false;
        }
        const wireBytes = estimateWireBytes(event);
        // Enforce the shared byte budget across all routes and buffers.
        // Under pressure, lower-priority ordinary traffic is evicted first;
        // critical rings are never evicted to make room for ordinary traffic.
        const maxEvictRank = incomingCritical
            ? 3
            : this.overflowStrategy === 'drop_oldest'
                ? this.evictionRank
                : this.evictionRank - 1;
        if (!this.budget.ensureSpace(eventBytes, maxEvictRank)) {
            this.notifyDrop(event);
            return false;
        }
        const ordinaryCount = this.ordinaryRing.length;
        const ordinaryCapacity = this.capacity - this.criticalReserve;
        const totalCount = this.criticalRing.length + ordinaryCount;
        // 1. Ordinary event hitting ordinary capacity limit (preserving criticalReserve)
        if (!incomingCritical && ordinaryCount >= ordinaryCapacity) {
            if (this.overflowStrategy === 'drop_oldest' && ordinaryCapacity > 0 && ordinaryCount > 0) {
                const evicted = this.ordinaryRing.popFront();
                this.removeBytes(evicted.bytes, evicted.wireBytes);
                this.ordinaryRing.pushBack({ event, seq: this.nextTailSeq++, bytes: eventBytes, wireBytes });
                this.addBytes(eventBytes, wireBytes);
                this.notifyDrop(evicted.event);
                return true;
            }
            this.notifyDrop(event);
            return false;
        }
        // 2. Total queue at full capacity
        if (totalCount >= this.capacity) {
            if ((incomingCritical || this.overflowStrategy === 'drop_oldest') && ordinaryCount > 0) {
                const evicted = this.ordinaryRing.popFront();
                this.removeBytes(evicted.bytes, evicted.wireBytes);
                if (incomingCritical) {
                    this.criticalRing.pushBack({ event, seq: this.nextTailSeq++, bytes: eventBytes, wireBytes });
                }
                else {
                    this.ordinaryRing.pushBack({ event, seq: this.nextTailSeq++, bytes: eventBytes, wireBytes });
                }
                this.addBytes(eventBytes, wireBytes);
                this.notifyDrop(evicted.event);
                return true;
            }
            this.notifyDrop(event);
            return false;
        }
        // 3. Normal O(1) append
        if (incomingCritical) {
            this.criticalRing.pushBack({ event, seq: this.nextTailSeq++, bytes: eventBytes, wireBytes });
        }
        else {
            this.ordinaryRing.pushBack({ event, seq: this.nextTailSeq++, bytes: eventBytes, wireBytes });
        }
        this.addBytes(eventBytes, wireBytes);
        const newSize = this.criticalRing.length + this.ordinaryRing.length;
        if (newSize > this.highWaterMark)
            this.highWaterMark = newSize;
        return true;
    }
    /** Internal wire path. Use drain() when returning events to other consumers. */
    drainForSend(maxEvents) {
        return this.drain(maxEvents, true);
    }
    /** Internal wire path capped by both event count and estimated buffered bytes. */
    drainForSendByBytes(maxEvents, maxBytes) {
        const totalCount = this.criticalRing.length + this.ordinaryRing.length;
        const limit = Math.min(maxEvents, totalCount);
        if (limit <= 0)
            return [];
        const events = [];
        let usedBytes = 0;
        for (let i = 0; i < limit; i++) {
            const crit = this.criticalRing.peekFront();
            const ord = this.ordinaryRing.peekFront();
            const takeCrit = Boolean(crit && (!ord || crit.seq < ord.seq));
            const next = takeCrit ? crit : ord;
            if (events.length > 0 && usedBytes + next.wireBytes > maxBytes)
                break;
            const item = takeCrit ? this.criticalRing.popFront() : this.ordinaryRing.popFront();
            events.push(item.event);
            this.removeBytes(item.bytes, item.wireBytes);
            usedBytes += item.wireBytes;
        }
        return events;
    }
    getBufferedBytes() {
        return this.bufferedBytes;
    }
    getBufferedWireBytes() {
        return this.bufferedWireBytes;
    }
    hasCritical() {
        return this.criticalRing.length > 0;
    }
    getHighWaterMark() {
        return this.highWaterMark;
    }
    drain(maxEvents, forSend = false) {
        const totalCount = this.criticalRing.length + this.ordinaryRing.length;
        const amount = Math.min(maxEvents, totalCount);
        if (amount <= 0)
            return [];
        const events = new Array(amount);
        for (let i = 0; i < amount; i++) {
            const crit = this.criticalRing.peekFront();
            const ord = this.ordinaryRing.peekFront();
            if (crit && (!ord || crit.seq < ord.seq)) {
                const item = this.criticalRing.popFront();
                events[i] = item.event;
                this.removeBytes(item.bytes, item.wireBytes);
            }
            else {
                const item = this.ordinaryRing.popFront();
                events[i] = item.event;
                this.removeBytes(item.bytes, item.wireBytes);
            }
        }
        if (!forSend)
            for (const event of events)
                restoreEvent(event);
        return events;
    }
    /**
     * Requeue failed events at the front while preserving critical reserve.
     * Strict O(k) time with zero full-buffer allocations or array shifts.
     */
    requeueFront(events) {
        if (!events || events.length === 0)
            return;
        const ordinaryCapacity = this.capacity - this.criticalReserve;
        for (let index = events.length - 1; index >= 0; index--) {
            const event = events[index];
            if (!event)
                continue;
            const bytes = estimateEventBytes(event);
            if (bytes > MAX_SINGLE_EVENT_BUFFER_BYTES) {
                this.notifyDrop(event, 'event_too_large');
                continue;
            }
            const wireBytes = estimateWireBytes(event);
            const critical = isCritical(event);
            const maxEvictRank = critical ? 3 : this.evictionRank - 1;
            const totalCount = this.criticalRing.length + this.ordinaryRing.length;
            if (!critical) {
                if (this.ordinaryRing.length >= ordinaryCapacity ||
                    totalCount >= this.capacity ||
                    !this.budget.ensureSpace(bytes, maxEvictRank)) {
                    this.notifyDrop(event);
                    continue;
                }
                this.ordinaryRing.pushFront({ event, seq: this.nextHeadSeq--, bytes, wireBytes });
                this.addBytes(bytes, wireBytes);
            }
            else {
                if (totalCount >= this.capacity) {
                    if (this.ordinaryRing.length > 0) {
                        const evicted = this.ordinaryRing.popFront();
                        this.removeBytes(evicted.bytes, evicted.wireBytes);
                        this.notifyDrop(evicted.event);
                        if (!this.budget.ensureSpace(bytes, maxEvictRank)) {
                            this.notifyDrop(event);
                            continue;
                        }
                        this.criticalRing.pushFront({ event, seq: this.nextHeadSeq--, bytes, wireBytes });
                        this.addBytes(bytes, wireBytes);
                    }
                    else {
                        this.notifyDrop(event);
                    }
                }
                else if (!this.budget.ensureSpace(bytes, maxEvictRank)) {
                    this.notifyDrop(event);
                }
                else {
                    this.criticalRing.pushFront({ event, seq: this.nextHeadSeq--, bytes, wireBytes });
                    this.addBytes(bytes, wireBytes);
                }
            }
            const newSize = this.criticalRing.length + this.ordinaryRing.length;
            if (newSize > this.highWaterMark)
                this.highWaterMark = newSize;
        }
    }
    notifyDrop(event, reason = 'queue_full') {
        this.dropped++;
        try {
            this.onDrop?.({
                route: this.route,
                reason,
                count: 1,
                eventType: event.type,
                eventId: event.eventId,
                critical: isCritical(event),
            });
        }
        catch { /* A diagnostic callback must not interrupt ring accounting. */ }
    }
    getSize() {
        return this.criticalRing.length + this.ordinaryRing.length;
    }
    size() {
        return this.criticalRing.length + this.ordinaryRing.length;
    }
    isEmpty() {
        return this.size() === 0;
    }
    clear() {
        if (this.bufferedBytes > 0)
            this.budget.release(this.bufferedBytes);
        this.criticalRing.clear();
        this.ordinaryRing.clear();
        this.nextTailSeq = 1;
        this.nextHeadSeq = 0;
        this.bufferedBytes = 0;
        this.bufferedWireBytes = 0;
        this.highWaterMark = 0;
    }
    droppedCount() {
        return this.dropped;
    }
}
export function routeEvictionRank(route) {
    if (route === 'errors' || route === 'crons')
        return 3;
    if (route === 'requests' || route === 'spans' || route === 'traces')
        return 2;
    return 1;
}
function isCritical(event) {
    if (event.type === 'error') {
        return event.severity === 'fatal' || event.classification?.fatal === true;
    }
    if (event.type === 'log')
        return event.level === 'fatal';
    return event.type === 'cron_checkin' && event.status === 'error';
}
export function estimateWireBytes(event) {
    const jsonLen = snapshotJsonLength(event);
    if (jsonLen > 0)
        return jsonLen + 1;
    const nodeLimit = event.type === 'trace' ? 50_000 : EVENT_SIZE_ESTIMATE_NODE_LIMIT;
    const stack = [event];
    const seen = new WeakSet();
    let bytes = 2;
    let visited = 0;
    while (stack.length > 0 && visited < nodeLimit && bytes <= MAX_SINGLE_EVENT_BUFFER_BYTES) {
        const value = stack.pop();
        visited++;
        if (typeof value === 'string') {
            bytes += value.length + 3;
            continue;
        }
        if (typeof value === 'number') {
            bytes += 12;
            continue;
        }
        if (typeof value === 'boolean') {
            bytes += 6;
            continue;
        }
        if (typeof value !== 'object' || value === null) {
            bytes += 5;
            continue;
        }
        if (seen.has(value))
            continue;
        seen.add(value);
        if (Array.isArray(value)) {
            bytes += 2;
            const limit = Math.min(value.length, event.type === 'trace' ? 10_000 : 1_000);
            for (let i = 0; i < limit; i++)
                stack.push(value[i]);
            if (value.length > limit)
                bytes += (value.length - limit) * 8;
            continue;
        }
        bytes += 2;
        let keyCount = 0;
        for (const key in value) {
            if (!Object.prototype.hasOwnProperty.call(value, key))
                continue;
            if (keyCount >= 500) {
                bytes += key.length + 12;
                continue;
            }
            keyCount++;
            bytes += key.length + 4;
            try {
                stack.push(value[key]);
            }
            catch {
                bytes += 16;
            }
        }
    }
    return Math.ceil(bytes);
}
/** Conservative, traversal-bounded estimate used only for retained queue memory. */
export function estimateEventBytes(event) {
    try {
        return packedBytes(event) || measureEvent(event);
    }
    catch {
        return MAX_SINGLE_EVENT_BUFFER_BYTES + 1;
    }
}
function measureEvent(event) {
    const nodeLimit = event.type === 'trace' ? 50_000 : EVENT_SIZE_ESTIMATE_NODE_LIMIT;
    const stack = [event];
    const seen = new WeakSet();
    let bytes = 64 + snapshotBytes(event);
    let visited = 0;
    while (stack.length > 0 && visited < nodeLimit && bytes <= MAX_SINGLE_EVENT_BUFFER_BYTES) {
        const value = stack.pop();
        visited++;
        bytes += 32;
        if (typeof value === 'string') {
            bytes += value.length * 2;
            continue;
        }
        if (typeof value === 'number') {
            bytes += 16;
            continue;
        }
        if (typeof value === 'boolean') {
            bytes += 8;
            continue;
        }
        if (typeof value !== 'object' || value === null)
            continue;
        if (seen.has(value))
            continue;
        seen.add(value);
        // A small view can keep its entire backing allocation alive.
        if (ArrayBuffer.isView(value)) {
            bytes += value.buffer.byteLength;
            continue;
        }
        if (value instanceof ArrayBuffer || value instanceof SharedArrayBuffer) {
            bytes += value.byteLength;
            continue;
        }
        if (Array.isArray(value)) {
            const limit = Math.min(value.length, event.type === 'trace' ? 10_000 : 1_000);
            bytes += 24 + value.length * 8;
            for (let index = 0; index < limit; index++)
                stack.push(value[index]);
            continue;
        }
        let keyCount = 0;
        for (const key in value) {
            if (!Object.prototype.hasOwnProperty.call(value, key))
                continue;
            if (keyCount >= 500) {
                bytes += key.length * 2 + 16;
                continue;
            }
            keyCount++;
            bytes += key.length * 2 + 16;
            try {
                stack.push(value[key]);
            }
            catch {
                bytes += 64;
            }
        }
    }
    if (bytes > MAX_SINGLE_EVENT_BUFFER_BYTES) {
        return MAX_SINGLE_EVENT_BUFFER_BYTES + 1;
    }
    return Math.ceil(bytes);
}
