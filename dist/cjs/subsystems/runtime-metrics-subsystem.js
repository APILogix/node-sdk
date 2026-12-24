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
var runtime_metrics_subsystem_exports = {};
__export(runtime_metrics_subsystem_exports, {
  RUNTIME_METRIC_NAMES: () => RUNTIME_METRIC_NAMES,
  RuntimeMetricsSubsystem: () => RuntimeMetricsSubsystem,
  decodeGcKind: () => decodeGcKind
});
module.exports = __toCommonJS(runtime_metrics_subsystem_exports);
var import_node_perf_hooks = require("node:perf_hooks");
var import_node_os = __toESM(require("node:os"), 1);
var import_logger = require("../utils/logger.js");
var import_captureMetric = require("../capture/captureMetric.js");
var import_killswitch_engine = require("../core/killswitch-engine.js");
var import_storage_detector = require("../utils/storage-detector.js");
const RUNTIME_METRIC_NAMES = {
  // Core V8 Memory
  heapUsed: "runtime.heap.used",
  heapTotal: "runtime.heap.total",
  external: "runtime.memory.external",
  rss: "runtime.memory.rss",
  arrayBuffers: "runtime.memory.array_buffers",
  // Active Handles & Event Loop
  /** @deprecated Legacy metric name; collection now reports public active resources. */
  handles: "runtime.handles.active",
  resources: "runtime.resources.active",
  eventLoopLag: "runtime.eventloop.lag",
  eventLoopUtilization: "runtime.eventloop.utilization",
  eventLoopLagP50: "runtime.eventloop.lag.p50",
  eventLoopLagP90: "runtime.eventloop.lag.p90",
  eventLoopLagP95: "runtime.eventloop.lag.p95",
  eventLoopLagMax: "runtime.eventloop.lag.max",
  eventLoopLagMean: "runtime.eventloop.lag.mean",
  // Garbage Collection
  gcPause: "runtime.gc.pause",
  gcCount: "runtime.gc.count",
  gcReclaimed: "runtime.gc.reclaimed.bytes",
  // Process CPU (process.cpuUsage())
  cpuUtilization: "runtime.cpu.utilization",
  cpuUser: "runtime.cpu.user",
  cpuSystem: "runtime.cpu.system",
  // Host Memory & Storage
  systemMemoryFree: "system.memory.free",
  systemMemoryTotal: "system.memory.total",
  diskTotal: "system.disk.total_bytes",
  diskFree: "system.disk.free_bytes",
  diskUsedPercent: "system.disk.used_percent"
};
function decodeGcKind(kind) {
  if (typeof kind === "string") {
    const num = parseInt(kind, 10);
    if (Number.isNaN(num)) return kind;
    kind = num;
  }
  switch (kind) {
    case import_node_perf_hooks.constants.NODE_PERFORMANCE_GC_MINOR:
      return "scavenge";
    case import_node_perf_hooks.constants.NODE_PERFORMANCE_GC_MAJOR:
      return "mark_sweep_compact";
    case import_node_perf_hooks.constants.NODE_PERFORMANCE_GC_INCREMENTAL:
      return "incremental";
    case import_node_perf_hooks.constants.NODE_PERFORMANCE_GC_WEAKCB:
      return "weak_callback";
    default:
      return `gc_${kind}`;
  }
}
class RuntimeMetricsSubsystem {
  static instance = null;
  intervalMs = 15e3;
  eventLoopResolutionMs = 20;
  enabled = true;
  eventLoopMonitoring = true;
  gcMonitoring = true;
  cpuMonitoring = true;
  storageMonitoring = true;
  timer = null;
  lagHistogram = null;
  gcObserver = null;
  previousElu = null;
  lastHeapUsedForGc = 0;
  lastCpuUsage = null;
  lastCpuTimestampNs = null;
  cpuCoreCount = null;
  static getInstance() {
    if (!RuntimeMetricsSubsystem.instance) {
      RuntimeMetricsSubsystem.instance = new RuntimeMetricsSubsystem();
    }
    return RuntimeMetricsSubsystem.instance;
  }
  static resetInstance() {
    if (RuntimeMetricsSubsystem.instance) {
      RuntimeMetricsSubsystem.instance.stop();
      RuntimeMetricsSubsystem.instance = null;
    }
  }
  configure(config) {
    this.enabled = config.features?.runtimeMetrics ?? true;
    this.eventLoopMonitoring = config.features?.eventLoopMonitoring ?? true;
    this.gcMonitoring = config.features?.gcMonitoring ?? true;
    if (typeof config.metrics?.pushIntervalMs === "number" && Number.isFinite(config.metrics.pushIntervalMs) && config.metrics.pushIntervalMs > 0) {
      this.intervalMs = config.metrics.pushIntervalMs;
    }
    if (typeof config.metrics?.eventLoopResolutionMs === "number" && Number.isFinite(config.metrics.eventLoopResolutionMs) && config.metrics.eventLoopResolutionMs > 0) {
      this.eventLoopResolutionMs = config.metrics.eventLoopResolutionMs;
    }
    if (this.enabled) {
      if (this.timer) {
        if (!this.eventLoopMonitoring && this.lagHistogram) {
          try {
            this.lagHistogram.disable();
          } catch {
          }
          this.lagHistogram = null;
        } else if (this.eventLoopMonitoring && !this.lagHistogram) {
          try {
            this.lagHistogram = (0, import_node_perf_hooks.monitorEventLoopDelay)({ resolution: this.eventLoopResolutionMs });
            this.lagHistogram.enable();
          } catch {
          }
        }
        if (!this.gcMonitoring && this.gcObserver) {
          try {
            this.gcObserver.disconnect();
          } catch {
          }
          this.gcObserver = null;
        }
        this.restartTimer();
      } else {
        this.start();
      }
    } else {
      this.stop();
    }
  }
  restartTimer() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.timer = setInterval(() => {
      this.collect();
    }, this.intervalMs);
    this.timer.unref();
  }
  handleConfigChange(diff, newConfig) {
    if (diff.changes.has("features.runtimeMetrics") || diff.changes.has("features.eventLoopMonitoring") || diff.changes.has("features.gcMonitoring") || diff.changes.has("metrics.pushIntervalMs") || diff.changes.has("metrics.eventLoopResolutionMs") || diff.changes.has("metrics.runtimeMetrics") || diff.changes.has("metrics.eventLoopMonitoring") || diff.changes.has("metrics.gcMonitoring") || Boolean(diff.metricsSectionChanged) || Boolean(diff.metricsChanged)) {
      this.configure(newConfig);
    }
  }
  start(options) {
    if (options) {
      if (typeof options.intervalMs === "number" && Number.isFinite(options.intervalMs) && options.intervalMs > 0) this.intervalMs = options.intervalMs;
      if (options.enabled !== void 0) this.enabled = options.enabled;
      if (options.eventLoopMonitoring !== void 0) this.eventLoopMonitoring = options.eventLoopMonitoring;
      if (options.gcMonitoring !== void 0) this.gcMonitoring = options.gcMonitoring;
      if (options.cpuMonitoring !== void 0) this.cpuMonitoring = options.cpuMonitoring;
      if (options.storageMonitoring !== void 0) this.storageMonitoring = options.storageMonitoring;
    }
    if (!this.enabled) return;
    if (this.timer) return;
    const logger = (0, import_logger.getLogger)();
    if (this.eventLoopMonitoring && !this.lagHistogram) {
      try {
        this.lagHistogram = (0, import_node_perf_hooks.monitorEventLoopDelay)({ resolution: this.eventLoopResolutionMs });
        this.lagHistogram.enable();
      } catch (err) {
        logger.debug("RuntimeMetricsSubsystem: monitorEventLoopDelay unsupported", { error: err });
      }
    }
    if (import_node_perf_hooks.performance.eventLoopUtilization) {
      try {
        this.previousElu = import_node_perf_hooks.performance.eventLoopUtilization();
      } catch {
      }
    }
    this.resetProcessCpuBaseline();
    if (this.gcMonitoring && !this.gcObserver) {
      try {
        this.lastHeapUsedForGc = process.memoryUsage().heapUsed;
        this.gcObserver = new import_node_perf_hooks.PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            if (entry.entryType === "gc") {
              const rawKind = entry.detail?.kind ?? entry.kind ?? "unknown";
              const semanticKind = decodeGcKind(rawKind);
              (0, import_captureMetric.recordHistogram)(
                RUNTIME_METRIC_NAMES.gcPause,
                entry.duration,
                { gc_type: semanticKind, gc_kind: String(rawKind) },
                "ms"
              );
              (0, import_captureMetric.incrementCounter)(
                RUNTIME_METRIC_NAMES.gcCount,
                1,
                { gc_type: semanticKind },
                "1"
              );
              try {
                const currentHeapUsed = process.memoryUsage().heapUsed;
                const reclaimed = Math.max(0, this.lastHeapUsedForGc - currentHeapUsed);
                this.lastHeapUsedForGc = currentHeapUsed;
                if (reclaimed > 0) {
                  (0, import_captureMetric.incrementCounter)(
                    RUNTIME_METRIC_NAMES.gcReclaimed,
                    reclaimed,
                    { gc_type: semanticKind },
                    "bytes"
                  );
                }
              } catch {
              }
            }
          }
        });
        this.gcObserver.observe({ entryTypes: ["gc"] });
      } catch (err) {
        logger.debug("RuntimeMetricsSubsystem: PerformanceObserver gc unsupported", { error: err });
      }
    }
    this.timer = setInterval(() => {
      this.collect();
    }, this.intervalMs);
    this.timer.unref();
    this.collect();
  }
  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.lagHistogram) {
      try {
        this.lagHistogram.disable();
      } catch {
      }
      this.lagHistogram = null;
    }
    if (this.gcObserver) {
      try {
        this.gcObserver.disconnect();
      } catch {
      }
      this.gcObserver = null;
    }
    this.previousElu = null;
    this.lastHeapUsedForGc = 0;
    this.lastCpuUsage = null;
    this.lastCpuTimestampNs = null;
  }
  collect() {
    if (!this.enabled) return;
    if (import_killswitch_engine.KillswitchEngine.getInstance()?.isKilled("disableMetrics")) return;
    try {
      const mem = process.memoryUsage();
      this.lastHeapUsedForGc = Math.max(this.lastHeapUsedForGc, mem.heapUsed);
      (0, import_captureMetric.setGauge)(RUNTIME_METRIC_NAMES.heapUsed, mem.heapUsed, void 0, "bytes");
      (0, import_captureMetric.setGauge)(RUNTIME_METRIC_NAMES.heapTotal, mem.heapTotal, void 0, "bytes");
      (0, import_captureMetric.setGauge)(RUNTIME_METRIC_NAMES.rss, mem.rss, void 0, "bytes");
      (0, import_captureMetric.setGauge)(RUNTIME_METRIC_NAMES.external, mem.external, void 0, "bytes");
      if (mem.arrayBuffers !== void 0) {
        (0, import_captureMetric.setGauge)(RUNTIME_METRIC_NAMES.arrayBuffers, mem.arrayBuffers, void 0, "bytes");
      }
      try {
        (0, import_captureMetric.setGauge)(RUNTIME_METRIC_NAMES.systemMemoryFree, import_node_os.default.freemem(), void 0, "bytes");
        (0, import_captureMetric.setGauge)(RUNTIME_METRIC_NAMES.systemMemoryTotal, import_node_os.default.totalmem(), void 0, "bytes");
      } catch {
      }
      try {
        if (typeof process.getActiveResourcesInfo === "function") {
          (0, import_captureMetric.setGauge)(RUNTIME_METRIC_NAMES.resources, process.getActiveResourcesInfo().length, void 0, "1");
        }
      } catch {
      }
      if (this.lagHistogram) {
        const nsToMs = (ns) => Math.round(ns / 1e6 * 100) / 100;
        const p99Ms = nsToMs(this.lagHistogram.percentile(99));
        (0, import_captureMetric.setGauge)(RUNTIME_METRIC_NAMES.eventLoopLag, p99Ms, void 0, "ms");
        if (Number.isFinite(this.lagHistogram.mean)) {
          (0, import_captureMetric.setGauge)(RUNTIME_METRIC_NAMES.eventLoopLagP50, nsToMs(this.lagHistogram.percentile(50)), void 0, "ms");
          (0, import_captureMetric.setGauge)(RUNTIME_METRIC_NAMES.eventLoopLagP90, nsToMs(this.lagHistogram.percentile(90)), void 0, "ms");
          (0, import_captureMetric.setGauge)(RUNTIME_METRIC_NAMES.eventLoopLagP95, nsToMs(this.lagHistogram.percentile(95)), void 0, "ms");
          (0, import_captureMetric.setGauge)(RUNTIME_METRIC_NAMES.eventLoopLagMax, nsToMs(this.lagHistogram.max), void 0, "ms");
          (0, import_captureMetric.setGauge)(RUNTIME_METRIC_NAMES.eventLoopLagMean, nsToMs(this.lagHistogram.mean), void 0, "ms");
        }
        this.lagHistogram.reset();
      }
      if (import_node_perf_hooks.performance.eventLoopUtilization) {
        try {
          const currentElu = import_node_perf_hooks.performance.eventLoopUtilization(this.previousElu ?? void 0);
          this.previousElu = import_node_perf_hooks.performance.eventLoopUtilization();
          (0, import_captureMetric.setGauge)(RUNTIME_METRIC_NAMES.eventLoopUtilization, Math.round(currentElu.utilization * 1e3) / 1e3, void 0, "1");
        } catch {
        }
      }
      if (this.cpuMonitoring) {
        const cpuStats = this.sampleProcessCpu();
        (0, import_captureMetric.setGauge)(RUNTIME_METRIC_NAMES.cpuUtilization, cpuStats.normalizedCpuPercent, void 0, "percent");
        (0, import_captureMetric.setGauge)(RUNTIME_METRIC_NAMES.cpuUser, cpuStats.userCpuPercent, void 0, "percent");
        (0, import_captureMetric.setGauge)(RUNTIME_METRIC_NAMES.cpuSystem, cpuStats.systemCpuPercent, void 0, "percent");
      }
      if (this.storageMonitoring) {
        const storage = import_storage_detector.StorageDetector.sample();
        if (storage) {
          (0, import_captureMetric.setGauge)(RUNTIME_METRIC_NAMES.diskTotal, storage.totalBytes, void 0, "bytes");
          (0, import_captureMetric.setGauge)(RUNTIME_METRIC_NAMES.diskFree, storage.freeBytes, void 0, "bytes");
          (0, import_captureMetric.setGauge)(RUNTIME_METRIC_NAMES.diskUsedPercent, storage.usedPercent, void 0, "percent");
        }
      }
    } catch (err) {
      (0, import_logger.getLogger)().debug("RuntimeMetricsSubsystem collect error", { error: err });
    }
  }
  resetProcessCpuBaseline() {
    this.lastCpuUsage = process.cpuUsage();
    this.lastCpuTimestampNs = process.hrtime.bigint();
  }
  sampleProcessCpu() {
    if (!this.lastCpuUsage || !this.lastCpuTimestampNs) {
      this.resetProcessCpuBaseline();
    }
    const currentCpu = process.cpuUsage();
    const currentTimestampNs = process.hrtime.bigint();
    let userCpuPercent = 0;
    let systemCpuPercent = 0;
    let normalizedCpuPercent = 0;
    if (this.lastCpuUsage && this.lastCpuTimestampNs) {
      const elapsedMicroseconds = Number(currentTimestampNs - this.lastCpuTimestampNs) / 1e3;
      if (elapsedMicroseconds > 0) {
        const userDiff = currentCpu.user - this.lastCpuUsage.user;
        const systemDiff = currentCpu.system - this.lastCpuUsage.system;
        const totalPercent = (userDiff + systemDiff) / elapsedMicroseconds * 100;
        if (this.cpuCoreCount === null) {
          this.cpuCoreCount = Math.max(1, import_node_os.default.cpus().length);
        }
        userCpuPercent = Math.round(userDiff / elapsedMicroseconds * 1e4) / 100;
        systemCpuPercent = Math.round(systemDiff / elapsedMicroseconds * 1e4) / 100;
        normalizedCpuPercent = Math.round(totalPercent / this.cpuCoreCount * 100) / 100;
      }
    }
    this.lastCpuUsage = currentCpu;
    this.lastCpuTimestampNs = currentTimestampNs;
    return { normalizedCpuPercent, userCpuPercent, systemCpuPercent };
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  RUNTIME_METRIC_NAMES,
  RuntimeMetricsSubsystem,
  decodeGcKind
});
