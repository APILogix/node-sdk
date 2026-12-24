"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);
var event_loop_lag_exports = {};
__export(event_loop_lag_exports, {
  EventLoopLagMonitor: () => EventLoopLagMonitor
});
module.exports = __toCommonJS(event_loop_lag_exports);
var import_events = require("events");
var import_perf_hooks = require("perf_hooks");
class EventLoopLagMonitor extends import_events.EventEmitter {
  emitIntervalMs;
  resolutionMs;
  histogram = null;
  timer = null;
  constructor(options = {}) {
    super();
    this.emitIntervalMs = options.emitIntervalMs ?? 1e4;
    if (options.resolutionMs !== void 0 && options.resolutionMs > 0) {
      this.resolutionMs = Math.max(1, Math.min(1e3, Math.floor(options.resolutionMs)));
    } else if (options.resolutionNs !== void 0 && options.resolutionNs > 0) {
      this.resolutionMs = options.resolutionNs >= 1e6 ? Math.max(1, Math.min(1e3, Math.floor(options.resolutionNs / 1e6))) : Math.max(1, Math.min(1e3, Math.floor(options.resolutionNs)));
    } else {
      this.resolutionMs = 20;
    }
  }
  /** Start monitoring the event loop. */
  start() {
    if (this.histogram) return;
    try {
      this.histogram = (0, import_perf_hooks.monitorEventLoopDelay)({ resolution: this.resolutionMs });
      this.histogram.enable();
    } catch {
      this.histogram = null;
      return;
    }
    this.timer = setInterval(() => {
      try {
        this.emitStats();
      } catch {
      }
    }, this.emitIntervalMs);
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
    if (!this.histogram) return null;
    return this.extractHistogramStats(this.histogram);
  }
  /** Returns true if event loop lag p99 exceeds the given threshold (ms). */
  isLagging(thresholdMs) {
    const stats = this.getStats();
    if (!stats) return false;
    return stats.p99 > thresholdMs;
  }
  emitStats() {
    const stats = this.getStats();
    if (!stats) return;
    this.emit("lag", stats);
    this.histogram?.reset();
  }
  extractHistogramStats(h) {
    return this.readHistogram(h);
  }
  lastStats = null;
  readHistogram(h) {
    const nsToMs = (ns) => {
      if (!Number.isFinite(ns) || ns < 0 || ns > 36e11) return 0;
      return Math.round(ns / 1e6 * 100) / 100;
    };
    const minRaw = h.min;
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
      stddev: nsToMs(h.stddev)
    };
    this.lastStats = stats;
    return stats;
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  EventLoopLagMonitor
});
