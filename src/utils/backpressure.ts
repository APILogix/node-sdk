import { EventEmitter } from 'events'
import {
  detectProcessMemoryLimits,
  type MemoryDetectionProbes,
  type MemoryDetectionSource,
} from './memory-detector.js'

/**
 * Memory pressure levels — drive graceful degradation decisions.
 */
export type PressureLevel = 'normal' | 'elevated' | 'critical'

export interface MemoryPressureState {
  readonly level: PressureLevel
  readonly heapUsedMb: number
  readonly heapTotalMb: number
  readonly rssMb: number
  readonly heapUtilization: number
  readonly effectiveLimitMb: number
  readonly effectiveUtilization: number
  readonly rssLimitMb: number | null
  readonly v8HeapLimitMb: number | null
  readonly rssUtilization: number
  readonly heapLimitUtilization: number
  readonly limitSource: MemoryDetectionSource | 'explicit' | null
  readonly sdkBufferUsedMb: number
  readonly sdkBufferBudgetMb: number | null
  readonly sdkBufferUtilization: number
}

export interface MemoryPressureOptions {
  /** Effective utilization threshold for 'elevated' (0.0–1.0). Default: 0.70 */
  readonly elevatedThreshold?: number
  /** Effective utilization threshold for 'critical' (0.0–1.0). Default: 0.88 */
  readonly criticalThreshold?: number
  /** Elevated exit threshold for hysteresis (0.0–1.0). Default: 0.60 */
  readonly elevatedExitThreshold?: number
  /** Critical exit threshold for hysteresis (0.0–1.0). Default: 0.75 */
  readonly criticalExitThreshold?: number
  /** Polling interval in milliseconds. Default: 5000 */
  readonly pollIntervalMs?: number
  /** Explicit container/process RSS limit override (MB). No 0.5 factor or 1024 cap. */
  readonly processMemoryLimitMb?: number | undefined
  /** SDK buffer budget (MB). Never compared against process RSS or heapUsed. */
  readonly sdkBufferBudgetMb?: number | undefined
  /** Legacy alias for `sdkBufferBudgetMb`. Never used as a process RSS ceiling. */
  readonly maxMemoryMb?: number | undefined
  /** Callback returning total retained SDK buffer bytes. */
  readonly getSdkBufferedBytes?: (() => number) | undefined
  /** Optional memoryUsage probe for deterministic tests. */
  readonly memoryUsage?: (() => NodeJS.MemoryUsage) | undefined
  /** Optional OS/cgroup/V8 probes for deterministic tests. */
  readonly probes?: MemoryDetectionProbes | undefined
}

/**
 * Monitors process memory pressure separately from the SDK's buffer budget:
 * - Process pressure compares `rss` against full container limit (cgroup v2/v1)
 *   or OS total memory, and `heapUsed` against the V8 `heap_size_limit`.
 *   No 0.5 factor and no 1024 MB cap are applied to process limits.
 * - SDK buffer pressure compares retained SDK buffer bytes against `sdkBufferBudgetMb`
 *   (`limits.maxMemoryMb`) and is exposed independently on `MemoryPressureState`.
 */
export class MemoryPressureMonitor extends EventEmitter {
  private readonly elevatedThreshold: number
  private readonly criticalThreshold: number
  private readonly elevatedExitThreshold: number
  private readonly criticalExitThreshold: number
  private readonly pollIntervalMs: number
  private processMemoryLimitMb: number | undefined
  private sdkBufferBudgetMb: number | undefined
  private getSdkBufferedBytes: (() => number) | undefined
  private readonly memoryUsage: (() => NodeJS.MemoryUsage) | undefined
  private readonly probes: MemoryDetectionProbes | undefined
  private timer: NodeJS.Timeout | null = null
  private lastLevel: PressureLevel = 'normal'

