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

import { readFileSync as fsReadFileSync } from 'node:fs'
import * as v8 from 'node:v8'
import * as os from 'node:os'
import { DEFAULT_MAX_MEMORY_MB, SAFETY_CEILINGS } from '../constants/limits.js'
import { getLogger } from './logger.js'

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Fallback process memory limit (MB) when all OS, cgroup, and V8 probes fail. */
const FALLBACK_PROCESS_LIMIT_MB = 1024

/** Bytes per MiB as BigInt for precision-safe cgroup parsing. */
const BYTES_PER_MB = 1024n * 1024n

/**
 * Sentinel threshold (1 PiB) above which a cgroup integer is treated as
 * "unlimited". Using BigInt avoids float64 rounding errors on 64-bit kernel
 * sentinels like `0x7ffffffffffff000` (9223372036854771712),
 * `0x7fffffffffffffff` (INT64_MAX), and `0xffffffffffffffff` (UINT64_MAX).
 */
const CGROUP_UNLIMITED_SENTINEL_BYTES = 1n << 50n

/** cgroup v2 memory limit path. */
const CGROUP_V2_PATH = '/sys/fs/cgroup/memory.max'

/** cgroup v1 memory limit path. */
const CGROUP_V1_PATH = '/sys/fs/cgroup/memory/memory.limit_in_bytes'

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

/**
 * Describes which detection source provided the memory limit.
 */
export type MemoryDetectionSource =
  | 'cgroup-v2'
  | 'cgroup-v1'
  | 'windows-os'
  | 'os-totalmem'
  | 'v8-heap'
  | 'fallback'

/**
 * Optional injectable probes for deterministic unit testing.
 */
export interface MemoryDetectionProbes {
  readonly readFileSync?: (path: string, encoding: 'utf-8') => string
  readonly totalmem?: () => number
  readonly platform?: () => NodeJS.Platform
  readonly heapSizeLimit?: () => number
}

/**
 * Result of automatic process memory limit detection.
 */
export interface MemoryDetectionResult {
  /** Raw detected process memory limit in megabytes. */
  detectedLimitMb: number
  /** Full usable limit in megabytes (no 0.5 factor, no 1024 MB cap). */
  effectiveLimitMb: number
  /** Which detection source was used. */
  source: MemoryDetectionSource
  /** Confidence in the accuracy of the detected limit. */
  confidence: 'high' | 'medium' | 'low'
}

/**
 * Separate limits for RSS (container/OS) and V8 heap (heapUsed).
 */
export interface ProcessMemoryLimits {
  /** Full container (cgroup v2/v1) or OS total memory limit in MB, or null if unavailable. */
  readonly processLimitMb: number | null
  /** Source of `processLimitMb`, or null if unavailable. */
  readonly processLimitSource: MemoryDetectionSource | null
  /** V8 `heap_size_limit` in MB, or null if unavailable. */
  readonly v8HeapLimitMb: number | null
  /** Confidence in `processLimitMb`. */
  readonly confidence: 'high' | 'medium' | 'low'
}

// ---------------------------------------------------------------------------
// Cache
// ---------------------------------------------------------------------------

let cachedResult: MemoryDetectionResult | null = null
let cachedProcessBase: Omit<ProcessMemoryLimits, 'v8HeapLimitMb'> | null = null

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

function bytesToMb(bytes: number): number {
  return Math.floor(bytes / (1024 * 1024))
}

function readTotalMemBytes(probes?: MemoryDetectionProbes): number {
  try {
    const value = probes?.totalmem ? probes.totalmem() : os.totalmem()
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
  } catch {
    return 0
  }
}

function readPlatform(probes?: MemoryDetectionProbes): NodeJS.Platform {
  try {
    return probes?.platform ? probes.platform() : os.platform()
  } catch {
    return 'linux'
  }
}

