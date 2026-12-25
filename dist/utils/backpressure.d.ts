import { EventEmitter } from 'events';
import { type MemoryDetectionProbes, type MemoryDetectionSource } from './memory-detector.js';
/**
 * Memory pressure levels — drive graceful degradation decisions.
 */
export type PressureLevel = 'normal' | 'elevated' | 'critical';
export interface MemoryPressureState {
    readonly level: PressureLevel;
    readonly heapUsedMb: number;
    readonly heapTotalMb: number;
    readonly rssMb: number;
    readonly heapUtilization: number;
    readonly effectiveLimitMb: number;
    readonly effectiveUtilization: number;
    readonly rssLimitMb: number | null;
    readonly v8HeapLimitMb: number | null;
    readonly rssUtilization: number;
    readonly heapLimitUtilization: number;
    readonly limitSource: MemoryDetectionSource | 'explicit' | null;
    readonly sdkBufferUsedMb: number;
    readonly sdkBufferBudgetMb: number | null;
    readonly sdkBufferUtilization: number;
}
export interface MemoryPressureOptions {
    /** Effective utilization threshold for 'elevated' (0.0–1.0). Default: 0.70 */
    readonly elevatedThreshold?: number;
    /** Effective utilization threshold for 'critical' (0.0–1.0). Default: 0.88 */
    readonly criticalThreshold?: number;
    /** Elevated exit threshold for hysteresis (0.0–1.0). Default: 0.60 */
    readonly elevatedExitThreshold?: number;
    /** Critical exit threshold for hysteresis (0.0–1.0). Default: 0.75 */
    readonly criticalExitThreshold?: number;
    /** Polling interval in milliseconds. Default: 5000 */
    readonly pollIntervalMs?: number;
    /** Explicit container/process RSS limit override (MB). No 0.5 factor or 1024 cap. */
    readonly processMemoryLimitMb?: number | undefined;
    /** SDK buffer budget (MB). Never compared against process RSS or heapUsed. */
    readonly sdkBufferBudgetMb?: number | undefined;
    /** Legacy alias for `sdkBufferBudgetMb`. Never used as a process RSS ceiling. */
    readonly maxMemoryMb?: number | undefined;
    /** Callback returning total retained SDK buffer bytes. */
    readonly getSdkBufferedBytes?: (() => number) | undefined;
    /** Optional memoryUsage probe for deterministic tests. */
    readonly memoryUsage?: (() => NodeJS.MemoryUsage) | undefined;
    /** Optional OS/cgroup/V8 probes for deterministic tests. */
    readonly probes?: MemoryDetectionProbes | undefined;
}
/**
 * Monitors process memory pressure separately from the SDK's buffer budget:
 * - Process pressure compares `rss` against full container limit (cgroup v2/v1)
 *   or OS total memory, and `heapUsed` against the V8 `heap_size_limit`.
 *   No 0.5 factor and no 1024 MB cap are applied to process limits.
 * - SDK buffer pressure compares retained SDK buffer bytes against `sdkBufferBudgetMb`
 *   (`limits.maxMemoryMb`) and is exposed independently on `MemoryPressureState`.
 */
export declare class MemoryPressureMonitor extends EventEmitter {
    private readonly elevatedThreshold;
    private readonly criticalThreshold;
    private readonly elevatedExitThreshold;
    private readonly criticalExitThreshold;
    private readonly pollIntervalMs;
    private processMemoryLimitMb;
    private sdkBufferBudgetMb;
    private getSdkBufferedBytes;
    private readonly memoryUsage;
    private readonly probes;
    private timer;
    private lastLevel;
    constructor(options?: MemoryPressureOptions);
    configure(options: Partial<MemoryPressureOptions>): void;
    /** Start monitoring memory pressure. */
    start(): void;
    /** Stop monitoring. */
    stop(): void;
    /** Get current memory pressure state without emitting events. */
    getState(): MemoryPressureState;
    /** Returns true if the process is under elevated or critical memory pressure. */
    isUnderPressure(): boolean;
    /**
     * Check if an event should be accepted based on memory pressure and priority.
     */
    shouldAcceptEvent(priority: EventPriority): boolean;
    /** Convenience method to register a pressure change callback. */
    onPressureChange(callback: (state: MemoryPressureState) => void): void;
    /** Update the SDK buffer budget (MB). Never used as a process RSS ceiling. */
    setMaxMemoryMb(maxMemoryMb: number): void;
    /** Update the SDK buffer budget (MB). */
    setSdkBufferBudgetMb(budgetMb: number): void;
    /** Override the process/container RSS limit (MB). */
    setProcessMemoryLimitMb(limitMb: number | undefined): void;
    private check;
}
export type EventPriority = 'critical' | 'high' | 'normal';
/**
 * Get current process memory pressure level without needing a monitor instance.
 * Compares RSS against full container/OS limit and heapUsed against V8 heap limit.
 */
export declare function getMemoryPressureLevel(): PressureLevel;