  constructor(options: MemoryPressureOptions = {}) {
    super()
    this.elevatedThreshold = options.elevatedThreshold ?? 0.70
    this.criticalThreshold = options.criticalThreshold ?? 0.88
    this.elevatedExitThreshold = options.elevatedExitThreshold ?? 0.60
    this.criticalExitThreshold = options.criticalExitThreshold ?? 0.75
    this.pollIntervalMs = options.pollIntervalMs ?? 5000
    this.processMemoryLimitMb = options.processMemoryLimitMb
    this.sdkBufferBudgetMb = options.sdkBufferBudgetMb ?? options.maxMemoryMb
    this.getSdkBufferedBytes = options.getSdkBufferedBytes
    this.memoryUsage = options.memoryUsage
    this.probes = options.probes
  }

  configure(options: Partial<MemoryPressureOptions>): void {
    if (options.processMemoryLimitMb !== undefined) {
      this.processMemoryLimitMb = options.processMemoryLimitMb
    }
    const nextBudget = options.sdkBufferBudgetMb ?? options.maxMemoryMb
    if (nextBudget !== undefined) {
      this.sdkBufferBudgetMb = nextBudget
    }
    if (options.getSdkBufferedBytes !== undefined) {
      this.getSdkBufferedBytes = options.getSdkBufferedBytes
    }
  }

  /** Start monitoring memory pressure. */
  start(): void {
    if (this.timer) return

    this.timer = setInterval(() => {
      this.check()
    }, this.pollIntervalMs)

    // Don't hold the process open just for memory monitoring
    this.timer.unref()
  }

  /** Stop monitoring. */
  stop(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
  }

  /** Get current memory pressure state without emitting events. */
  getState(): MemoryPressureState {
    const mem = this.memoryUsage ? this.memoryUsage() : process.memoryUsage()
    const heapUsedMb = mem.heapUsed / (1024 * 1024)
    const heapTotalMb = mem.heapTotal / (1024 * 1024)
    const rssMb = mem.rss / (1024 * 1024)
    const heapUtilization = mem.heapTotal > 0 ? mem.heapUsed / mem.heapTotal : 0

    const detected = detectProcessMemoryLimits(this.probes)
    const hasExplicitProcessLimit =
      this.processMemoryLimitMb !== undefined &&
      Number.isFinite(this.processMemoryLimitMb) &&
      this.processMemoryLimitMb > 0

    const rssLimitMb: number | null = hasExplicitProcessLimit
      ? this.processMemoryLimitMb!
      : detected.processLimitMb
    const limitSource: MemoryDetectionSource | 'explicit' | null = hasExplicitProcessLimit
      ? 'explicit'
      : detected.processLimitSource
    const v8HeapLimitMb: number | null = detected.v8HeapLimitMb

    const rssUtilization = rssLimitMb !== null && rssLimitMb > 0 ? rssMb / rssLimitMb : 0
    const heapLimitUtilization = v8HeapLimitMb !== null && v8HeapLimitMb > 0 ? heapUsedMb / v8HeapLimitMb : 0

    const rssIsBinding = rssLimitMb !== null && rssLimitMb > 0 && rssUtilization >= heapLimitUtilization
    const effectiveLimitMb = rssIsBinding
      ? rssLimitMb
      : (v8HeapLimitMb ?? rssLimitMb ?? 0)
    const effectiveUtilization = Math.max(rssUtilization, heapLimitUtilization)

    let sdkBufferUsedMb = 0
    if (this.getSdkBufferedBytes) {
      try {
        const rawBytes = this.getSdkBufferedBytes()
        if (typeof rawBytes === 'number' && Number.isFinite(rawBytes) && rawBytes > 0) {
          sdkBufferUsedMb = rawBytes / (1024 * 1024)
        }
      } catch {
        sdkBufferUsedMb = 0
      }
    }
    const sdkBufferBudgetMb =
      this.sdkBufferBudgetMb !== undefined &&
      Number.isFinite(this.sdkBufferBudgetMb) &&
      this.sdkBufferBudgetMb > 0
        ? this.sdkBufferBudgetMb
        : null
    const sdkBufferUtilization = sdkBufferBudgetMb !== null ? sdkBufferUsedMb / sdkBufferBudgetMb : 0

    // Compute process memory pressure level with hysteresis
    let level: PressureLevel = this.lastLevel

    if (this.lastLevel === 'critical') {
      if (effectiveUtilization < this.criticalExitThreshold) {
        level = effectiveUtilization >= this.elevatedThreshold ? 'elevated' : 'normal'
      }
    } else if (this.lastLevel === 'elevated') {
      if (effectiveUtilization >= this.criticalThreshold) {
        level = 'critical'
      } else if (effectiveUtilization < this.elevatedExitThreshold) {
        level = 'normal'
      }
    } else {
      if (effectiveUtilization >= this.criticalThreshold) {
        level = 'critical'
      } else if (effectiveUtilization >= this.elevatedThreshold) {
        level = 'elevated'
      }
    }

    const previousLevel = this.lastLevel
    this.lastLevel = level

    const state: MemoryPressureState = {
      level,
      heapUsedMb,
      heapTotalMb,
      rssMb,
      heapUtilization,
      effectiveLimitMb,
      effectiveUtilization,
      rssLimitMb,
      v8HeapLimitMb,
      rssUtilization,
      heapLimitUtilization,
      limitSource,
      sdkBufferUsedMb,
      sdkBufferBudgetMb,
      sdkBufferUtilization,
    }

    if (level !== previousLevel && this.listenerCount('pressure') > 0) {
      try {
        this.emit('pressure', state)
      } catch {}
    }

    return state
  }