function readV8HeapLimitBytes(probes?: MemoryDetectionProbes): number {
  try {
    const value = probes?.heapSizeLimit
      ? probes.heapSizeLimit()
      : v8.getHeapStatistics().heap_size_limit
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
  } catch {
    return 0
  }
}

/**
 * Parse a cgroup v1/v2 memory limit string safely using BigInt.
 * Returns null for missing, malformed, `'max'`, zero/negative, kernel
 * sentinel ("unlimited"), or limits >= host RAM.
 */
function parseCgroupLimitMb(raw: string, totalMemBytes: number): number | null {
  const trimmed = raw.trim()
  if (trimmed.length === 0 || trimmed === 'max' || !/^\d+$/.test(trimmed)) {
    return null
  }

  let bytes: bigint
  try {
    bytes = BigInt(trimmed)
  } catch {
    return null
  }

  if (bytes <= 0n) {
    return null
  }

  if (bytes >= CGROUP_UNLIMITED_SENTINEL_BYTES) {
    return null
  }

  if (totalMemBytes > 0 && bytes >= BigInt(Math.floor(totalMemBytes))) {
    return null
  }

  const mb = Number(bytes / BYTES_PER_MB)
  return mb >= 1 ? mb : null
}

function tryCgroupMb(
  path: string,
  totalMemBytes: number,
  probes?: MemoryDetectionProbes,
): number | null {
  try {
    const reader = probes?.readFileSync ?? fsReadFileSync
    const raw = reader(path, 'utf-8')
    return parseCgroupLimitMb(raw, totalMemBytes)
  } catch {
    return null
  }
}

function detectContainerOrOsLimit(
  probes?: MemoryDetectionProbes,
): Omit<ProcessMemoryLimits, 'v8HeapLimitMb'> {
  const totalMemBytes = readTotalMemBytes(probes)

  // 1. cgroup v2 container limit
  const cgroupV2Mb = tryCgroupMb(CGROUP_V2_PATH, totalMemBytes, probes)
  if (cgroupV2Mb !== null) {
    return {
      processLimitMb: cgroupV2Mb,
      processLimitSource: 'cgroup-v2',
      confidence: 'high',
    }
  }

  // 2. cgroup v1 container limit
  const cgroupV1Mb = tryCgroupMb(CGROUP_V1_PATH, totalMemBytes, probes)
  if (cgroupV1Mb !== null) {
    return {
      processLimitMb: cgroupV1Mb,
      processLimitSource: 'cgroup-v1',
      confidence: 'high',
    }
  }

  // 3. OS total memory on all platforms (win32 keeps 'windows-os' label for compatibility)
  if (totalMemBytes > 0) {
    const totalMemMb = bytesToMb(totalMemBytes)
    if (totalMemMb >= 1) {
      const source: MemoryDetectionSource =
        readPlatform(probes) === 'win32' ? 'windows-os' : 'os-totalmem'
      return {
        processLimitMb: totalMemMb,
        processLimitSource: source,
        confidence: 'medium',
      }
    }
  }

  return {
    processLimitMb: null,
    processLimitSource: null,
    confidence: 'low',
  }
}

