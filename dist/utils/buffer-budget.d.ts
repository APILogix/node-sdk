export interface BufferReclaimer {
    /** Lower rank is evicted first (1 = logs/metrics/events, 2 = requests/spans/traces/aggregator, 3 = errors/crons). */
    readonly priority: number;
    /** Evict up to neededBytes of evictable items; return bytes actually freed. */
    reclaim(neededBytes: number): number;
}
/**
 * Single byte budget shared across SDK telemetry queues and buffers
 * (TransportEventQueue routes, TraceAggregator span buffer, and bootstrap eventQueue).
 */
export declare class SharedBufferBudget {
    private totalBytes;
    private limitBytes;
    private readonly reclaimers;
    private reclaiming;
    constructor(limitBytes?: number);
    get limit(): number;
    get usedBytes(): number;
    setLimitBytes(bytes: number): void;
    charge(bytes: number): void;
    release(bytes: number): void;
    register(reclaimer: BufferReclaimer): () => void;
    /**
     * Ensure `neededBytes` fits under `limitBytes`, evicting from registered
     * reclaimers whose priority rank is <= `maxEvictPriority` in ascending order.
     * Returns true if space is available afterwards.
     */
    ensureSpace(neededBytes: number, maxEvictPriority: number): boolean;
    reset(): void;
}
export declare const sdkBufferBudget: SharedBufferBudget;
