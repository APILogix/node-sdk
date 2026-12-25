import { DEFAULT_MAX_MEMORY_MB } from '../constants/limits.js';
/**
 * Single byte budget shared across SDK telemetry queues and buffers
 * (TransportEventQueue routes, TraceAggregator span buffer, and bootstrap eventQueue).
 */
export class SharedBufferBudget {
    totalBytes = 0;
    limitBytes;
    reclaimers = new Set();
    reclaiming = false;
    constructor(limitBytes = DEFAULT_MAX_MEMORY_MB * 1024 * 1024) {
        this.limitBytes = Math.max(1, Math.floor(limitBytes));
    }
    get limit() {
        return this.limitBytes;
    }
    get usedBytes() {
        return this.totalBytes;
    }
    setLimitBytes(bytes) {
        if (!Number.isFinite(bytes) || bytes <= 0)
            return;
        this.limitBytes = Math.max(1, Math.floor(bytes));
    }
    charge(bytes) {
        if (!Number.isFinite(bytes) || bytes <= 0)
            return;
        this.totalBytes += bytes;
    }
    release(bytes) {
        if (!Number.isFinite(bytes) || bytes <= 0)
            return;
        this.totalBytes = Math.max(0, this.totalBytes - bytes);
    }
    register(reclaimer) {
        this.reclaimers.add(reclaimer);
        return () => {
            this.reclaimers.delete(reclaimer);
        };
    }
    /**
     * Ensure `neededBytes` fits under `limitBytes`, evicting from registered
     * reclaimers whose priority rank is <= `maxEvictPriority` in ascending order.
     * Returns true if space is available afterwards.
     */
    ensureSpace(neededBytes, maxEvictPriority) {
        if (this.totalBytes + neededBytes <= this.limitBytes)
            return true;
        if (this.reclaiming || maxEvictPriority < 0)
            return false;
        this.reclaiming = true;
        try {
            const candidates = [];
            for (const reclaimer of this.reclaimers) {
                if (reclaimer.priority <= maxEvictPriority)
                    candidates.push(reclaimer);
            }
            candidates.sort((a, b) => a.priority - b.priority);
            for (const candidate of candidates) {
                const deficit = this.totalBytes + neededBytes - this.limitBytes;
                if (deficit <= 0)
                    return true;
                candidate.reclaim(deficit);
            }
            return this.totalBytes + neededBytes <= this.limitBytes;
        }
        finally {
            this.reclaiming = false;
        }
    }
    reset() {
        this.totalBytes = 0;
        this.reclaimers.clear();
    }
}
export const sdkBufferBudget = new SharedBufferBudget();
