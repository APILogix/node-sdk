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
import { EventEmitter } from 'events';
import { monitorEventLoopDelay } from 'perf_hooks';
/**
 * Monitors the Node.js event loop delay using a high-resolution histogram.
 *
 * Emits:
 *   'lag' → { min, max, mean, p50, p90, p95, p99, stddev } (all in ms)
 */
export class EventLoopLagMonitor extends EventEmitter {
    emitIntervalMs;
    resolutionMs;
    histogram = null;
    timer = null;
    constructor(options = {}) {
        super();
        this.emitIntervalMs = options.emitIntervalMs ?? 10_000;
        // Node.js perf_hooks.monitorEventLoopDelay({ resolution }) expects MILLISECONDS (default: 10).
        // Normalize resolutionNs if passed (e.g. 20_000_000 ns -> 20 ms).
        if (options.resolutionMs !== undefined && options.resolutionMs > 0) {
            this.resolutionMs = Math.max(1, Math.min(1000, Math.floor(options.resolutionMs)));
        }
        else if (options.resolutionNs !== undefined && options.resolutionNs > 0) {
            this.resolutionMs = options.resolutionNs >= 1_000_000
                ? Math.max(1, Math.min(1000, Math.floor(options.resolutionNs / 1_000_000)))
                : Math.max(1, Math.min(1000, Math.floor(options.resolutionNs)));
        }
        else {
            this.resolutionMs = 20;
        }
    }
    /** Start monitoring the event loop. */
    start() {
        if (this.histogram)
            return;
        try {
            this.histogram = monitorEventLoopDelay({ resolution: this.resolutionMs });
            this.histogram.enable();
        }
        catch {
            this.histogram = null;
            return;
        }
        this.timer = setInterval(() => {
            try {
                this.emitStats();
            }
            catch { }
        }, this.emitIntervalMs);
        // Don't hold the process open for monitoring
        this.timer.unref();
    }
    /** Stop monitoring and clean up. */
    stop() {
        if (this.histogram) {
            this.histogram.disable();
            this.histogram = null;
        }
        if (this.timer) {
            clearInterval(this.timer);
            this.timer = null;
        }
    }
    /** Reset the histogram to clear startup/warmup outliers. */
    reset() {
        this.lastStats = null;
        if (this.histogram) {
            this.histogram.reset();
        }
    }
    /** Get current lag stats without emitting an event. */
    getStats() {
        if (!this.histogram)
            return null;
        return this.extractHistogramStats(this.histogram);
    }
    /** Returns true if event loop lag p99 exceeds the given threshold (ms). */
    isLagging(thresholdMs) {
        const stats = this.getStats();
        if (!stats)
            return false;
        return stats.p99 > thresholdMs;
    }
    emitStats() {
        const stats = this.getStats();
        if (!stats)
            return;
        this.emit('lag', stats);
        // Reset histogram for the next interval so stats are per-window
        this.histogram?.reset();
    }
    extractHistogramStats(h) {
        return this.readHistogram(h);
    }
    lastStats = null;
    readHistogram(h) {
        const nsToMs = (ns) => {
            if (!Number.isFinite(ns) || ns < 0 || ns > 3_600_000_000_000)
                return 0;
            return Math.round((ns / 1_000_000) * 100) / 100;
        };
        const minRaw = h.min;
        // When count === 0, perf_hooks reports min as 9223372036854776000 (2^63 - 1) and mean as NaN
        if (!Number.isFinite(h.mean) || minRaw > h.max || h.mean < 0) {
            return this.lastStats ?? { min: 0, max: 0, mean: 0, p50: 0, p90: 0, p95: 0, p99: 0, stddev: 0 };
        }
        const stats = {
            min: nsToMs(minRaw),
            max: nsToMs(h.max),
            mean: nsToMs(h.mean),
            p50: nsToMs(h.percentile(50)),
            p90: nsToMs(h.percentile(90)),
            p95: nsToMs(h.percentile(95)),
            p99: nsToMs(h.percentile(99)),
            stddev: nsToMs(h.stddev),
        };
        this.lastStats = stats;
        return stats;
    }
}
