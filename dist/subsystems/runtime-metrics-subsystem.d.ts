/**
 * RuntimeMetricsSubsystem — continuously monitors Node.js, V8 runtime diagnostics,
 * process CPU consumption, memory, and disk storage.
 *
 * Emits reserved runtime metrics conforming to the LynkTrace & Pulse Ingestion contracts:
 *   - runtime.heap.used
 *   - runtime.heap.total
 *   - runtime.memory.external
 *   - runtime.memory.rss
 *   - runtime.memory.array_buffers
 *   - runtime.resources.active (public Node active resource inventory)
 *   - runtime.eventloop.lag (p99 + p50/p90/p95/max/mean)
 *   - runtime.eventloop.utilization
 *   - runtime.gc.pause
 *   - runtime.gc.count
 *   - runtime.gc.reclaimed.bytes
 *   - runtime.cpu.utilization
 *   - runtime.cpu.user
 *   - runtime.cpu.system
 *   - system.memory.free
 *   - system.memory.total
 *   - system.disk.total_bytes
 *   - system.disk.free_bytes
 *   - system.disk.used_percent
 *
 * Behavior:
 * - Active when remote config `features.runtimeMetrics = true`.
 * - Polled on an unref timer (default: 15s) with sub-millisecond CPU cost.
 * - Records metrics into `metricsRegistry` / `captureMetric` with type 'gauge', 'counter', or 'histogram'.
 * - Safe on the Node.js versions declared by the package's engines field.
 * - Full lifecycle integration: starts in `init()`, resets on `shutdown()`.
 */
import type { RemoteConfigResponse, ConfigDiff } from '../types/config.js';
export declare const RUNTIME_METRIC_NAMES: {
    readonly heapUsed: "runtime.heap.used";
    readonly heapTotal: "runtime.heap.total";
    readonly external: "runtime.memory.external";
    readonly rss: "runtime.memory.rss";
    readonly arrayBuffers: "runtime.memory.array_buffers";
    /** @deprecated Legacy metric name; collection now reports public active resources. */
    readonly handles: "runtime.handles.active";
    readonly resources: "runtime.resources.active";
    readonly eventLoopLag: "runtime.eventloop.lag";
    readonly eventLoopUtilization: "runtime.eventloop.utilization";
    readonly eventLoopLagP50: "runtime.eventloop.lag.p50";
    readonly eventLoopLagP90: "runtime.eventloop.lag.p90";
    readonly eventLoopLagP95: "runtime.eventloop.lag.p95";
    readonly eventLoopLagMax: "runtime.eventloop.lag.max";
    readonly eventLoopLagMean: "runtime.eventloop.lag.mean";
    readonly gcPause: "runtime.gc.pause";
    readonly gcCount: "runtime.gc.count";
    readonly gcReclaimed: "runtime.gc.reclaimed.bytes";
    readonly cpuUtilization: "runtime.cpu.utilization";
    readonly cpuUser: "runtime.cpu.user";
    readonly cpuSystem: "runtime.cpu.system";
    readonly systemMemoryFree: "system.memory.free";
    readonly systemMemoryTotal: "system.memory.total";
    readonly diskTotal: "system.disk.total_bytes";
    readonly diskFree: "system.disk.free_bytes";
    readonly diskUsedPercent: "system.disk.used_percent";
};
export interface RuntimeMetricsOptions {
    intervalMs?: number;
    enabled?: boolean;
    eventLoopMonitoring?: boolean;
    gcMonitoring?: boolean;
    cpuMonitoring?: boolean;
    storageMonitoring?: boolean;
}
/**
 * Decodes numeric V8 GC bitflag constants into human-readable semantic strings.
 */
export declare function decodeGcKind(kind: number | string): string;
export declare class RuntimeMetricsSubsystem {
    private static instance;
    private intervalMs;
    private eventLoopResolutionMs;
    private enabled;
    private eventLoopMonitoring;
    private gcMonitoring;
    private cpuMonitoring;
    private storageMonitoring;
    private timer;
    private lagHistogram;
    private gcObserver;
    private previousElu;
    private lastHeapUsedForGc;
    private lastCpuUsage;
    private lastCpuTimestampNs;
    private cpuCoreCount;
    static getInstance(): RuntimeMetricsSubsystem;
    static resetInstance(): void;
    configure(config: Readonly<RemoteConfigResponse>): void;
    private restartTimer;
    handleConfigChange(diff: ConfigDiff, newConfig: Readonly<RemoteConfigResponse>): void;
    start(options?: RuntimeMetricsOptions): void;
    stop(): void;
    collect(): void;
    private resetProcessCpuBaseline;
    private sampleProcessCpu;
}
