/**
 * Cost Governor — telemetry ingestion cost control.
 *
 * Protects against:
 * - Span explosion (too many spans per trace)
 * - Metric instrument explosion
 * - Payload amplification (bytes budget)
 * - Unbounded ingestion costs
 *
 * Enterprise observability platforms charge by volume. The SDK must
 * self-govern to prevent bill shock during incidents.
 */
export interface CostGovernorOptions {
    /** Max spans allowed per trace. Default: 1000 */
    readonly maxSpansPerTrace?: number;
    /** Max active metric instruments. Default: 200 */
    readonly maxActiveInstruments?: number;
    /** Bytes budget per minute. Default: 10MB */
    readonly bytesBudgetPerMinute?: number;
    /** Minimum interval between bytes-budget exceeded warnings in ms. Default: 60000 */
    readonly budgetWarnWindowMs?: number;
    /** Enable adaptive telemetry reduction when approaching budget. Default: true */
    readonly enableAdaptiveReduction?: boolean;
    /** Max duration of a single trace in milliseconds. Default: 300000 (5 minutes) */
    readonly maxTraceDurationMs?: number;
}
export interface CostUtilization {
    readonly bytesPerMinute: number;
    readonly budgetUtilization: number;
    readonly activeTraces: number;
    readonly shouldReduce: boolean;
}
export interface CostStats {
    readonly totalBytesSent: number;
    readonly totalSpansBlocked: number;
    readonly totalBudgetExceeded: number;
    readonly currentBytesPerMinute: number;
    readonly budgetUtilization: number;
}
export declare class CostGovernor {
    private maxSpansPerTrace;
    private readonly maxActiveInstruments;
    private readonly bytesBudgetPerMinute;
    private readonly budgetWarnWindowMs;
    private readonly enableAdaptiveReduction;
    private maxTraceDurationMs;
    private readonly traceSpanCounts;
    private readonly traceTimestamps;
    private readonly maxTrackedTraces;
    private readonly bucketBytes;
    private readonly bucketSec;
    private runningWindowBytes;
    private totalBytesSent;
    private totalSpansBlocked;
    private totalBudgetExceeded;
    private hasWarnedBudget;
    private lastBudgetWarnAt;
    private suppressedBudgetWarns;
    private cleanupTimer;
    constructor(options?: CostGovernorOptions);
    /**
     * Update cost governor limits from remote config.
     * Called when remote config is loaded or changes at runtime.
     */
    updateFromConfig(options: Pick<CostGovernorOptions, 'maxSpansPerTrace' | 'maxTraceDurationMs'>): void;
    /**
     * Reset internal tracking maps and metrics for testing or between SDK lifetimes.
     */
    reset(): void;
    /**
     * Check if a new span can be created for the given trace.
     * Returns false if the trace has exceeded its span limit.
     */
    canCreateSpan(traceId: string): boolean;
    /**
     * Check if a trace can continue based on its duration.
     * Returns false if the trace has exceeded maxTraceDurationMs.
     */
    canContinueTrace(traceId: string): boolean;
    /**
     * Record bytes sent for budget tracking.
     */
    recordBytesSent(bytes: number): void;
    /**
     * Get current cost utilization.
     */
    getUtilization(): CostUtilization;
    /**
     * Should the SDK reduce telemetry volume?
     * Returns true when approaching budget limits.
     */
    shouldReduceTelemetry(): boolean;
    getStats(): CostStats;
    /**
     * Start the background cleanup timer if not running.
     */
    start(): void;
    shutdown(): void;
    private advanceBuckets;
    private getCurrentBytesPerMinute;
    private evictOldestTraces;
    private cleanup;
}
export declare const costGovernor: CostGovernor;