function performDetection(probes?: MemoryDetectionProbes): MemoryDetectionResult {
  const base = detectContainerOrOsLimit(probes)
  if (base.processLimitMb !== null && base.processLimitSource !== null) {
    return {
      detectedLimitMb: base.processLimitMb,
      effectiveLimitMb: base.processLimitMb,
      source: base.processLimitSource,
      confidence: base.confidence,
    }
  }

  // 4. V8 heap limit (only when cgroup and OS totalmem are unavailable)
  const heapLimitBytes = readV8HeapLimitBytes(probes)
  if (heapLimitBytes > 0) {
    const heapLimitMb = bytesToMb(heapLimitBytes)
    if (heapLimitMb >= 1) {
      return {
        detectedLimitMb: heapLimitMb,
        effectiveLimitMb: heapLimitMb,
        source: 'v8-heap',
        confidence: 'medium',
      }
    }
  }

  // 5. Last-resort fallback
  return {
    detectedLimitMb: FALLBACK_PROCESS_LIMIT_MB,
    effectiveLimitMb: FALLBACK_PROCESS_LIMIT_MB,
    source: 'fallback',
    confidence: 'low',
  }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Detect the full system or container memory limit using the priority chain.
 * No 0.5 utilization factor and no 1024 MB cap are applied.
 *
 * Cached when called without custom `probes`.
 */
export function detectMemoryLimit(probes?: MemoryDetectionProbes): MemoryDetectionResult {
  if (!probes && cachedResult !== null) {
    return cachedResult
  }

  const result = performDetection(probes)
  if (!probes) {
    cachedResult = result
    try {
      getLogger().debug(
        `[memory-detector] Detected process memory limit: ${result.detectedLimitMb} MB ` +
        `via ${result.source} [confidence: ${result.confidence}]`,
      )
    } catch {
      // Logger may not be available; never throw from detection.
    }
  }

  return result
}

/**
 * Detect separate limits for RSS (container/OS total) and V8 heap (heap_size_limit).
 * Neither limit applies a 0.5 factor or a 1024 MB cap.
 *
 * Container/OS detection is cached when called without custom `probes`.
 */
export function detectProcessMemoryLimits(probes?: MemoryDetectionProbes): ProcessMemoryLimits {
  let base: Omit<ProcessMemoryLimits, 'v8HeapLimitMb'>
  if (!probes) {
    if (cachedProcessBase === null) {
      cachedProcessBase = detectContainerOrOsLimit()
    }
    base = cachedProcessBase
  } else {
    base = detectContainerOrOsLimit(probes)
  }

  const heapLimitBytes = readV8HeapLimitBytes(probes)
  const v8HeapLimitMb = heapLimitBytes > 0 ? bytesToMb(heapLimitBytes) : null

  return {
    processLimitMb: base.processLimitMb,
    processLimitSource: base.processLimitSource,
    v8HeapLimitMb: v8HeapLimitMb !== null && v8HeapLimitMb >= 1 ? v8HeapLimitMb : null,
    confidence: base.confidence,
  }
}

/**
 * Resolve the SDK's buffer budget (`limits.maxMemoryMb`) in MB.
 *
 * - `'auto'` resolves to `DEFAULT_LIMITS.maxMemoryMb` (64 MB).
 * - Explicit numbers are floored and clamped to
 *   `[SAFETY_CEILINGS.minMemoryMb, SAFETY_CEILINGS.maxMemoryMb]` (16–1024 MB),
 *   matching `config-validator.ts`. A warning is logged whenever clamping occurs.
 */
export function resolveMaxMemoryMb(userValue: 'auto' | number): number {
  if (userValue === 'auto') {
    return DEFAULT_MAX_MEMORY_MB
  }

  const min = SAFETY_CEILINGS.minMemoryMb
  const max = SAFETY_CEILINGS.maxMemoryMb

  if (!Number.isFinite(userValue)) {
    try {
      getLogger().warn(
        `[memory-detector] Invalid limits.maxMemoryMb=${String(userValue)}; ` +
        `using default ${DEFAULT_MAX_MEMORY_MB} MB`,
      )
    } catch {
      // Never throw from logging.
    }
    return DEFAULT_MAX_MEMORY_MB
  }

  const floored = Math.floor(userValue)
  const clamped = Math.min(Math.max(floored, min), max)
  if (clamped !== floored) {
    try {
      getLogger().warn(
        `[memory-detector] Clamped limits.maxMemoryMb from ${userValue} MB to ${clamped} MB ` +
        `(allowed range: [${min}, ${max}] MB)`,
      )
    } catch {
      // Never throw from logging.
    }
  }

  return clamped
}

/**
 * Clear cached detection results (for tests).
 */
export function clearMemoryDetectionCache(): void {
  cachedResult = null
  cachedProcessBase = null
}
