/**
 * Event Loop Lag Monitor — tracks Node.js event loop latency using
 * the built-in `perf_hooks.monitorEventLoopDelay` API.
 *
 * This is critical for observability: high event loop lag indicates
 * CPU saturation, blocking I/O, or GC pauses that degrade application
 * performance.
 *
 * Usage:
 *   const monitor = new EventLoopLagMonitor({ emitIntervalMs: 10_000 })
 *   monitor.start()
 *   monitor.on('lag', (stats) => captureMetric('event_loop.lag_ms', stats.p99))
 *   // ...
 *   monitor.stop()
 */

import { EventEmitter } from 'events'
import { monitorEventLoopDelay, type IntervalHistogram } from 'perf_hooks'

export interface EventLoopLagStats {
  /** Minimum lag in milliseconds */
  readonly min: number
  /** Maximum lag in milliseconds */
  readonly max: number
  /** Mean lag in milliseconds */
  readonly mean: number
  /** 50th percentile (median) lag in milliseconds */
  readonly p50: number
  /** 90th percentile lag in milliseconds */
  readonly p90: number
  /** 95th percentile lag in milliseconds */
  readonly p95: number
  /** 99th percentile lag in milliseconds */
  readonly p99: number
  /** Standard deviation in milliseconds */
  readonly stddev: number
}

export interface EventLoopLagOptions {
  /** How often to emit 'lag' events (milliseconds). Default: 10000 */
  readonly emitIntervalMs?: number
  /** Resolution for the histogram in milliseconds. Default: 20 */
  readonly resolutionMs?: number
  /** Legacy resolution option. Automatically normalized to milliseconds. */
  readonly resolutionNs?: number
  /** Whether to run an internal emit+reset timer. Set false when another owner calls readAndReset(). Default: true */
  readonly autoEmit?: boolean
}

/**
 * Monitors the Node.js event loop delay using a high-resolution histogram.
 *
 * Emits:
 *   'lag' → { min, max, mean, p50, p90, p95, p99, stddev } (all in ms)
 */
export class EventLoopLagMonitor extends EventEmitter {
  private readonly emitIntervalMs: number
  private readonly resolutionMs: number
  private readonly autoEmit: boolean
  private histogram: IntervalHistogram | null = null
  private timer: NodeJS.Timeout | null = null

  constructor(options: EventLoopLagOptions = {}) {
    super()
    this.emitIntervalMs = options.emitIntervalMs ?? 10_000
    this.autoEmit = options.autoEmit ?? true

    // Node.js perf_hooks.monitorEventLoopDelay({ resolution }) expects MILLISECONDS (default: 10).
    // Normalize resolutionNs if passed (e.g. 20_000_000 ns -> 20 ms).
    if (options.resolutionMs !== undefined && options.resolutionMs > 0) {
      this.resolutionMs = Math.max(1, Math.min(1000, Math.floor(options.resolutionMs)))
    } else if (options.resolutionNs !== undefined && options.resolutionNs > 0) {
      this.resolutionMs = options.resolutionNs >= 1_000_000
        ? Math.max(1, Math.min(1000, Math.floor(options.resolutionNs / 1_000_000)))
        : Math.max(1, Math.min(1000, Math.floor(options.resolutionNs)))
    } else {
      this.resolutionMs = 20
    }
  }

  /** Start monitoring the event loop. */
  start(): void {
    if (this.histogram) return

    try {
      this.histogram = monitorEventLoopDelay({ resolution: this.resolutionMs })
      this.histogram.enable()
    } catch {
      this.histogram = null
      return
    }

    if (this.autoEmit) {
      this.timer = setInterval(() => {
        try {
          this.emitStats()
        } catch {}
      }, this.emitIntervalMs)

      // Don't hold the process open for monitoring
      this.timer.unref()
    }
  }

  /** Stop monitoring and clean up. */
  stop(): void {
    if (this.histogram) {
      this.histogram.disable()
      this.histogram = null
    }
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
  }

  /** Reset the histogram to clear startup/warmup outliers. */
  reset(): void {
    this.lastStats = null
    if (this.histogram) {
      this.histogram.reset()
    }
  }

  /**
   * Read the current window's lag stats and immediately reset the histogram.
   * Returns null ("unknown") when no samples were collected — never returns 0 or stale stats.
   */
  readAndReset(): EventLoopLagStats | null {
    if (!this.histogram) return null
    const stats = this.readHistogramOrNull(this.histogram)
    try {
      this.histogram.reset()
    } catch {}
    if (stats) {
      this.lastStats = stats
      if (this.listenerCount('lag') > 0) {
        try { this.emit('lag', stats) } catch {}
      }
    }
    return stats
  }

  /** Get current lag stats without emitting an event. */
  getStats(): EventLoopLagStats | null {
    if (!this.histogram) return null
    return this.readHistogramOrNull(this.histogram)
  }

  /** Returns true if event loop lag p99 exceeds the given threshold (ms). */
  isLagging(thresholdMs: number): boolean {
    const stats = this.getStats()
    if (!stats) return false
    return stats.p99 > thresholdMs
  }

  private emitStats(): void {
    const stats = this.readAndReset()
    if (!stats) return
  }

  private lastStats: EventLoopLagStats | null = null

  private readHistogramOrNull(h: IntervalHistogram): EventLoopLagStats | null {
    const nsToMs = (ns: number): number => {
      if (!Number.isFinite(ns) || ns < 0 || ns > 3_600_000_000_000) return 0
      return Math.round((ns / 1_000_000) * 100) / 100
    }
    const minRaw = h.min
    // When count === 0, perf_hooks reports min as 2^63 - 1 and mean as NaN.
    // Return null ("unknown") instead of 0 or stale cached stats.
    if (!Number.isFinite(h.mean) || minRaw > h.max || h.mean < 0) {
      return null
    }
    return {
      min: nsToMs(minRaw),
      max: nsToMs(h.max),
      mean: nsToMs(h.mean),
      p50: nsToMs(h.percentile(50)),
      p90: nsToMs(h.percentile(90)),
      p95: nsToMs(h.percentile(95)),
      p99: nsToMs(h.percentile(99)),
      stddev: nsToMs(h.stddev),
    }
  }
}
