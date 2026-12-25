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
var backpressure_exports = {};
__export(backpressure_exports, {
  MemoryPressureMonitor: () => MemoryPressureMonitor,
  getMemoryPressureLevel: () => getMemoryPressureLevel
});
module.exports = __toCommonJS(backpressure_exports);
var import_events = require("events");
var import_memory_detector = require("./memory-detector.js");
class MemoryPressureMonitor extends import_events.EventEmitter {
  elevatedThreshold;
  criticalThreshold;
  elevatedExitThreshold;
  criticalExitThreshold;
  pollIntervalMs;
  processMemoryLimitMb;
  sdkBufferBudgetMb;
  getSdkBufferedBytes;
  memoryUsage;
  probes;
  timer = null;
  lastLevel = "normal";
  constructor(options = {}) {
    super();
    this.elevatedThreshold = options.elevatedThreshold ?? 0.7;
    this.criticalThreshold = options.criticalThreshold ?? 0.88;
    this.elevatedExitThreshold = options.elevatedExitThreshold ?? 0.6;
    this.criticalExitThreshold = options.criticalExitThreshold ?? 0.75;
    this.pollIntervalMs = options.pollIntervalMs ?? 5e3;
    this.processMemoryLimitMb = options.processMemoryLimitMb;
    this.sdkBufferBudgetMb = options.sdkBufferBudgetMb ?? options.maxMemoryMb;
    this.getSdkBufferedBytes = options.getSdkBufferedBytes;
    this.memoryUsage = options.memoryUsage;
    this.probes = options.probes;
  }
  configure(options) {
    if (options.processMemoryLimitMb !== void 0) {
      this.processMemoryLimitMb = options.processMemoryLimitMb;
    }
    const nextBudget = options.sdkBufferBudgetMb ?? options.maxMemoryMb;
    if (nextBudget !== void 0) {
      this.sdkBufferBudgetMb = nextBudget;
    }
    if (options.getSdkBufferedBytes !== void 0) {
      this.getSdkBufferedBytes = options.getSdkBufferedBytes;
    }
  }
  /** Start monitoring memory pressure. */
  start() {
    if (this.timer) return;
    this.timer = setInterval(() => {
      this.check();
    }, this.pollIntervalMs);
    this.timer.unref();
  }
  /** Stop monitoring. */
  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
  /** Get current memory pressure state without emitting events. */
  getState() {
    const mem = this.memoryUsage ? this.memoryUsage() : process.memoryUsage();
    const heapUsedMb = mem.heapUsed / (1024 * 1024);
    const heapTotalMb = mem.heapTotal / (1024 * 1024);
    const rssMb = mem.rss / (1024 * 1024);
    const heapUtilization = mem.heapTotal > 0 ? mem.heapUsed / mem.heapTotal : 0;
    const detected = (0, import_memory_detector.detectProcessMemoryLimits)(this.probes);
    const hasExplicitProcessLimit = this.processMemoryLimitMb !== void 0 && Number.isFinite(this.processMemoryLimitMb) && this.processMemoryLimitMb > 0;
    const rssLimitMb = hasExplicitProcessLimit ? this.processMemoryLimitMb : detected.processLimitMb;
    const limitSource = hasExplicitProcessLimit ? "explicit" : detected.processLimitSource;
    const v8HeapLimitMb = detected.v8HeapLimitMb;
    const rssUtilization = rssLimitMb !== null && rssLimitMb > 0 ? rssMb / rssLimitMb : 0;
    const heapLimitUtilization = v8HeapLimitMb !== null && v8HeapLimitMb > 0 ? heapUsedMb / v8HeapLimitMb : 0;
    const rssIsBinding = rssLimitMb !== null && rssLimitMb > 0 && rssUtilization >= heapLimitUtilization;
    const effectiveLimitMb = rssIsBinding ? rssLimitMb : v8HeapLimitMb ?? rssLimitMb ?? 0;
    const effectiveUtilization = Math.max(rssUtilization, heapLimitUtilization);
    let sdkBufferUsedMb = 0;
    if (this.getSdkBufferedBytes) {
      try {
        const rawBytes = this.getSdkBufferedBytes();
        if (typeof rawBytes === "number" && Number.isFinite(rawBytes) && rawBytes > 0) {
          sdkBufferUsedMb = rawBytes / (1024 * 1024);
        }
      } catch {
        sdkBufferUsedMb = 0;
      }
    }
    const sdkBufferBudgetMb = this.sdkBufferBudgetMb !== void 0 && Number.isFinite(this.sdkBufferBudgetMb) && this.sdkBufferBudgetMb > 0 ? this.sdkBufferBudgetMb : null;
    const sdkBufferUtilization = sdkBufferBudgetMb !== null ? sdkBufferUsedMb / sdkBufferBudgetMb : 0;
    let level = this.lastLevel;
    if (this.lastLevel === "critical") {
      if (effectiveUtilization < this.criticalExitThreshold) {
        level = effectiveUtilization >= this.elevatedThreshold ? "elevated" : "normal";
      }
    } else if (this.lastLevel === "elevated") {
      if (effectiveUtilization >= this.criticalThreshold) {
        level = "critical";
      } else if (effectiveUtilization < this.elevatedExitThreshold) {
        level = "normal";
      }
    } else {
      if (effectiveUtilization >= this.criticalThreshold) {
        level = "critical";
      } else if (effectiveUtilization >= this.elevatedThreshold) {
        level = "elevated";
      }
    }
    const previousLevel = this.lastLevel;
    this.lastLevel = level;
    const state = {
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
      sdkBufferUtilization
    };
    if (level !== previousLevel && this.listenerCount("pressure") > 0) {
      try {
        this.emit("pressure", state);
      } catch {
      }
    }
    return state;
  }
  /** Returns true if the process is under elevated or critical memory pressure. */
  isUnderPressure() {
    return this.getState().level !== "normal";
  }
  /**
   * Check if an event should be accepted based on memory pressure and priority.
   */
  shouldAcceptEvent(priority) {
    const level = this.getState().level;
    switch (level) {
      case "normal":
        return true;
      case "elevated":
        return priority !== "normal";
      case "critical":
        return priority === "critical";
    }
  }
  /** Convenience method to register a pressure change callback. */
  onPressureChange(callback) {
    this.on("pressure", callback);
  }
  /** Update the SDK buffer budget (MB). Never used as a process RSS ceiling. */
  setMaxMemoryMb(maxMemoryMb) {
    this.sdkBufferBudgetMb = maxMemoryMb;
  }
  /** Update the SDK buffer budget (MB). */
  setSdkBufferBudgetMb(budgetMb) {
    this.sdkBufferBudgetMb = budgetMb;
  }
  /** Override the process/container RSS limit (MB). */
  setProcessMemoryLimitMb(limitMb) {
    this.processMemoryLimitMb = limitMb;
  }
  check() {
    this.getState();
  }
}
function getMemoryPressureLevel() {
  const mem = process.memoryUsage();
  const heapUsedMb = mem.heapUsed / (1024 * 1024);
  const rssMb = mem.rss / (1024 * 1024);
  const limits = (0, import_memory_detector.detectProcessMemoryLimits)();
  const rssUtil = limits.processLimitMb !== null && limits.processLimitMb > 0 ? rssMb / limits.processLimitMb : 0;
  const heapUtil = limits.v8HeapLimitMb !== null && limits.v8HeapLimitMb > 0 ? heapUsedMb / limits.v8HeapLimitMb : 0;
  const utilization = Math.max(rssUtil, heapUtil);
  if (utilization >= 0.88) return "critical";
  if (utilization >= 0.7) return "elevated";
  return "normal";
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  MemoryPressureMonitor,
  getMemoryPressureLevel
});
