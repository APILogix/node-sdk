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
var limits_exports = {};
__export(limits_exports, {
  DEFAULT_MAX_MEMORY_MB: () => DEFAULT_MAX_MEMORY_MB,
  SAFETY_CEILINGS: () => SAFETY_CEILINGS
});
module.exports = __toCommonJS(limits_exports);
const SAFETY_CEILINGS = Object.freeze({
  // Spans & Tracing limits
  maxSpansPerTrace: 5e3,
  minSpansPerTrace: 1,
  maxSpanAttributes: 500,
  minSpanAttributes: 1,
  maxAttributeLength: 16 * 1024,
  // 16 KB
  minAttributeLength: 1,
  maxTraceDurationMs: 30 * 60 * 1e3,
  // 30 minutes
  minTraceDurationMs: 1e3,
  // 1 second
  // Payload & Memory limits
  maxPayloadSize: 4 * 1024 * 1024,
  // 4 MB
  minPayloadSize: 1024,
  // 1 KB
  maxQueueSize: 1e5,
  minQueueSize: 1,
  maxMemoryMb: 1024,
  // 1 GB (SDK buffer budget ceiling, not a cap on process limits)
  minMemoryMb: 16,
  // 16 MB (matches per-route queue buffer floor and control plane bounds)
  // Transport & Batching limits
  batchSize: 5e3,
  minBatchSize: 1,
  flushIntervalMs: 5 * 60 * 1e3,
  // 5 minutes
  minFlushIntervalMs: 0,
  // 0 = immediate
  timeoutMs: 6e4,
  // 60 seconds
  minTimeoutMs: 250,
  // 250 ms
  retryMaxRetries: 10,
  minRetryMaxRetries: 0,
  retryBaseDelayMs: 3e4,
  // 30 seconds
  minRetryBaseDelayMs: 0,
  // Connections & Sockets
  maxTotalConnections: 500,
  minTotalConnections: 1,
  acquireTimeoutMs: 6e4,
  // 60 seconds
  minAcquireTimeoutMs: 100,
  // 100 ms
  maxConnectionsPerRoute: 100,
  minConnectionsPerRoute: 1,
  // Tenant Governance
  maxTenantsTracked: 1e5,
  minTenantsTracked: 1,
  quotaPerWindow: 1e6,
  minQuotaPerWindow: 1,
  windowDurationMs: 36e5,
  // 1 hour
  minWindowDurationMs: 1e3,
  // 1 second
  criticalReserve: 1e5,
  minCriticalReserve: 0,
  // Persistence Governance
  maxPersistPerMinute: 1e6,
  minPersistPerMinute: 1,
  maxBudgetExceededLogIntervalMs: 10 * 60 * 1e3,
  // 10 minutes
  minBudgetExceededLogIntervalMs: 1e3,
  // 1 second
  // Subsystem Safety Bounds
  maxLogSize: 1048576,
  // 1 MB
  minLogSize: 256,
  stackTraceLimit: 200,
  minStackTraceLimit: 1,
  // Offline Storage Safety Bounds
  offlineQueueMaxFileSizeBytes: 100 * 1024 * 1024,
  // 100 MB
  offlineQueueMinFileSizeBytes: 1024,
  offlineQueueMaxEvents: 1e5,
  offlineQueueMinEvents: 1,
  offlineQueueEventTtlMs: 7 * 24 * 60 * 60 * 1e3,
  // 7 days
  offlineQueueMinEventTtlMs: 6e4,
  // 1 minute
  offlineQueueIoTimeoutMs: 6e4,
  // 60 seconds
  offlineQueueMinIoTimeoutMs: 500,
  // Remote Config Refactored Safety Ceilings
  slowQueryThresholdMs: 6e4,
  // 60 seconds
  minSlowQueryThresholdMs: 1,
  maxDimensionsPerMetric: 100,
  minDimensionsPerMetric: 1,
  maxSeriesPerMetric: 1e5,
  minSeriesPerMetric: 10,
  eventLoopResolutionMs: 1e3,
  // 1 second
  minEventLoopResolutionMs: 1,
  contextLines: 50,
  minContextLines: 1,
  maxCachedFiles: 1e3,
  minCachedFiles: 5,
  scrubbingMaxDepth: 50,
  minScrubbingMaxDepth: 1,
  workerOffloadThresholdBytes: 10 * 1024 * 1024,
  // 10 MB
  minWorkerOffloadThresholdBytes: 1024
  // 1 KB
});
const DEFAULT_MAX_MEMORY_MB = 64;
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  DEFAULT_MAX_MEMORY_MB,
  SAFETY_CEILINGS
});
