/**
 * @module memory-detector
 * @description Process memory limit detection and SDK buffer budget resolution
 * for the LynkTrace SDK.
 *
 * Process memory limit detection priority chain (highest to lowest):
 * 1. cgroup v2 — `/sys/fs/cgroup/memory.max` (full limit, no 0.5 factor, no 1024 cap)
 * 2. cgroup v1 — `/sys/fs/cgroup/memory/memory.limit_in_bytes` (full limit, no 0.5 factor, no 1024 cap)
 * 3. OS total  — `os.totalmem()` on all platforms (`'windows-os'` on win32, `'os-totalmem'` elsewhere)
 * 4. V8 heap   — `v8.getHeapStatistics().heap_size_limit` (only when cgroup and OS totalmem fail)
 * 5. Fallback  — hardcoded 1024 MB (only when all probes fail)
 *
 * `resolveMaxMemoryMb()` resolves the SDK's own buffer budget (`limits.maxMemoryMb`)
 * using the exact same `[SAFETY_CEILINGS.minMemoryMb, SAFETY_CEILINGS.maxMemoryMb]`
 * bounds as config validation, defaulting `'auto'` to `DEFAULT_LIMITS.maxMemoryMb` (64 MB)
 * and warning when clamping out-of-range numeric values.
 */
/**
 * Describes which detection source provided the memory limit.
 */
export type MemoryDetectionSource = 'cgroup-v2' | 'cgroup-v1' | 'windows-os' | 'os-totalmem' | 'v8-heap' | 'fallback';
/**
 * Optional injectable probes for deterministic unit testing.
 */
export interface MemoryDetectionProbes {
    readonly readFileSync?: (path: string, encoding: 'utf-8') => string;
    readonly totalmem?: () => number;
    readonly platform?: () => NodeJS.Platform;
    readonly heapSizeLimit?: () => number;
}
/**
 * Result of automatic process memory limit detection.
 */
export interface MemoryDetectionResult {
    /** Raw detected process memory limit in megabytes. */
    detectedLimitMb: number;
    /** Full usable limit in megabytes (no 0.5 factor, no 1024 MB cap). */
    effectiveLimitMb: number;
    /** Which detection source was used. */
    source: MemoryDetectionSource;
    /** Confidence in the accuracy of the detected limit. */
    confidence: 'high' | 'medium' | 'low';
}
/**
 * Separate limits for RSS (container/OS) and V8 heap (heapUsed).
 */
export interface ProcessMemoryLimits {
    /** Full container (cgroup v2/v1) or OS total memory limit in MB, or null if unavailable. */
    readonly processLimitMb: number | null;
    /** Source of `processLimitMb`, or null if unavailable. */
    readonly processLimitSource: MemoryDetectionSource | null;
    /** V8 `heap_size_limit` in MB, or null if unavailable. */
    readonly v8HeapLimitMb: number | null;
    /** Confidence in `processLimitMb`. */
    readonly confidence: 'high' | 'medium' | 'low';
}
/**
 * Detect the full system or container memory limit using the priority chain.
 * No 0.5 utilization factor and no 1024 MB cap are applied.
 *
 * Cached when called without custom `probes`.
 */
export declare function detectMemoryLimit(probes?: MemoryDetectionProbes): MemoryDetectionResult;
/**
 * Detect separate limits for RSS (container/OS total) and V8 heap (heap_size_limit).
 * Neither limit applies a 0.5 factor or a 1024 MB cap.
 *
 * Container/OS detection is cached when called without custom `probes`.
 */
export declare function detectProcessMemoryLimits(probes?: MemoryDetectionProbes): ProcessMemoryLimits;
/**
 * Resolve the SDK's buffer budget (`limits.maxMemoryMb`) in MB.
 *
 * - `'auto'` resolves to `DEFAULT_LIMITS.maxMemoryMb` (64 MB).
 * - Explicit numbers are floored and clamped to
 *   `[SAFETY_CEILINGS.minMemoryMb, SAFETY_CEILINGS.maxMemoryMb]` (16–1024 MB),
 *   matching `config-validator.ts`. A warning is logged whenever clamping occurs.
 */
export declare function resolveMaxMemoryMb(userValue: 'auto' | number): number;
/**
 * Clear cached detection results (for tests).
 */
export declare function clearMemoryDetectionCache(): void;
