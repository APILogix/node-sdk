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
  adaptivePressure: () => adaptivePressure
});
module.exports = __toCommonJS(adaptive_pressure_exports);
var import_backpressure = require("./backpressure.js");
var import_event_loop_lag = require("./event-loop-lag.js");
var import_logger = require("./logger.js");
var import_node_perf_hooks = require("node:perf_hooks");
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
  // GC tracking
  gcObserver = null;
  gcTimeMs = 0;
  gcWindowStart = 0;
  constructor(options = {}) {
    this.pollIntervalMs = options.pollIntervalMs ?? 1e3;
    this.getQueueUtilization = options.getQueueUtilization ?? (() => 0);
    this.options = {
      runtimeMetrics: options.runtimeMetrics ?? true,
      eventLoopMonitoring: options.eventLoopMonitoring ?? true,
      gcMonitoring: options.gcMonitoring ?? true,
      protectApplication: options.protectApplication ?? false
    };
    this.memoryMonitor = new import_backpressure.MemoryPressureMonitor({
      pollIntervalMs: this.pollIntervalMs,
      maxMemoryMb: options.maxMemoryMb
    });
    this.lagMonitor = new import_event_loop_lag.EventLoopLagMonitor({ emitIntervalMs: this.pollIntervalMs });
    this.lastSnapshot = {
      level: "normal",
      state: "HEALTHY",
      memoryLevel: "normal",
      effectiveMemoryUtilization: 0,
      eventLoopLagMs: 0,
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
    this.gcWindowStart = Date.now();
    this.previousElu = import_node_perf_hooks.performance.eventLoopUtilization();
    this.lastEluAt = import_node_perf_hooks.performance.now();
    this.consecutiveHighElu = 0;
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
    this.levelChangeCallbacks = [];
  }
  /** Reset all monitoring state (useful after init warmup). */
  resetWarmup() {
    this.lagMonitor.reset();
    this.gcTimeMs = 0;
    this.gcWindowStart = Date.now();
    this.currentState = "HEALTHY";
    this.recoveryCycles = 0;
    this.previousElu = this.timer ? import_node_perf_hooks.performance.eventLoopUtilization() : void 0;
    this.lastEluAt = this.timer ? import_node_perf_hooks.performance.now() : 0;
    this.consecutiveHighElu = 0;
    this.lastSnapshot = {
      ...this.lastSnapshot,
      level: "normal",
      state: "HEALTHY",
      eventLoopLagMs: 0,
      eventLoopUtilization: 0,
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
    if (options.maxMemoryMb !== void 0) {
      this.setMaxMemoryMb(options.maxMemoryMb);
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
    const now = Date.now();
    const currentLagMs = this.options.eventLoopMonitoring ? this.lagMonitor.getStats()?.p99 ?? 0 : 0;
    const eventLoopUtilization = this.readEventLoopUtilization();
    if (eventLoopUtilization >= 0.97) this.consecutiveHighElu++;
    else this.consecutiveHighElu = 0;
    let gcPressure = 0;
    if (this.options.gcMonitoring) {
      const gcWindowDuration = Math.max(500, now - this.gcWindowStart);
      gcPressure = this.gcTimeMs / gcWindowDuration * 100;
      this.gcTimeMs = 0;
      this.gcWindowStart = now;
    } else {
      this.gcTimeMs = 0;
      this.gcWindowStart = now;
    }
    const memoryState = this.options.runtimeMetrics || this.options.protectApplication ? this.memoryMonitor.getState() : {
      level: "normal",
      heapUsedMb: 0,
      heapTotalMb: 0,
      rssMb: 0,
      heapUtilization: 0,
      effectiveLimitMb: 1024,
      effectiveUtilization: 0
    };
    let queueUtil = 0;
    try {
      queueUtil = this.getQueueUtilization();
    } catch {
      queueUtil = 0;
    }
    const memoryScore = scoreMemory(memoryState.effectiveUtilization, memoryState.level);
    const lagScore = scoreLag(currentLagMs);
    const queueScore = scoreQueue(queueUtil);
    const gcScore = scoreGC(gcPressure);
    const compositeScore = Math.max(
      memoryScore,
      lagScore,
      scoreEventLoopUtilization(eventLoopUtilization, this.consecutiveHighElu),
      queueScore,
      gcScore
    );
    const nextState = this.evaluateStateWithHysteresis(compositeScore);
    const stateChanged = nextState !== this.currentState;
    if (stateChanged) {
      const previousState = this.currentState;
      this.currentState = nextState;
      this.transitionCount++;
      if (nextState === "RECOVERING") this.recoveryTransitionCount++;
      (0, import_logger.getLogger)().info("[AdaptivePressure] Pressure state changed", {
        from: previousState,
        to: nextState,
        score: compositeScore,
        memoryUtil: `${(memoryState.effectiveUtilization * 100).toFixed(1)}%`,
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
        if (score >= ENTER_CRITICAL_SCORE) return "CRITICAL";
        if (score >= ENTER_PRESSURE_SCORE) return "PRESSURED";
        this.recoveryCycles++;
        if (score < EXIT_ELEVATED_SCORE && this.recoveryCycles >= 2) {
          this.recoveryCycles = 0;
          return "HEALTHY";
        }
        if (score < EXIT_PRESSURE_SCORE && this.recoveryCycles >= 2) {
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
          this.gcTimeMs += entry.duration;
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
  adaptivePressure
});
