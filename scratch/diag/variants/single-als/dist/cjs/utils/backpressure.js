"use strict";
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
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
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);
var backpressure_exports = {};
__export(backpressure_exports, {
  MemoryPressureMonitor: () => MemoryPressureMonitor,
  getMemoryPressureLevel: () => getMemoryPressureLevel
});
module.exports = __toCommonJS(backpressure_exports);
var import_events = require("events");
var v8 = __toESM(require("node:v8"), 1);
class MemoryPressureMonitor extends import_events.EventEmitter {
  elevatedThreshold;
  criticalThreshold;
  elevatedExitThreshold;
  criticalExitThreshold;
  pollIntervalMs;
  minHeapTotalMb;
  maxMemoryMb;
  timer = null;
  lastLevel = "normal";
  constructor(options = {}) {
    super();
    this.elevatedThreshold = options.elevatedThreshold ?? 0.7;
    this.criticalThreshold = options.criticalThreshold ?? 0.88;
    this.elevatedExitThreshold = options.elevatedExitThreshold ?? 0.6;
    this.criticalExitThreshold = options.criticalExitThreshold ?? 0.75;
    this.pollIntervalMs = options.pollIntervalMs ?? 5e3;
    this.minHeapTotalMb = options.minHeapTotalMb ?? 100;
    this.maxMemoryMb = options.maxMemoryMb;
  }
  configure(options) {
    if (options.maxMemoryMb !== void 0) {
      this.maxMemoryMb = options.maxMemoryMb;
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
    const mem = process.memoryUsage();
    const heapUsedMb = mem.heapUsed / (1024 * 1024);
    const heapTotalMb = mem.heapTotal / (1024 * 1024);
    const rssMb = mem.rss / (1024 * 1024);
    const heapUtilization = mem.heapTotal > 0 ? mem.heapUsed / mem.heapTotal : 0;
    let v8LimitMb = 0;
    try {
      const v8Limit = v8.getHeapStatistics().heap_size_limit;
      if (v8Limit > 0) v8LimitMb = v8Limit / (1024 * 1024);
    } catch {
    }
    const effectiveLimitMb = this.maxMemoryMb && this.maxMemoryMb > 0 ? this.maxMemoryMb : v8LimitMb > 0 ? v8LimitMb : 1024;
    const memoryUsedMb = Math.max(heapUsedMb, rssMb);
    const effectiveUtilization = effectiveLimitMb > 0 ? memoryUsedMb / effectiveLimitMb : 0;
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
    if (Math.max(heapTotalMb, rssMb) >= this.minHeapTotalMb && memoryUsedMb >= effectiveLimitMb * 0.75) {
      if (effectiveUtilization >= 0.95 && level === "normal") {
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
      effectiveUtilization
    };
    if (level !== previousLevel && this.listenerCount("pressure") > 0) {
      try {
        this.emit("pressure", state);
      } catch {
      }
    }
    return state;
  }
  /** Returns true if the system is under elevated or critical memory pressure. */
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
  /** Update the absolute memory ceiling after construction. */
  setMaxMemoryMb(maxMemoryMb) {
    this.maxMemoryMb = maxMemoryMb;
  }
  check() {
    this.getState();
  }
}
function getMemoryPressureLevel() {
  const mem = process.memoryUsage();
  const heapUsedMb = mem.heapUsed / (1024 * 1024);
  let effectiveLimitMb = 1024;
  try {
    const v8Limit = v8.getHeapStatistics().heap_size_limit;
    if (v8Limit > 0) effectiveLimitMb = v8Limit / (1024 * 1024);
  } catch {
  }
  const utilization = heapUsedMb / effectiveLimitMb;
  if (utilization >= 0.88) return "critical";
  if (utilization >= 0.7) return "elevated";
  return "normal";
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  MemoryPressureMonitor,
  getMemoryPressureLevel
});
