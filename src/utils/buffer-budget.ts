import { DEFAULT_MAX_MEMORY_MB } from '../constants/limits.js'

export interface BufferReclaimer {
  /** Lower rank is evicted first (1 = logs/metrics/events, 2 = requests/spans/traces/aggregator, 3 = errors/crons). */
  readonly priority: number
  /** Evict up to neededBytes of evictable items; return bytes actually freed. */
  reclaim(neededBytes: number): number
}

/**
 * Single byte budget shared across SDK telemetry queues and buffers
 * (TransportEventQueue routes, TraceAggregator span buffer, and bootstrap eventQueue).
 */
export class SharedBufferBudget {
  private totalBytes = 0
  private limitBytes: number
  private readonly reclaimers = new Set<BufferReclaimer>()
  private reclaiming = false

  constructor(limitBytes: number = DEFAULT_MAX_MEMORY_MB * 1024 * 1024) {
    this.limitBytes = Math.max(1, Math.floor(limitBytes))
  }

  get limit(): number {
    return this.limitBytes
  }

  get usedBytes(): number {
    return this.totalBytes
  }

  setLimitBytes(bytes: number): void {
    if (!Number.isFinite(bytes) || bytes <= 0) return
    this.limitBytes = Math.max(1, Math.floor(bytes))
  }

  charge(bytes: number): void {
    if (!Number.isFinite(bytes) || bytes <= 0) return
    this.totalBytes += bytes
  }

  release(bytes: number): void {
    if (!Number.isFinite(bytes) || bytes <= 0) return
    this.totalBytes = Math.max(0, this.totalBytes - bytes)
  }

  register(reclaimer: BufferReclaimer): () => void {
    this.reclaimers.add(reclaimer)
    return () => {
      this.reclaimers.delete(reclaimer)
    }
  }

  /**
   * Ensure `neededBytes` fits under `limitBytes`, evicting from registered
   * reclaimers whose priority rank is <= `maxEvictPriority` in ascending order.
   * Returns true if space is available afterwards.
   */
  ensureSpace(neededBytes: number, maxEvictPriority: number): boolean {
    if (this.totalBytes + neededBytes <= this.limitBytes) return true
    if (this.reclaiming || maxEvictPriority < 0) return false
    this.reclaiming = true
    try {
      const candidates: BufferReclaimer[] = []
      for (const reclaimer of this.reclaimers) {
        if (reclaimer.priority <= maxEvictPriority) candidates.push(reclaimer)
      }
      candidates.sort((a, b) => a.priority - b.priority)
      for (const candidate of candidates) {
        const deficit = this.totalBytes + neededBytes - this.limitBytes
        if (deficit <= 0) return true
        candidate.reclaim(deficit)
      }
      return this.totalBytes + neededBytes <= this.limitBytes
    } finally {
      this.reclaiming = false
    }
  }

  reset(): void {
    this.totalBytes = 0
    this.reclaimers.clear()
  }
}

export const sdkBufferBudget = new SharedBufferBudget()
