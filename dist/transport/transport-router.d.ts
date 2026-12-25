/**
 * Unified TransportRouter.
 *
 * One singleton owns outbound telemetry delivery for the SDK lifecycle:
 * event classification, bounded queues, adaptive batchers, route health,
 * and one shared connection manager with global and per-route limits.
 */
import type { ConfigDiff, LimitsConfig, RemoteConfigResponse, TransportRemoteConfig } from '../types/config.js';
import type { SDKEvent } from '../types/event.js';
import type { MultiRouteTransportHealth } from '../types/transport.js';
import { type FlushReason, type FlushReasonCounts } from './batch-manager.js';
import { type EnterpriseRoute } from './route-registry.js';
import { type QueueDropInfo } from './transport-event-queue.js';
import { SharedBufferBudget } from '../utils/buffer-budget.js';
export interface ResolvedRouteTransportConfig {
    readonly route: EnterpriseRoute;
    readonly batchSize: number;
    readonly rawBatchSize: number;
    readonly maxBatchBytes: number;
    readonly maxPayloadBytes: number;
    readonly flushIntervalMs: number;
    readonly rawFlushIntervalMs: number;
    readonly immediate: boolean;
    readonly clamped: boolean;
    readonly clampReasons: readonly string[];
}
export interface ClampedRouteDiagnostic {
    readonly requestedBatchSize: number;
    readonly resolvedBatchSize: number;
    readonly requestedFlushIntervalMs: number;
    readonly resolvedFlushIntervalMs: number;
    readonly reasons: readonly string[];
}
export interface TransportRouterOptions {
    readonly maxPostsPerSecond?: number;
    readonly maxPostsPerRoutePerSecond?: number;
    readonly maxGlobalPostsPerSecond?: number;
    readonly maxBytesPerSecond?: number;
    readonly budget?: SharedBufferBudget;
}
export declare const IMMEDIATE_ROUTES: ReadonlySet<EnterpriseRoute>;
export declare const MIN_FLUSH_INTERVAL_MS = 1000;
export declare const DEFAULT_MAX_BYTES_PER_SECOND: number;
export declare const DEFAULT_MAX_POSTS_PER_ROUTE_PER_SECOND = 20;
export declare const DEFAULT_MAX_GLOBAL_POSTS_PER_SECOND = 50;
export declare const DEFAULT_MAX_POSTS_PER_SECOND = 20;
export declare const FATAL_MAX_POSTS_PER_WINDOW = 5;
export declare const FATAL_WINDOW_MS = 10000;
export declare const MIN_MAX_BATCH_BYTES = 1048576;
/** @internal Exported for unit tests verifying plan-quota batch byte clamping. */
export declare function clampRouteConfig(route: EnterpriseRoute, batchSize: number, flushIntervalMs: number, maxPayloadBytes: number): ResolvedRouteTransportConfig;
export declare class TransportRouter {
    private transportConfig;
    private readonly apiKey;
    private readonly fetchImpl;
    private static instance;
    private static readonly clampWarnedKeys;
    private static readonly clampDebugLoggedKeys;
    private static lastResolvedConfigLogKey;
    private registry;
    private connectionManager;
    private healthMonitor;
    private batchManagers;
    private queues;
    private resolvedRoutes;
    private readonly maxPostsPerRoutePerSecond;
    private readonly budget;
    private readonly routeRateLimiters;
    private readonly globalRateLimiter;
    private readonly byteRateLimiter;
    private readonly fatalRateLimiter;
    private reconfiguration;
    private disabled;
    private destroyed;
    private readonly dropped;
    private readonly droppedByRoute;
    private dropLogCount;
    private constructor();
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
    static initialize(config: TransportRemoteConfig, apiKey: string, fetchImpl?: typeof fetch, limitsConfig?: LimitsConfig, options?: TransportRouterOptions): Promise<TransportRouter>;
    static getInstance(): TransportRouter | null;
    send(event: SDKEvent): boolean;
    sendBatch(events: readonly SDKEvent[]): void;
    disable(): void;
    enable(): void;
    isDisabled(): boolean;
    handleConfigChange(_diff: ConfigDiff, newConfig: Readonly<RemoteConfigResponse>): Promise<void>;
    /** Build-then-swap transport reconfiguration serialized across refreshes. */
    updateTransport(transport: TransportRemoteConfig, limits: LimitsConfig): Promise<void>;
    getTotalBufferedBytes(): number;
    getHealth(): MultiRouteTransportHealth;
    getDebugState(): {
        inFlightSends: Readonly<Record<EnterpriseRoute, number>>;
        queuedEvents: Readonly<Record<EnterpriseRoute, number>>;
        batchedEvents: Readonly<Record<EnterpriseRoute, number>>;
        droppedEvents: readonly QueueDropInfo[];
        droppedByRoute: Readonly<Record<EnterpriseRoute, number>>;
        queueHighWaterMark: Readonly<Record<EnterpriseRoute, number>>;
        rateLimitDeferrals: Readonly<Record<EnterpriseRoute, number>>;
        flushReasons: Readonly<Record<EnterpriseRoute, FlushReasonCounts>>;
        resolvedRoutes: Readonly<Record<EnterpriseRoute, ResolvedRouteTransportConfig>>;
        clampedRoutes: Readonly<Partial<Record<EnterpriseRoute, ClampedRouteDiagnostic>>>;
        maxBytesPerSecond: number;
        maxPostsPerSecond: number;
        maxPostsPerRoutePerSecond: number;
        maxGlobalPostsPerSecond: number;
    };
    flushAll(timeoutMs?: number, reason?: FlushReason): Promise<void>;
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
    drainAllQueues(): SDKEvent[];
    /** Snapshot queued, retrying, and active batches for a synchronous exit hook. */
    drainAllForExit(preserveQueues?: boolean): SDKEvent[];
    shutdown(budgetMs?: number): Promise<SDKEvent[]>;
    static reset(): Promise<void>;
    private buildRuntime;
    private logResolvedConfigOnce;
    private createConnectionManager;
    private routeHealth;
    private recordDrop;
}