  /** Returns true if the process is under elevated or critical memory pressure. */
  isUnderPressure(): boolean {
    return this.getState().level !== 'normal'
  }

  /**
   * Check if an event should be accepted based on memory pressure and priority.
   */
  shouldAcceptEvent(priority: EventPriority): boolean {
    const level = this.getState().level
    switch (level) {
      case 'normal':
        return true
      case 'elevated':
        return priority !== 'normal'
      case 'critical':
        return priority === 'critical'
    }
  }

  /** Convenience method to register a pressure change callback. */
  onPressureChange(callback: (state: MemoryPressureState) => void): void {
    this.on('pressure', callback)
  }

  /** Update the SDK buffer budget (MB). Never used as a process RSS ceiling. */
  setMaxMemoryMb(maxMemoryMb: number): void {
    this.sdkBufferBudgetMb = maxMemoryMb
  }

  /** Update the SDK buffer budget (MB). */
  setSdkBufferBudgetMb(budgetMb: number): void {
    this.sdkBufferBudgetMb = budgetMb
  }

  /** Override the process/container RSS limit (MB). */
  setProcessMemoryLimitMb(limitMb: number | undefined): void {
    this.processMemoryLimitMb = limitMb
  }

  private check(): void {
    this.getState()
  }
}

export type EventPriority = 'critical' | 'high' | 'normal'

/**
 * Get current process memory pressure level without needing a monitor instance.
 * Compares RSS against full container/OS limit and heapUsed against V8 heap limit.
 */
export function getMemoryPressureLevel(): PressureLevel {
  const mem = process.memoryUsage()
  const heapUsedMb = mem.heapUsed / (1024 * 1024)
  const rssMb = mem.rss / (1024 * 1024)
  const limits = detectProcessMemoryLimits()
  const rssUtil = limits.processLimitMb !== null && limits.processLimitMb > 0
    ? rssMb / limits.processLimitMb
    : 0
  const heapUtil = limits.v8HeapLimitMb !== null && limits.v8HeapLimitMb > 0
    ? heapUsedMb / limits.v8HeapLimitMb
    : 0

  const utilization = Math.max(rssUtil, heapUtil)
  if (utilization >= 0.88) return 'critical'
  if (utilization >= 0.70) return 'elevated'
  return 'normal'
}
