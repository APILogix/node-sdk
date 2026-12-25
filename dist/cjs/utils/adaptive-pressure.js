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
var adaptive_pressure_exports = {};
__export(adaptive_pressure_exports, {
  AdaptivePressureMonitor: () => AdaptivePressureMonitor,
  DEFAULT_POLL_INTERVAL_MS: () => DEFAULT_POLL_INTERVAL_MS,
  DEFAULT_REQUIRED_CONSECUTIVE_BAD_SAMPLES: () => DEFAULT_REQUIRED_CONSECUTIVE_BAD_SAMPLES,
  DEFAULT_WARMUP_MS: () => DEFAULT_WARMUP_MS,
  adaptivePressure: () => adaptivePressure,
  mergeAndClipGcIntervals: () => mergeAndClipGcIntervals
});
module.exports = __toCommonJS(adaptive_pressure_exports);
var import_backpressure = require("./backpressure.js");
var import_event_loop_lag = require("./event-loop-lag.js");
var import_logger = require("./logger.js");
var import_node_perf_hooks = require("node:perf_hooks");
const DEFAULT_POLL_INTERVAL_MS = 1e3;
const DEFAULT_WARMUP_MS = 5e3;
const DEFAULT_REQUIRED_CONSECUTIVE_BAD_SAMPLES = 3;
function mergeAndClipGcIntervals(intervals, windowStart, windowEnd) {
  if (intervals.length === 0 || windowEnd <= windowStart) return 0;
  const clipped = [];
  for (const iv of intervals) {
    const start = Math.max(windowStart, iv.start);
    const end = Math.min(windowEnd, iv.end);
    if (end > start) clipped.push({ start, end });
  }
  if (clipped.length === 0) return 0;
  clipped.sort((a, b) => a.start - b.start);
  let mergedMs = 0;
  let curStart = clipped[0].start;
  let curEnd = clipped[0].end;
  for (let i = 1; i < clipped.length; i++) {
    const next = clipped[i];
    if (next.start <= curEnd) {
      if (next.end > curEnd) curEnd = next.end;
    } else {
      mergedMs += curEnd - curStart;
      curStart = next.start;
      curEnd = next.end;
    }
  }
  mergedMs += curEnd - curStart;
  return mergedMs;
}
const ENTER_ELEVATED_SCORE = 35;
const EXIT_ELEVATED_SCORE = 22;
const ENTER_PRESSURE_SCORE = 55;
const EXIT_PRESSURE_SCORE = 42;
const ENTER_CRITICAL_SCORE = 78;
const EXIT_CRITICAL_SCORE = 60;
class AdaptivePressureMonitor {
  pollIntervalMs;
  getQueueUtilization;
  memoryMonitor;
  options;
  timer = null;
  currentState = "HEALTHY";
  recoveryCycles = 0;
  transitionCount = 0;
  recoveryTransitionCount = 0;
  lastSnapshot;
  levelChangeCallbacks = [];
  // High-precision event loop lag via perf_hooks histogram
  lagMonitor;
  previousElu;
  lastEluAt = 0;
  consecutiveHighElu = 0;
  consecutiveBadRuntimeSamples = 0;
  warmupMs;
  requiredConsecutiveBadSamples;
  warmupUntilMs = 0;
  // GC tracking (monotonic performance.now() clock, merged & clipped to poll window)
  gcObserver = null;
  gcIntervals = [];
  gcWindowStart = 0;
  constructor(options = {}) {
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    this.warmupMs = options.warmupMs ?? DEFAULT_WARMUP_MS;
    this.requiredConsecutiveBadSamples = Math.max(1, options.requiredConsecutiveBadSamples ?? DEFAULT_REQUIRED_CONSECUTIVE_BAD_SAMPLES);
    this.getQueueUtilization = options.getQueueUtilization ?? (() => 0);
    this.options = {
      runtimeMetrics: options.runtimeMetrics ?? true,
      eventLoopMonitoring: options.eventLoopMonitoring ?? true,
      gcMonitoring: options.gcMonitoring ?? true,
      protectApplication: options.protectApplication ?? false
    };
    this.memoryMonitor = new import_backpressure.MemoryPressureMonitor({
      pollIntervalMs: this.pollIntervalMs,
      sdkBufferBudgetMb: options.sdkBufferBudgetMb ?? options.maxMemoryMb,
      getSdkBufferedBytes: options.getSdkBufferedBytes,
      processMemoryLimitMb: options.processMemoryLimitMb
    });
    this.lagMonitor = new import_event_loop_lag.EventLoopLagMonitor({ emitIntervalMs: this.pollIntervalMs, autoEmit: false });
    this.lastSnapshot = {
      level: "normal",
      state: "HEALTHY",
      memoryLevel: "normal",
      effectiveMemoryUtilization: 0,
      sdkBufferUtilization: 0,
      eventLoopLagMs: null,
      eventLoopUtilization: 0,
      queueUtilization: 0,
      gcPressure: 0,
      score: 0,
      transitions: 0
    };
  }
  start() {
    if (this.timer) return;
    if (this.options.runtimeMetrics) {
      this.memoryMonitor.start();
    }
    if (this.options.eventLoopMonitoring) {
      this.lagMonitor.start();
    }
    if (this.options.gcMonitoring) {
      this.startGCTracking();
    }
    const nowPerf = import_node_perf_hooks.performance.now();
    this.gcWindowStart = nowPerf;
    this.gcIntervals = [];
    this.warmupUntilMs = nowPerf + this.warmupMs;
    this.previousElu = import_node_perf_hooks.performance.eventLoopUtilization();
    this.lastEluAt = nowPerf;
    this.consecutiveHighElu = 0;
    this.consecutiveBadRuntimeSamples = 0;
    this.timer = setInterval(() => {
      try {
        this.poll();
      } catch {
      }
    }, this.pollIntervalMs);
    this.timer.unref();
  }
  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.memoryMonitor.stop();
    this.lagMonitor.stop();
    this.stopGCTracking();
    this.previousElu = void 0;
    this.lastEluAt = 0;
    this.consecutiveHighElu = 0;
    this.consecutiveBadRuntimeSamples = 0;
    this.gcIntervals = [];
    this.levelChangeCallbacks = [];
  }
  /** Reset all monitoring state (useful after init warmup). */
  resetWarmup() {
    const nowPerf = import_node_perf_hooks.performance.now();
    this.lagMonitor.reset();
    this.gcIntervals = [];
    this.gcWindowStart = nowPerf;
    this.warmupUntilMs = nowPerf + this.warmupMs;
    this.currentState = "HEALTHY";
    this.recoveryCycles = 0;
    this.previousElu = this.timer ? import_node_perf_hooks.performance.eventLoopUtilization() : void 0;
    this.lastEluAt = this.timer ? nowPerf : 0;
    this.consecutiveHighElu = 0;
    this.consecutiveBadRuntimeSamples = 0;
    this.lastSnapshot = {
      ...this.lastSnapshot,
      level: "normal",
      state: "HEALTHY",
      eventLoopLagMs: null,
      eventLoopUtilization: 0,
      gcPressure: 0,
      score: 0
    };
  }
  configure(options) {
    if (options.getQueueUtilization !== void 0) {
      this.getQueueUtilization = options.getQueueUtilization;
    }
    if (options.runtimeMetrics !== void 0) {
      this.options.runtimeMetrics = options.runtimeMetrics;
    }
    if (options.eventLoopMonitoring !== void 0) {
      this.options.eventLoopMonitoring = options.eventLoopMonitoring;
    }
    if (options.gcMonitoring !== void 0) {
      this.options.gcMonitoring = options.gcMonitoring;
    }
    if (options.protectApplication !== void 0) this.options.protectApplication = options.protectApplication;
    if (options.sdkBufferBudgetMb !== void 0 || options.maxMemoryMb !== void 0 || options.getSdkBufferedBytes !== void 0 || options.processMemoryLimitMb !== void 0) {
      this.memoryMonitor.configure({
        ...options.sdkBufferBudgetMb !== void 0 ? { sdkBufferBudgetMb: options.sdkBufferBudgetMb } : {},
        ...options.maxMemoryMb !== void 0 ? { maxMemoryMb: options.maxMemoryMb } : {},
        ...options.getSdkBufferedBytes !== void 0 ? { getSdkBufferedBytes: options.getSdkBufferedBytes } : {},
        ...options.processMemoryLimitMb !== void 0 ? { processMemoryLimitMb: options.processMemoryLimitMb } : {}
      });
    }
    if (this.timer) {
      if (this.options.runtimeMetrics) {
        this.memoryMonitor.start();
      } else {
        this.memoryMonitor.stop();
      }
      if (this.options.eventLoopMonitoring) {
        this.lagMonitor.start();
      } else {
        this.lagMonitor.stop();
      }
      if (this.options.gcMonitoring) {
        this.startGCTracking();
      } else {
        this.stopGCTracking();
      }
    }
  }
  getSnapshot() {
    return this.lastSnapshot;
  }
  getState() {
    return this.currentState;
  }
  /** Backward-compatible level getter returning 'normal' | 'elevated' | 'high' | 'critical'. */
  getLevel() {
    switch (this.currentState) {
      case "HEALTHY":
        return "normal";
      case "ELEVATED":
        return "elevated";
      case "PRESSURED":
        return "high";
      case "CRITICAL":
        return "critical";
      case "RECOVERING":
        return "elevated";
    }
  }
  setMaxMemoryMb(maxMemoryMb) {
    this.memoryMonitor.setMaxMemoryMb(maxMemoryMb);
  }
  /**
   * Determine if an event should be shed based on current pressure state.
   */
  shouldShed(priority) {
    switch (this.currentState) {
      case "HEALTHY":
        return false;
      case "ELEVATED":
        return false;
      case "PRESSURED":
        return priority === "normal";
      case "CRITICAL":
        return priority !== "critical";
      case "RECOVERING":
        return priority === "normal";
    }
  }
  onLevelChange(callback) {
    this.levelChangeCallbacks.push(callback);
  }
  // ─── Internal Engine ──────────────────────────────────────────────────────
  poll() {
    const nowPerf = import_node_perf_hooks.performance.now();
    const inWarmup = nowPerf < this.warmupUntilMs;
    const lagStats = this.options.eventLoopMonitoring ? typeof this.lagMonitor.readAndReset === "function" ? this.lagMonitor.readAndReset() : this.lagMonitor.getStats() : null;
    const currentLagMs = lagStats ? lagStats.p99 : null;
    const eventLoopUtilization = this.readEventLoopUtilization();
    let gcPressure = 0;
    if (this.options.gcMonitoring) {
      const windowStart = this.gcWindowStart > 0 ? this.gcWindowStart : nowPerf - this.pollIntervalMs;
      const gcWindowDuration = Math.max(1, nowPerf - windowStart);
      const mergedGcMs = mergeAndClipGcIntervals(this.gcIntervals, windowStart, nowPerf);
      gcPressure = Math.min(100, mergedGcMs / gcWindowDuration * 100);
      this.gcIntervals = [];
      this.gcWindowStart = nowPerf;
    } else {
      this.gcIntervals = [];
      this.gcWindowStart = nowPerf;
    }
    const memoryState = this.options.runtimeMetrics || this.options.protectApplication ? this.memoryMonitor.getState() : {
      level: "normal",
      heapUsedMb: 0,
      heapTotalMb: 0,
      rssMb: 0,
      heapUtilization: 0,
      effectiveLimitMb: 0,
      effectiveUtilization: 0,
      rssLimitMb: null,
      v8HeapLimitMb: null,
      rssUtilization: 0,
      heapLimitUtilization: 0,
      limitSource: null,
      sdkBufferUsedMb: 0,
      sdkBufferBudgetMb: null,
      sdkBufferUtilization: 0
    };
    let queueUtil = 0;
    try {
      queueUtil = this.getQueueUtilization();
    } catch {
      queueUtil = 0;
    }
    const memoryScore = scoreMemory(memoryState.effectiveUtilization, memoryState.level);
    const sdkBufferScore = scoreSdkBuffer(memoryState.sdkBufferUtilization);
    const queueScore = scoreQueue(queueUtil);
    const safetyScore = Math.max(memoryScore, sdkBufferScore, queueScore);
    let runtimeScore = 0;
    if (!inWarmup) {
      const lagKnown = this.options.eventLoopMonitoring && currentLagMs !== null;
      const eluKnown = this.options.protectApplication && eventLoopUtilization > 0;
      const gcKnown = this.options.gcMonitoring;
      if (eluKnown) {
        if (eventLoopUtilization >= 0.97) this.consecutiveHighElu++;
        else this.consecutiveHighElu = 0;
      }
      const lagScore = lagKnown ? scoreLag(currentLagMs) : 0;
      const eluScore = eluKnown ? scoreEventLoopUtilization(eventLoopUtilization, this.consecutiveHighElu) : 0;
      const gcScore = gcKnown ? scoreGC(gcPressure) : 0;
      const rawRuntimeScore = Math.max(lagScore, eluScore, gcScore);
      if (lagKnown || eluKnown || gcKnown) {
        if (rawRuntimeScore >= ENTER_ELEVATED_SCORE) {
          this.consecutiveBadRuntimeSamples++;
        } else {
          this.consecutiveBadRuntimeSamples = 0;
        }
        if (this.consecutiveBadRuntimeSamples >= this.requiredConsecutiveBadSamples) {
          runtimeScore = rawRuntimeScore;
        }
      }
    } else {
      this.consecutiveHighElu = 0;
      this.consecutiveBadRuntimeSamples = 0;
    }
    const compositeScore = Math.max(safetyScore, runtimeScore);
    const nextState = this.evaluateStateWithHysteresis(compositeScore);
    const stateChanged = nextState !== this.currentState;
    if (stateChanged) {
      const previousState = this.currentState;
      this.currentState = nextState;
      this.transitionCount++;
      if (nextState === "RECOVERING") this.recoveryTransitionCount++;
      (0, import_logger.getLogger)().debug("[AdaptivePressure] Pressure state changed", {
        from: previousState,
        to: nextState,
        score: compositeScore,
        memoryUtil: `${(memoryState.effectiveUtilization * 100).toFixed(1)}%`,
        sdkBufferUtil: `${(memoryState.sdkBufferUtilization * 100).toFixed(1)}%`,
        lagMs: currentLagMs,
        eventLoopUtilization: `${(eventLoopUtilization * 100).toFixed(1)}%`,
        queueUtil: `${(queueUtil * 100).toFixed(1)}%`,
        gcPressure: `${gcPressure.toFixed(1)}%`
      });
    }
    this.lastSnapshot = {
      level: this.getLevel(),
      state: this.currentState,
      memoryLevel: memoryState.level,
      effectiveMemoryUtilization: memoryState.effectiveUtilization,
      sdkBufferUtilization: memoryState.sdkBufferUtilization,
      eventLoopLagMs: currentLagMs,
      eventLoopUtilization,
      queueUtilization: queueUtil,
      gcPressure,
      score: compositeScore,
      transitions: this.transitionCount
    };
    if (stateChanged) {
      for (const callback of this.levelChangeCallbacks) {
        try {
          callback(this.lastSnapshot);
        } catch {
        }
      }
    }
  }
  readEventLoopUtilization() {
    if (!this.options.protectApplication || !this.previousElu) return 0;
    const now = import_node_perf_hooks.performance.now();
    const minWindowMs = Math.min(500, this.pollIntervalMs * 0.5);
    if (now - this.lastEluAt < minWindowMs) return 0;
    const current = import_node_perf_hooks.performance.eventLoopUtilization();
    const delta = import_node_perf_hooks.performance.eventLoopUtilization(current, this.previousElu);
    this.previousElu = current;
    this.lastEluAt = now;
    return delta.utilization;
  }
  evaluateStateWithHysteresis(score) {
    const current = this.currentState;
    switch (current) {
      case "HEALTHY":
        if (score >= ENTER_CRITICAL_SCORE) return "CRITICAL";
        if (score >= ENTER_PRESSURE_SCORE) return "PRESSURED";
        if (score >= ENTER_ELEVATED_SCORE) return "ELEVATED";
        return "HEALTHY";
      case "ELEVATED":
        if (score >= ENTER_CRITICAL_SCORE) return "CRITICAL";
        if (score >= ENTER_PRESSURE_SCORE) return "PRESSURED";
        if (score < EXIT_ELEVATED_SCORE) return "HEALTHY";
        return "ELEVATED";
      case "PRESSURED":
        if (score >= ENTER_CRITICAL_SCORE) return "CRITICAL";
        if (score < EXIT_PRESSURE_SCORE) {
          return "RECOVERING";
        }
        return "PRESSURED";
      case "CRITICAL":
        if (score < EXIT_CRITICAL_SCORE) {
          this.recoveryCycles = 0;
          return "RECOVERING";
        }
        return "CRITICAL";
      case "RECOVERING":
        if (score >= ENTER_CRITICAL_SCORE) {
          this.recoveryCycles = 0;
          return "CRITICAL";
        }
        if (score >= ENTER_PRESSURE_SCORE) {
          this.recoveryCycles = 0;
          return "PRESSURED";
        }
        this.recoveryCycles++;
        if (score < EXIT_ELEVATED_SCORE && this.recoveryCycles >= 2) {
          this.recoveryCycles = 0;
          return "HEALTHY";
        }
        if (this.recoveryCycles >= 2) {
          this.recoveryCycles = 0;
          return "ELEVATED";
        }
        return "RECOVERING";
    }
  }
  startGCTracking() {
    if (this.gcObserver) return;
    try {
      this.gcObserver = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          if (entry.duration > 0) {
            this.gcIntervals.push({ start: entry.startTime, end: entry.startTime + entry.duration });
          }
        }
      });
      this.gcObserver.observe({ entryTypes: ["gc"] });
    } catch {
    }
  }
  stopGCTracking() {
    if (this.gcObserver) {
      this.gcObserver.disconnect();
      this.gcObserver = null;
    }
  }
}
function scoreMemory(effectiveUtil, level) {
  if (level === "critical" || effectiveUtil >= 0.88) return 85;
  if (level === "elevated" || effectiveUtil >= 0.7) return 60;
  if (effectiveUtil >= 0.55) return 30;
  return 0;
}
function scoreSdkBuffer(bufferUtil) {
  if (bufferUtil >= 0.88) return 85;
  if (bufferUtil >= 0.7) return 60;
  if (bufferUtil >= 0.55) return 30;
  return 0;
}
function scoreLag(lagMs) {
  if (lagMs < 50) return 0;
  if (lagMs < 100) return 20;
  if (lagMs < 150) return 60;
  return 85;
}
function scoreEventLoopUtilization(utilization, consecutiveHigh) {
  if (utilization >= 0.97 && consecutiveHigh >= 2) return 85;
  if (utilization >= 0.97) return 60;
  if (utilization >= 0.9) return 55;
  if (utilization >= 0.8) return 35;
  return 0;
}
function scoreQueue(utilization) {
  if (utilization < 0.5) return 0;
  if (utilization < 0.75) return 25;
  if (utilization < 0.9) return 50;
  return 80;
}
function scoreGC(gcPercent) {
  if (gcPercent < 10) return 0;
  if (gcPercent < 25) return 25;
  return 50;
}
const adaptivePressure = new AdaptivePressureMonitor();
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  AdaptivePressureMonitor,
  DEFAULT_POLL_INTERVAL_MS,
  DEFAULT_REQUIRED_CONSECUTIVE_BAD_SAMPLES,
  DEFAULT_WARMUP_MS,
  adaptivePressure,
  mergeAndClipGcIntervals
});
