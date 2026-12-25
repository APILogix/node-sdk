import type { SDKEvent } from '../types/event.js';
import type { TransportRetryConfig } from '../types/config.js';
import { TransportEventQueue, type QueueDropInfo, type QueueDropReason } from './transport-event-queue.js';
import type { SharedBufferBudget } from '../utils/buffer-budget.js';
import { ConnectionManager } from './connection-manager.js';
import { HealthMonitor } from './health-monitor.js';
import type { EnterpriseRoute, RouteDefinition } from './route-registry.js';
export type FlushReason = 'size' | 'bytes' | 'timer' | 'shutdown' | 'immediate' | 'other';
export type FlushReasonCounts = Record<FlushReason, number>;
/** Sliding-window POST rate limiter (supports custom window durations for per-route, global, and fatal caps). */
export declare class PostRateLimiter {
    private readonly now;
    private readonly timestamps;
    readonly maxPostsPerWindow: number;
    readonly windowMs: number;
    constructor(maxPostsPerWindow: number, windowMs?: number, now?: () => number);
    /** Backward-compatible getter for 1-second limiters. */
    get maxPostsPerSecond(): number;
    private prune;
    canAcquire(at?: number): boolean;
    tryAcquire(at?: number): boolean;
    msUntilAvailable(at?: number): number;
}
/** Sliding-window uncompressed byte rate limiter shared across routes on a TransportRouter. */
export declare class ByteRateLimiter {
    private readonly now;
    private readonly entries;
    private head;
    private runningBytes;
    readonly maxBytesPerWindow: number;
    readonly windowMs: number;
    constructor(maxBytesPerWindow: number, windowMs?: number, now?: () => number);
    private prune;
    msUntilAvailable(bytes: number, at?: number): number;
    record(bytes: number, at?: number): void;
}
export interface BatchManagerOptions {
    readonly route: EnterpriseRoute;
    readonly definition: RouteDefinition;
    readonly apiKey: string;
    readonly queue: TransportEventQueue;
    readonly connectionManager: ConnectionManager;
    readonly healthMonitor: HealthMonitor;
    readonly maxBatchSize: number;
    /** @deprecated No longer triggers flushes; retained for option compatibility. */
    readonly minBatchSize?: number;
    readonly maxWaitTimeMs: number;
    readonly maxPayloadBytes: number;
    /** Byte threshold strictly below maxPayloadBytes that triggers/caps a batch. */
    readonly maxBatchBytes?: number;
    /** True only for explicit immediate routes (errors, crons). */
    readonly immediate?: boolean;
    readonly postRateLimiter?: PostRateLimiter;
    readonly globalRateLimiter?: PostRateLimiter;
    readonly byteRateLimiter?: ByteRateLimiter;
    readonly fatalRateLimiter?: PostRateLimiter;
    /** Maximum batch event count when deferred by rate limiting (defaults to SAFETY_CEILINGS.batchSize = 5,000). */
    readonly maxDeferredBatchSize?: number;
    readonly socketTimeoutMs: number;
    /** Compression algorithm used. Defaults to 'none' for crons, 'gzip' for all other telemetry routes. */
    readonly compression?: 'gzip' | 'none' | undefined;
    readonly keepAlive: boolean;
    readonly retry: TransportRetryConfig;
    readonly onDrop?: (info: QueueDropInfo) => void;
    readonly fetchImpl?: typeof fetch;
    readonly budget?: SharedBufferBudget | undefined;
}
export interface BatchManagerStats {
    readonly route: EnterpriseRoute;
    readonly queuedEvents: number;
    readonly batchedEvents: number;
    readonly inFlightSends: number;
    readonly totalSent: number;
    readonly totalDropped: number;
    readonly totalFailed: number;
    readonly totalRetries: number;
    readonly totalRequests: number;
    readonly avgBatchSize: number;
    readonly flushReasons: Readonly<FlushReasonCounts>;
    readonly queueHighWaterMark: number;
    readonly rateLimitDeferrals: number;
}
export declare class BatchManager {
    private readonly options;
    private timer;
    private rateLimitTimer;
    private activeSends;
    private readonly activeSendPromises;
    private readonly activeBatches;
    private readonly activeAbortControllers;
    private purgedGeneration;
    private readonly handedOffEvents;
    private delayedEventCount;
    private delayedBytes;
    private readonly pendingRetryPromises;
    private readonly pendingRetryTimers;
    private readonly retryAttempts;
    private readonly firstAttemptTimestamps;
    private readonly persistedEvents;
    private batched;
    private totalSent;
    private totalDropped;
    private totalFailed;
    private totalRetries;
    private totalRequests;
    private totalBatchEvents;
    private readonly flushReasons;
    private destroyed;
    private firstQueuedAt;
    private deferredByRateLimit;
    private rateLimitDeferrals;
    private serializationBatchSizeLimit;
    private readonly maxBatchBytes;
    private readonly maxDeferredBatchSize;
    private readonly fetchImpl;
    private readonly hasCustomFetch;
    constructor(options: BatchManagerOptions);
    enqueue(event: SDKEvent): boolean;
    /** Drain without event-loop polling; waits only on tracked work promises. */
    flush(timeoutMs?: number, reason?: FlushReason): Promise<void>;
    /**
     * Drop every queued and retrying event immediately and abort in-flight sends
     * without requeuing or persisting them (used when transport/SDK killswitches activate).
     */
    purge(reason?: QueueDropReason): number;
    /**
     * Stop new work, cancel delayed retries, abort active requests, and return
     * any batches that could not be quiesced within the bounded wait.
     */
    shutdown(timeoutMs?: number): Promise<SDKEvent[]>;
    getStats(): BatchManagerStats;
    /** Snapshot all unsent work synchronously for the process `exit` hook. */
    drainForExit(preserveQueue?: boolean): SDKEvent[];
    /** Backward-compatible alias */
    stats(): BatchManagerStats;
    /** Trigger a non-forced pump for externally requeued items (e.g. during transport reconfiguration). */
    schedulePump(): void;
    private pump;
    private isImmediateDispatch;
    private resolveFlushReason;
    private nextSerializableBatch;
    private getDeferredMaxBatchSize;
    private sendBatch;
    private retryOrRetain;
    private cancelPendingRetries;
    private persistOnFailure;
    private discardOnSuccess;
    private getEffectiveMaxBatchSize;
    private effectiveMaxBatchSize;
    private getEffectiveConcurrency;
    private effectiveConcurrency;
    private hasMaxWaitElapsed;
    private maxWaitElapsed;
    private getEffectiveMaxWaitMs;
    private effectiveMaxWaitMs;
    private ensureTimer;
    private ensureRateLimitTimer;
    private clearTimer;
    private clearRateLimitTimer;
}
