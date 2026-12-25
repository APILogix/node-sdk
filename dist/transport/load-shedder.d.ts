/**
 * Adaptive Load Shedder & Correlation Group Admission Controller.
 *
 * Requirements:
 * 1. Priority-aware admission: P0 (never drop), P1 (errors + correlated context), P2 (requests/spans), P3 (low-value).
 * 2. Correlation-Group Admission: Makes admission decisions at the correlation-group level (traceId/requestId).
 *    Never produces orphan errors or broken traces (request without spans, span without parent).
 * 3. 5-State Pressure Integration: HEALTHY, ELEVATED, PRESSURED, CRITICAL, RECOVERING.
 * 4. Deterministic Group-Level Sampling: If sampling is applied under pressure, all events in a trace/request
 *    share the same group hash and survive or shed as a unified diagnostic unit.
 * 5. Degradation Metadata: Explicitly tags degraded telemetry so backend/UI distinguishes intentional shedding.
 * 6. Operational Metrics: Exposes full counters for admissions, shedding, priority drops, and group decisions.
 */
import { type CompositePressureLevel } from '../utils/adaptive-pressure.js';
import type { PressureState, TelemetryPriority } from '../types/telemetry-classes.js';
export type { TelemetryPriority };
export interface LoadShedderStats {
    readonly droppedByPriority: Record<TelemetryPriority, number>;
    readonly admittedByPriority: Record<TelemetryPriority, number>;
    readonly droppedByType: Record<string, number>;
    readonly currentLevel: CompositePressureLevel;
    readonly currentState: PressureState;
    readonly appliedLogSampleRate: number;
    readonly totalShed: number;
    readonly totalAdmitted: number;
    readonly groupsAdmitted: number;
    readonly groupsShed: number;
}
export declare const CRITICAL_P2_GROUP_KEEP_RATE = 0.1;
export declare const PRESSURED_INFO_LOG_KEEP_RATE = 0.25;
export declare const CRITICAL_INFO_LOG_KEEP_RATE = 0.05;
export declare const MAX_PRESSURE_METRIC_SERIES = 1000;
export interface AggregatedPressureCounter {
    readonly kind: 'counter';
    readonly name: string;
    readonly tags: Record<string, string>;
    value: number;
    count: number;
    lastTimestamp: number;
}
export interface AggregatedPressureHistogram {
    readonly kind: 'histogram';
    readonly name: string;
    readonly tags: Record<string, string>;
    count: number;
    sum: number;
    min: number;
    max: number;
    lastTimestamp: number;
}
export type AggregatedPressureMetric = AggregatedPressureCounter | AggregatedPressureHistogram;
/**
 * Bounded-memory aggregator for counters and histograms recorded under pressure.
 * Metrics are never sampled by LoadShedder; excess distinct series beyond maxSeries
 * are counted in droppedSeries to guarantee bounded memory.
 */
export declare class PressureMetricAggregator {
    private readonly maxSeries;
    private readonly series;
    droppedSeries: number;
    constructor(maxSeries?: number);
    private makeKey;
    recordCounter(name: string, value: number, tags?: Record<string, string>, timestamp?: number): boolean;
    recordHistogram(name: string, value: number, tags?: Record<string, string>, timestamp?: number): boolean;
    get size(): number;
    drain(): AggregatedPressureMetric[];
    clear(): void;
}
/**
 * Bounded tracker for Correlation Groups (tracks error/diagnostic promotion).
 */
export declare class CorrelationGroupTracker {
    private readonly maxGroups;
    private readonly errorGroups;
    markError(groupKey: string, isFatal?: boolean): void;
    hasError(groupKey: string): boolean;
    isFatal(groupKey: string): boolean;
    clear(): void;
}
export type PressureInputState = PressureState | CompositePressureLevel;
export declare class LoadShedder {
    private readonly getPressureState;
    private droppedCounts;
    private admittedCounts;
    private droppedByType;
    private appliedLogSampleRate;
    private totalShed;
    private totalAdmitted;
    private lastWarningAt;
    private groupsAdmitted;
    private groupsShed;
    private readonly seenGroups;
    private readonly groupTracker;
    private pruneSeenGroups;
    constructor(getPressureState?: () => PressureInputState);
    /**
     * Extract or resolve the stable correlation group key for an event.
     * Priority: traceId > requestId > eventId.
     */
    resolveCorrelationKey(event: Record<string, unknown>): string;
    /**
     * Classify an event into an enterprise telemetry priority tier.
     */
    classifyEvent(event: Record<string, unknown>): TelemetryPriority;
    /**
     * Fast pre-allocation bailout for finished spans under CRITICAL pressure.
     * Avoids running `spanToEvent()`, `generateId()`, and `postMessage()` for
     * non-error spans belonging to traces outside the deterministic keep sample.
     * Returns true if the span should be dropped immediately.
     */
    shouldShedEarlySpan(traceId: string, isErrorSpan?: boolean): boolean;
    /** Resolve the correlation ID only when a completed request can be shed. */
    shouldShedCompletedRequest(statusCode: number, resolveGroup: () => string): boolean;
    /**
     * Determine if an event should be shed based on current system pressure
     * and correlation group semantics.
     * Returns true if the event should be DROPPED.
     */
    shouldShed(event: Record<string, unknown>, priorityOverride?: TelemetryPriority): boolean;
    getPressureLevel(): CompositePressureLevel;
    private logShed;
    getStats(): LoadShedderStats;
    reset(): void;
}
export declare const loadShedder: LoadShedder;
