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
var batch_manager_exports = {};
__export(batch_manager_exports, {
  BatchManager: () => BatchManager,
  ByteRateLimiter: () => ByteRateLimiter,
  PostRateLimiter: () => PostRateLimiter
});
module.exports = __toCommonJS(batch_manager_exports);
var import_logger = require("../utils/logger.js");
var import_transport_event_queue = require("./transport-event-queue.js");
var import_connection_manager = require("./connection-manager.js");
var import_health_monitor = require("./health-monitor.js");
var import_otel_suppress = require("../utils/otel-suppress.js");
var import_security_scrubber = require("../processors/security-scrubber.js");
var import_sanitizer = require("../processors/sanitizer.js");
var import_persistent_storage = require("../storage/persistent-storage.js");
var import_persistence_governor = require("../storage/persistence-governor.js");
var import_cost_governor = require("../utils/cost-governor.js");
var import_compression = require("../utils/compression.js");
var import_compression_diagnostics = require("./compression-diagnostics.js");
var import_config_manager = require("../core/config-manager.js");
var import_quota_controller = require("../core/quota-controller.js");
var import_errors = require("../core/errors.js");
var import_console_debug = require("../utils/console-debug.js");
var import_serialization_pool = require("./serialization-pool.js");
var import_safe_json = require("../utils/safe-json.js");
var import_uuid = require("../utils/uuid.js");
var import_client = require("../core/client.js");
var import_resource_detector = require("../utils/resource-detector.js");
var import_observe_async_result = require("../utils/observe-async-result.js");
var import_resource_context = require("../utils/resource-context.js");
var import_proxy = require("../utils/proxy.js");
var import_failover = require("./failover.js");
var import_node_http_client = require("./node-http-client.js");
var import_wire_snapshot = require("./wire-snapshot.js");
var import_limits = require("../constants/limits.js");
const WORKER_SERIALIZATION_THRESHOLD_BYTES = 50 * 1024;
let cachedResourceInput;
let cachedResourceScrubber;
let cachedResourceRevision = -1;
let cachedResourceValue;
function getCachedResourceAttributes(scrubber) {
  const raw = import_client.client.resource ?? (0, import_resource_detector.detectResources)(import_client.client.metadata.sdkVersion, import_client.client.options?.mode !== "light" && import_client.client.initialized);
  const revision = scrubber ? scrubber.policyRevision : -1;
  if (cachedResourceValue && raw === cachedResourceInput && scrubber === cachedResourceScrubber && revision === cachedResourceRevision) {
    return cachedResourceValue;
  }
  const sanitized = Object.freeze((0, import_resource_context.sanitizeResourceAttributes)(raw, scrubber));
  cachedResourceInput = raw;
  cachedResourceScrubber = scrubber;
  cachedResourceRevision = revision;
  cachedResourceValue = sanitized;
  return sanitized;
}
class PostRateLimiter {
  constructor(maxPostsPerWindow, windowMs = 1e3, now = Date.now) {
    this.now = now;
    this.maxPostsPerWindow = Math.max(1, Math.floor(maxPostsPerWindow));
    this.windowMs = Math.max(1, Math.floor(windowMs));
  }
  now;
  timestamps = [];
  maxPostsPerWindow;
  windowMs;
  /** Backward-compatible getter for 1-second limiters. */
  get maxPostsPerSecond() {
    return this.maxPostsPerWindow;
  }
  prune(at) {
    const cutoff = at - this.windowMs;
    while (this.timestamps.length > 0 && this.timestamps[0] <= cutoff) {
      this.timestamps.shift();
    }
  }
  canAcquire(at = this.now()) {
    this.prune(at);
    return this.timestamps.length < this.maxPostsPerWindow;
  }
  tryAcquire(at = this.now()) {
    this.prune(at);
    if (this.timestamps.length >= this.maxPostsPerWindow) return false;
    this.timestamps.push(at);
    return true;
  }
  msUntilAvailable(at = this.now()) {
    this.prune(at);
    if (this.timestamps.length < this.maxPostsPerWindow) return 0;
    return Math.max(1, this.windowMs - (at - this.timestamps[0]));
  }
}
class ByteRateLimiter {
  constructor(maxBytesPerWindow, windowMs = 1e3, now = Date.now) {
    this.now = now;
    this.maxBytesPerWindow = Math.max(1, Math.floor(maxBytesPerWindow));
    this.windowMs = Math.max(1, Math.floor(windowMs));
  }
  now;
  entries = [];
  head = 0;
  runningBytes = 0;
  maxBytesPerWindow;
  windowMs;
  prune(at) {
    const cutoff = at - this.windowMs;
    while (this.head < this.entries.length && this.entries[this.head].at <= cutoff) {
      this.runningBytes -= this.entries[this.head].bytes;
      this.head++;
    }
    if (this.head > 0 && (this.head === this.entries.length || this.head >= 128)) {
      this.entries.splice(0, this.head);
      this.head = 0;
    }
    if (this.runningBytes < 0) this.runningBytes = 0;
  }
  msUntilAvailable(bytes, at = this.now()) {
    this.prune(at);
    if (this.runningBytes === 0 || this.runningBytes + bytes <= this.maxBytesPerWindow) return 0;
    let freed = 0;
    for (let i = this.head; i < this.entries.length; i++) {
      freed += this.entries[i].bytes;
      if (this.runningBytes - freed + bytes <= this.maxBytesPerWindow) {
        return Math.max(1, this.windowMs - (at - this.entries[i].at));
      }
    }
    return Math.max(1, this.windowMs - (at - this.entries[this.head].at));
  }
  record(bytes, at = this.now()) {
    this.prune(at);
    const safeBytes = Math.max(0, Math.floor(bytes));
    this.entries.push({ at, bytes: safeBytes });
    this.runningBytes += safeBytes;
  }
}
function isFatalErrorEvent(event) {
  if (event.type !== "error") return false;
  return event.severity === "fatal" || event.classification?.fatal === true;
}
const WARMUP_SUCCESS_THRESHOLD = 5;
const MAX_BATCH_RETENTION_AGE_MS = 3e5;
class BatchManager {
  constructor(options) {
    this.options = options;
    this.hasCustomFetch = options.fetchImpl !== void 0;
    this.fetchImpl = options.fetchImpl ?? fetch;
    const fallbackBytes = Math.max(1, Math.min(options.maxPayloadBytes - 1, Math.floor(options.maxPayloadBytes * 0.9)));
    this.maxBatchBytes = options.maxBatchBytes !== void 0 ? Math.max(1, Math.min(options.maxPayloadBytes - 1, Math.floor(options.maxBatchBytes))) : fallbackBytes;
    this.maxDeferredBatchSize = Math.max(
      options.maxBatchSize,
      Math.min(import_limits.SAFETY_CEILINGS.batchSize, Math.floor(options.maxDeferredBatchSize ?? import_limits.SAFETY_CEILINGS.batchSize))
    );
  }
  options;
  timer = null;
  rateLimitTimer = null;
  activeSends = 0;
  activeSendPromises = /* @__PURE__ */ new Set();
  activeBatches = /* @__PURE__ */ new Set();
  activeAbortControllers = /* @__PURE__ */ new Set();
  purgedGeneration = 0;
  handedOffEvents = /* @__PURE__ */ new WeakSet();
  delayedEventCount = 0;
  delayedBytes = 0;
  pendingRetryPromises = /* @__PURE__ */ new Set();
  pendingRetryTimers = /* @__PURE__ */ new Map();
  retryAttempts = /* @__PURE__ */ new Map();
  firstAttemptTimestamps = /* @__PURE__ */ new Map();
  persistedEvents = /* @__PURE__ */ new WeakSet();
  batched = 0;
  totalSent = 0;
  totalDropped = 0;
  totalFailed = 0;
  totalRetries = 0;
  totalRequests = 0;
  totalBatchEvents = 0;
  flushReasons = {
    size: 0,
    bytes: 0,
    timer: 0,
    shutdown: 0,
    immediate: 0,
    other: 0
  };
  destroyed = false;
  firstQueuedAt = 0;
  deferredByRateLimit = false;
  rateLimitDeferrals = 0;
  serializationBatchSizeLimit = Number.POSITIVE_INFINITY;
  maxBatchBytes;
  maxDeferredBatchSize;
  fetchImpl;
  hasCustomFetch;
  enqueue(event) {
    if (this.destroyed) return false;
    const accepted = this.options.queue.enqueue(event);
    if (!accepted) return false;
    const currentQueueSize = this.options.queue.size();
    const maxSize = this.options.queue.maxSize;
    if (currentQueueSize <= 50 || currentQueueSize < maxSize && currentQueueSize % 500 === 0) {
      (0, import_console_debug.sdkConsoleDebug)("event batched", {
        route: this.options.route,
        eventType: event.type,
        eventId: event.eventId,
        queueSize: currentQueueSize
      });
    }
    (0, import_console_debug.sdkConsoleDebug)("batch enqueue", {
      route: this.options.route,
      eventType: event.type,
      eventId: event.eventId,
      queueSize: this.options.queue.size(),
      minBatchSize: this.options.minBatchSize,
      maxBatchSize: this.options.maxBatchSize
    });
    if (!this.firstQueuedAt) this.firstQueuedAt = Date.now();
    if (this.isImmediateDispatch() || this.options.route === "errors" && isFatalErrorEvent(event)) {
      this.pump(false, void 0, "immediate");
    } else if (this.deferredByRateLimit) {
      this.ensureTimer();
    } else if (this.options.queue.size() >= this.getEffectiveMaxBatchSize()) {
      this.pump(false, void 0, "size");
    } else if (this.options.queue.getBufferedWireBytes() >= this.maxBatchBytes) {
      this.pump(false, void 0, "bytes");
    } else {
      this.ensureTimer();
    }
    return true;
  }
  /** Drain without event-loop polling; waits only on tracked work promises. */
  async flush(timeoutMs = 4e3, reason = "other") {
    this.clearTimer();
    this.clearRateLimitTimer();
    const deadline = Date.now() + Math.max(0, timeoutMs);
    let failedRounds = 0;
    let deferBackoffRetries = import_quota_controller.quotaController.isExhausted(this.options.route);
    while (true) {
      if (import_quota_controller.quotaController.isExhausted(this.options.route)) deferBackoffRetries = true;
      const hasWork = !this.options.queue.isEmpty() || this.activeSendPromises.size > 0 || !deferBackoffRetries && this.pendingRetryPromises.size > 0;
      if (!hasWork) break;
      if (Date.now() >= deadline) break;
      const failuresBeforeRound = this.totalFailed + this.totalDropped;
      this.pump(true, deadline, reason);
      const work = [
        ...this.activeSendPromises,
        ...deferBackoffRetries ? [] : this.pendingRetryPromises
      ];
      if (work.length === 0) break;
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) break;
      const completed = await settleWithin(work, remainingMs);
      if (!completed) break;
      if (this.totalFailed + this.totalDropped > failuresBeforeRound) {
        if (++failedRounds >= Math.max(5, this.options.retry.maxRetries + 1)) break;
      }
    }
  }
  /**
   * Drop every queued and retrying event immediately and abort in-flight sends
   * without requeuing or persisting them (used when transport/SDK killswitches activate).
   */
  purge(reason = "transport_disabled") {
    this.purgedGeneration++;
    this.clearTimer();
    this.clearRateLimitTimer();
    let dropped = 0;
    for (const [timer, pending] of this.pendingRetryTimers) {
      clearTimeout(timer);
      this.options.budget?.release(pending.bytes);
      dropped += pending.events.length;
      pending.resolve();
    }
    this.delayedEventCount = 0;
    this.delayedBytes = 0;
    this.pendingRetryTimers.clear();
    this.pendingRetryPromises.clear();
    this.retryAttempts.clear();
    this.firstAttemptTimestamps.clear();
    const queued = this.options.queue.size();
    if (queued > 0) {
      this.options.queue.clear();
      dropped += queued;
    }
    this.firstQueuedAt = 0;
    for (const controller of this.activeAbortControllers) controller.abort();
    if (dropped > 0) {
      this.totalDropped += dropped;
      this.options.onDrop?.({
        route: this.options.route,
        reason,
        count: dropped
      });
    }
    return dropped;
  }
  /**
   * Stop new work, cancel delayed retries, abort active requests, and return
   * any batches that could not be quiesced within the bounded wait.
   */
  async shutdown(timeoutMs = 4e3) {
    this.destroyed = true;
    this.clearTimer();
    this.clearRateLimitTimer();
    this.cancelPendingRetries();
    for (const controller of this.activeAbortControllers) controller.abort();
    const completed = await settleWithin([...this.activeSendPromises], Math.max(1, timeoutMs));
    this.cancelPendingRetries();
    this.retryAttempts.clear();
    this.firstAttemptTimestamps.clear();
    if (completed) return [];
    const residual = [...this.activeBatches].flatMap((events) => [...events]);
    for (const event of residual) this.handedOffEvents.add((0, import_wire_snapshot.restoreEvent)(event));
    return residual;
  }
  getStats() {
    return {
      route: this.options.route,
      queuedEvents: this.options.queue.size(),
      batchedEvents: this.batched,
      inFlightSends: this.activeSends,
      totalSent: this.totalSent,
      totalDropped: this.totalDropped + this.options.queue.droppedCount(),
      totalFailed: this.totalFailed,
      totalRetries: this.totalRetries,
      totalRequests: this.totalRequests,
      avgBatchSize: this.totalRequests > 0 ? this.totalBatchEvents / this.totalRequests : 0,
      flushReasons: { ...this.flushReasons },
      queueHighWaterMark: this.options.queue.getHighWaterMark(),
      rateLimitDeferrals: this.rateLimitDeferrals
    };
  }
  /** Snapshot all unsent work synchronously for the process `exit` hook. */
  drainForExit(preserveQueue = false) {
    const events = preserveQueue ? this.options.queue.snapshot() : this.options.queue.drain(this.options.queue.size());
    for (const batch of this.activeBatches) {
      for (const item of batch) events.push(item);
    }
    for (const retry of this.pendingRetryTimers.values()) {
      for (const item of retry.events) events.push(item);
    }
    const seen = /* @__PURE__ */ new Set();
    return events.filter((event) => {
      (0, import_wire_snapshot.restoreEvent)(event);
      const key = event.eventId ?? "";
      if (!key) return true;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }
  /** Backward-compatible alias */
  stats() {
    return this.getStats();
  }
  /** Trigger a non-forced pump for externally requeued items (e.g. during transport reconfiguration). */
  schedulePump() {
    this.pump();
  }
  pump(force = false, deadline, reason = "other") {
    if (this.destroyed && !force) return;
    if (!this.options.healthMonitor.canSend(this.options.route)) {
      this.ensureTimer(true);
      return;
    }
    let batchesSent = 0;
    try {
      const concurrency = this.getEffectiveConcurrency();
      const bypassRateLimit = force && (reason === "shutdown" || reason === "other");
      while (this.activeSends < concurrency && !this.options.queue.isEmpty()) {
        const triggerReason = this.resolveFlushReason(force, reason);
        if (!triggerReason) {
          this.ensureTimer();
          break;
        }
        if (!bypassRateLimit) {
          const isFatalFlush = this.options.route === "errors" && this.options.queue.hasCritical();
          const now = Date.now();
          if (isFatalFlush) {
            if (this.options.fatalRateLimiter && !this.options.fatalRateLimiter.tryAcquire(now)) {
              this.rateLimitDeferrals++;
              this.deferredByRateLimit = true;
              this.ensureRateLimitTimer(this.options.fatalRateLimiter.msUntilAvailable(now));
              break;
            }
          } else {
            const estBytes = Math.min(this.options.queue.getBufferedWireBytes(), this.maxBatchBytes);
            const byteWait = this.options.byteRateLimiter ? this.options.byteRateLimiter.msUntilAvailable(estBytes, now) : 0;
            const routeWait = this.options.postRateLimiter ? this.options.postRateLimiter.msUntilAvailable(now) : 0;
            const globalWait = this.options.globalRateLimiter ? this.options.globalRateLimiter.msUntilAvailable(now) : 0;
            const waitMs = Math.max(byteWait, routeWait, globalWait);
            if (waitMs > 0) {
              this.rateLimitDeferrals++;
              this.deferredByRateLimit = true;
              this.ensureRateLimitTimer(waitMs);
              break;
            }
            const beforeWire2 = this.options.queue.getBufferedWireBytes();
            const batch2 = this.nextSerializableBatch();
            if (!batch2) break;
            const drainedWireBytes = Math.max(0, beforeWire2 - this.options.queue.getBufferedWireBytes());
            this.options.byteRateLimiter?.record(drainedWireBytes || estBytes, now);
            this.options.postRateLimiter?.tryAcquire(now);
            this.options.globalRateLimiter?.tryAcquire(now);
            if (this.options.queue.size() < this.getEffectiveMaxBatchSize()) {
              this.deferredByRateLimit = false;
            }
            if (this.options.queue.isEmpty()) {
              this.firstQueuedAt = 0;
              this.clearTimer();
            } else {
              this.firstQueuedAt = Date.now();
            }
            this.flushReasons[triggerReason]++;
            batchesSent++;
            this.activeSends++;
            this.batched += batch2.events.length;
            this.activeBatches.add(batch2.events);
            const sendPromise2 = this.sendBatch(batch2, deadline);
            this.activeSendPromises.add(sendPromise2);
            void sendPromise2.then(
              () => this.activeSendPromises.delete(sendPromise2),
              (error) => {
                this.activeSendPromises.delete(sendPromise2);
                (0, import_logger.getLogger)().warn("[TransportRouter] Unhandled batch send failure", { route: this.options.route, error });
              }
            );
            continue;
          }
        }
        const beforeWire = this.options.queue.getBufferedWireBytes();
        const batch = this.nextSerializableBatch();
        if (!batch) break;
        if (!bypassRateLimit && this.options.byteRateLimiter) {
          const drainedWireBytes = Math.max(0, beforeWire - this.options.queue.getBufferedWireBytes());
          this.options.byteRateLimiter.record(drainedWireBytes, Date.now());
        }
        if (this.options.queue.size() < this.getEffectiveMaxBatchSize()) {
          this.deferredByRateLimit = false;
        }
        if (this.options.queue.isEmpty()) {
          this.firstQueuedAt = 0;
          this.clearTimer();
        } else {
          this.firstQueuedAt = Date.now();
        }
        this.flushReasons[triggerReason]++;
        batchesSent++;
        this.activeSends++;
        this.batched += batch.events.length;
        this.activeBatches.add(batch.events);
        const sendPromise = this.sendBatch(batch, deadline);
        this.activeSendPromises.add(sendPromise);
        void sendPromise.then(
          () => this.activeSendPromises.delete(sendPromise),
          (error) => {
            this.activeSendPromises.delete(sendPromise);
            (0, import_logger.getLogger)().warn("[TransportRouter] Unhandled batch send failure", { route: this.options.route, error });
          }
        );
      }
    } finally {
      if (batchesSent === 0) {
        this.options.healthMonitor.cancelProbe(this.options.route);
      }
    }
  }
  isImmediateDispatch() {
    return Boolean(this.options.immediate && (this.options.maxWaitTimeMs === 0 || this.getEffectiveMaxBatchSize() === 1));
  }
  resolveFlushReason(force, reason) {
    if (force) return reason;
    if (this.isImmediateDispatch()) return "immediate";
    if (this.options.route === "errors" && this.options.queue.hasCritical()) return "immediate";
    if (this.options.queue.size() >= this.getEffectiveMaxBatchSize()) return "size";
    if (this.options.queue.getBufferedWireBytes() >= this.maxBatchBytes) return "bytes";
    if (this.hasMaxWaitElapsed()) return "timer";
    return null;
  }
  nextSerializableBatch() {
    const targetSize = this.deferredByRateLimit ? this.getDeferredMaxBatchSize() : this.getEffectiveMaxBatchSize();
    const batch = this.options.queue.drainForSendByBytes(targetSize, this.maxBatchBytes);
    if (batch.length === 0) return null;
    return { events: batch };
  }
  getDeferredMaxBatchSize() {
    const scaled = Math.floor(this.maxDeferredBatchSize * this.options.healthMonitor.batchScale(this.options.route));
    return Math.max(this.getEffectiveMaxBatchSize(), Math.min(scaled, this.serializationBatchSizeLimit));
  }
  async sendBatch(batch, deadline) {
    const startedAt = Date.now();
    const purgeGen = this.purgedGeneration;
    const { events } = batch;
    let lease = null;
    try {
      lease = await this.options.connectionManager.acquire(this.options.route);
    } catch (error) {
      (0, import_logger.getLogger)().warn("[TransportRouter] Connection acquisition failed", { route: this.options.route, error });
    }
    if (this.purgedGeneration !== purgeGen) {
      this.options.healthMonitor.cancelProbe(this.options.route);
      this.activeBatches.delete(events);
      lease?.release(true);
      this.activeSends--;
      this.batched -= events.length;
      return;
    }
    if (!lease) {
      this.options.healthMonitor.cancelProbe(this.options.route);
      this.activeBatches.delete(events);
      this.activeSends--;
      this.batched -= events.length;
      this.totalFailed += events.length;
      await this.persistOnFailure(events, "connection_acquire_failed");
      if (this.purgedGeneration === purgeGen) this.retryOrRetain(events);
      return;
    }
    try {
      const isGzip = (this.options.compression ?? (this.options.route === "crons" ? "none" : "gzip")) === "gzip";
      const compressionAlgo = isGzip ? "gzip" : "none";
      const scrubber = import_security_scrubber.SecurityScrubber.getInstance();
      const pool = import_serialization_pool.SerializationPool.getInstance();
      let wireBody;
      let originalPayloadBytes;
      let effectiveCompression = compressionAlgo;
      try {
        const compressionStart = isGzip ? (0, import_compression_diagnostics.compressionStarted)() : void 0;
        let serializeResult;
        let offloadThreshold = WORKER_SERIALIZATION_THRESHOLD_BYTES;
        let explicitOffload = false;
        try {
          const remoteThreshold = import_config_manager.ConfigManager.getCurrent()?.getConfigOrNull()?.transport?.workerOffloadThresholdBytes;
          if (typeof remoteThreshold === "number") {
            offloadThreshold = remoteThreshold;
            explicitOffload = true;
          }
        } catch {
        }
        const resource = getCachedResourceAttributes(scrubber);
        const prepared = scrubber && (0, import_wire_snapshot.prepareScrubbedBatch)(events, scrubber, this.options.route, resource);
        if (!prepared) for (const event of events) (0, import_wire_snapshot.restoreEvent)(event);
        const processed = prepared && pool && prepared.chars >= offloadThreshold ? await pool.tryPrepared(prepared, compressionAlgo, this.options.maxPayloadBytes, explicitOffload) : void 0;
        if (processed) {
          serializeResult = processed;
        } else if (prepared) {
          const encoded = (0, import_wire_snapshot.encodeWire)(prepared);
          const tooLarge = encoded.byteLength > this.options.maxPayloadBytes;
          const shouldCompress = isGzip && !tooLarge && encoded.byteLength >= import_compression.MIN_COMPRESSION_BYTES;
          const compressed = shouldCompress ? await (0, import_compression.compressGzip)(encoded) : encoded;
          const useCompressed = shouldCompress && compressed.byteLength < encoded.byteLength;
          serializeResult = {
            buffer: useCompressed ? compressed : encoded,
            algorithm: useCompressed ? "gzip" : "none",
            originalSize: encoded.byteLength,
            compressedSize: useCompressed ? compressed.byteLength : encoded.byteLength,
            tooLarge
          };
        } else if (pool && (events.length > 5 || events.reduce((bytes, event) => bytes + ("message" in event && typeof event.message === "string" ? event.message.length : 256), 0) >= offloadThreshold)) {
          serializeResult = await pool.serializeBatch({
            events,
            route: this.options.route,
            timestamp: Date.now(),
            privacyConfig: scrubber?.getPrivacyConfig(),
            compression: compressionAlgo,
            maxPayloadBytes: this.options.maxPayloadBytes,
            resource,
            canonicalMetadata: import_client.client.metadata
          });
        } else {
          const scrubbedBatch = scrubber ? scrubber.scrubBatch(events) : events.map((e) => (0, import_sanitizer.sanitizeEvent)(e));
          const safeBatch = scrubbedBatch.map((e) => (0, import_wire_snapshot.compactEventForWire)(e, resource, import_client.client.metadata));
          const payload = { events: safeBatch, route: this.options.route, timestamp: Date.now(), resource };
          const jsonStr = (0, import_safe_json.safeJsonStringify)(payload);
          const rawBuf = Buffer.from(jsonStr, "utf8");
          const tooLarge = rawBuf.byteLength > this.options.maxPayloadBytes;
          const shouldCompress = isGzip && !tooLarge && rawBuf.byteLength >= import_compression.MIN_COMPRESSION_BYTES;
          const compressed = shouldCompress ? await (0, import_compression.compressGzip)(rawBuf) : rawBuf;
          const useCompressed = shouldCompress && compressed.byteLength < rawBuf.byteLength;
          serializeResult = {
            buffer: useCompressed ? compressed : rawBuf,
            algorithm: useCompressed ? "gzip" : "none",
            originalSize: rawBuf.byteLength,
            compressedSize: useCompressed ? compressed.byteLength : rawBuf.byteLength,
            tooLarge
          };
        }
        effectiveCompression = serializeResult.algorithm;
        if (effectiveCompression === "gzip" && !serializeResult.tooLarge) (0, import_compression_diagnostics.compressionCompleted)(compressionStart);
        if (serializeResult.tooLarge) {
          if (events.length === 1) {
            this.totalDropped++;
            this.options.onDrop?.({
              route: this.options.route,
              reason: "event_too_large",
              count: 1,
              eventType: events[0]?.type
            });
            return;
          }
          const half = Math.max(1, Math.floor(events.length / 2));
          this.serializationBatchSizeLimit = Math.min(this.serializationBatchSizeLimit, half);
          const firstHalf = events.slice(0, half);
          const secondHalf = events.slice(half);
          this.options.queue.requeueFront(secondHalf);
          this.options.queue.requeueFront(firstHalf);
          return;
        }
        wireBody = serializeResult.buffer;
        originalPayloadBytes = serializeResult.originalSize;
      } catch (serializeErr) {
        for (const event of events) (0, import_wire_snapshot.restoreEvent)(event);
        if (events.length > 1) {
          (0, import_logger.getLogger)().warn("[TransportRouter] Batch serialization failed, isolating problematic events", {
            route: this.options.route,
            error: serializeErr,
            eventCount: events.length
          });
          const validEvents = [];
          for (const ev of events) {
            try {
              const testSafe = scrubber ? scrubber.scrubBatch([ev]) : [(0, import_sanitizer.sanitizeEvent)(ev)];
              (0, import_safe_json.safeJsonStringify)(testSafe[0]);
              validEvents.push(ev);
            } catch {
              this.totalDropped++;
              this.options.onDrop?.({
                route: this.options.route,
                reason: "serialization_failed",
                count: 1,
                eventType: ev?.type
              });
            }
          }
          if (validEvents.length > 0 && validEvents.length < events.length) {
            this.options.queue.requeueFront(validEvents);
            return;
          }
          this.totalDropped += events.length;
          this.options.onDrop?.({
            route: this.options.route,
            reason: "serialization_failed",
            count: events.length
          });
          return;
        }
        this.totalDropped += events.length;
        this.options.onDrop?.({
          route: this.options.route,
          reason: "serialization_failed",
          count: events.length,
          eventType: events[0]?.type
        });
        return;
      }
      const eventTypes = [...new Set(events.map((event) => event.type))];
      (0, import_logger.getLogger)().debug("[TransportRouter] Batch captured", {
        route: this.options.route,
        eventCount: events.length,
        eventTypes,
        queueSize: this.options.queue.size(),
        payloadBytes: originalPayloadBytes
      });
      (0, import_console_debug.sdkConsoleDebug)("batch captured", {
        route: this.options.route,
        eventCount: events.length,
        eventTypes,
        payloadBytes: originalPayloadBytes
      });
      (0, import_console_debug.sdkConsoleDebug)("batch built", {
        route: this.options.route,
        eventCount: events.length,
        eventTypes,
        payloadBytes: originalPayloadBytes
      });
      const configMgr = import_config_manager.ConfigManager.getCurrent();
      const activeRev = configMgr?.getConfigRevision();
      const activeHash = configMgr?.getConfigHash();
      const headers = {
        "Content-Type": this.options.definition.contentType,
        Authorization: `Bearer ${this.options.apiKey}`,
        "X-Route": this.options.route,
        "x-lynktrace-internal": "1",
        "x-pulse-internal": "1",
        Connection: this.options.keepAlive ? "keep-alive" : "close",
        ...effectiveCompression === "gzip" ? { "Content-Encoding": "gzip" } : effectiveCompression === "brotli" ? { "Content-Encoding": "br" } : {},
        ...typeof activeRev === "number" ? { "X-Config-Revision": String(activeRev) } : {},
        ...activeHash ? { "X-Config-Hash": activeHash } : {}
      };
      const controller = new AbortController();
      this.activeAbortControllers.add(controller);
      if (this.destroyed) {
        controller.abort();
      }
      const timeout = setTimeout(() => {
        controller.abort();
      }, this.options.socketTimeoutMs);
      if (typeof timeout?.unref === "function") timeout.unref();
      try {
        const requestBody = new Uint8Array(wireBody.buffer, wireBody.byteOffset, wireBody.byteLength);
        (0, import_logger.getLogger)().debug("[TransportRouter] Sending batch", {
          route: this.options.route,
          method: this.options.definition.method,
          eventCount: events.length,
          eventTypes,
          compression: effectiveCompression,
          configuredCompression: this.options.compression
        });
        (0, import_console_debug.sdkConsoleDebug)("batch sending", {
          route: this.options.route,
          method: this.options.definition.method,
          eventCount: events.length,
          eventTypes,
          compression: effectiveCompression
        });
        logTransportConsole("request", {
          route: this.options.route,
          method: this.options.definition.method,
          eventCount: events.length,
          eventTypes,
          compression: effectiveCompression
        });
        (0, import_console_debug.sdkConsoleDebug)("batch send request", {
          route: this.options.route,
          method: this.options.definition.method,
          eventCount: events.length,
          eventTypes,
          compression: effectiveCompression
        });
        const { url, fallbackUrl } = this.options.definition;
        const useNodeHttp = !this.hasCustomFetch;
        const sendImpl = useNodeHttp ? (input, reqInit) => {
          const target = String(input);
          if ((0, import_proxy.hasProxyForTarget)(target)) {
            const dispatcher2 = (0, import_proxy.getProxyDispatcher)(target);
            return this.fetchImpl(input, { ...reqInit, ...dispatcher2 ? { dispatcher: dispatcher2 } : {} });
          }
          return (0, import_node_http_client.sendNodeHttpRequest)(
            target,
            {
              method: reqInit?.method ?? this.options.definition.method,
              headers,
              body: requestBody,
              signal: reqInit?.signal ?? controller.signal,
              keepAlive: this.options.keepAlive
            },
            this.options.connectionManager.getNodeAgents?.(),
            this.options.socketTimeoutMs
          );
        } : this.fetchImpl;
        const dispatcher = !useNodeHttp ? (0, import_proxy.getProxyDispatcher)(url) ?? this.options.connectionManager.getDispatcher?.(this.options.route) : void 0;
        const request = {
          method: this.options.definition.method,
          headers,
          body: requestBody,
          signal: controller.signal,
          redirect: "manual",
          ...dispatcher ? { dispatcher } : {}
        };
        const response = await (0, import_otel_suppress.withTracingSuppressed)(
          () => fallbackUrl ? (0, import_failover.sendWithFallback)(
            sendImpl,
            url,
            fallbackUrl,
            request,
            controller.signal,
            Math.min(this.options.socketTimeoutMs, deadline === void 0 ? Infinity : Math.max(1, deadline - Date.now())),
            events.length
          ) : sendImpl(url, request)
        );
        const latency = Date.now() - startedAt;
        import_quota_controller.quotaController.inspectResponse(response.status, response.headers, this.options.route);
        logTransportConsole("response", {
          route: this.options.route,
          statusCode: response.status,
          ok: response.ok,
          latencyMs: latency,
          eventCount: events.length,
          contentType: response.headers.get("content-type") ?? void 0
        });
        (0, import_console_debug.sdkConsoleDebug)("batch send response", {
          route: this.options.route,
          statusCode: response.status,
          ok: response.ok,
          latencyMs: latency,
          eventCount: events.length
        });
        if (response.ok) {
          this.options.healthMonitor.recordSuccess(this.options.route, latency);
          if (this.serializationBatchSizeLimit < this.options.maxBatchSize && originalPayloadBytes < this.options.maxPayloadBytes / 2) {
            this.serializationBatchSizeLimit = Math.min(
              this.options.maxBatchSize,
              Math.max(this.serializationBatchSizeLimit + 1, Math.floor(this.serializationBatchSizeLimit * 1.25))
            );
          }
          this.totalSent += events.length;
          this.totalRequests++;
          this.totalBatchEvents += events.length;
          for (const event of events) {
            const key = event.eventId ?? "";
            this.retryAttempts.delete(key);
            this.firstAttemptTimestamps.delete(key);
          }
          import_cost_governor.costGovernor.recordBytesSent(originalPayloadBytes);
          await this.discardOnSuccess(events);
          (0, import_logger.getLogger)().debug("[TransportRouter] Batch send successful", {
            route: this.options.route,
            statusCode: response.status,
            latencyMs: latency,
            eventCount: events.length,
            payloadBytes: originalPayloadBytes,
            wireBytes: wireBody.byteLength
          });
          (0, import_console_debug.sdkConsoleDebug)("batch send successful", {
            route: this.options.route,
            statusCode: response.status,
            latencyMs: latency,
            eventCount: events.length,
            payloadBytes: originalPayloadBytes,
            wireBytes: wireBody.byteLength
          });
          (0, import_config_manager.inspectTelemetryResponse)(response);
          for (const plugin of import_client.client.plugins) {
            if (typeof plugin.afterSend === "function") {
              for (const event of events) (0, import_wire_snapshot.restoreEvent)(event);
              try {
                const hookId = `plugin:${plugin.meta.name}:afterSend`;
                (0, import_observe_async_result.invokeAsyncHook)(hookId, () => plugin.afterSend(events), "Plugin afterSend", {
                  pluginName: plugin.meta.name
                });
              } catch (pluginErr) {
                (0, import_logger.getLogger)().error("Plugin afterSend failed", { plugin: plugin.meta.name, error: pluginErr });
              }
            }
          }
          try {
            await response.text().catch(() => void 0);
          } catch {
          }
        } else if (response.status >= 500 || response.status === 429 || response.status === 408) {
          const retryAfterHeader = response.headers.get("retry-after");
          await response.body?.cancel().catch(() => void 0);
          (0, import_logger.getLogger)().warn("[TransportRouter] Retryable batch response", {
            route: this.options.route,
            statusCode: response.status,
            eventCount: events.length
          });
          (0, import_console_debug.sdkConsoleDebug)("batch send failed", {
            route: this.options.route,
            statusCode: response.status,
            retryable: true,
            failureKind: "http_response",
            eventCount: events.length
          });
          if (this.purgedGeneration !== purgeGen) return;
          this.options.healthMonitor.recordFailure(this.options.route);
          this.totalFailed += events.length;
          await this.persistOnFailure(events, `http_${response.status}`);
          if (this.purgedGeneration === purgeGen) {
            const retryAfterMs = retryAfterHeader ? parseRetryAfterHeader(retryAfterHeader) : null;
            this.retryOrRetain(events, retryAfterMs);
          }
        } else {
          await response.body?.cancel().catch(() => void 0);
          (0, import_logger.getLogger)().warn("[TransportRouter] Non-retryable batch response", {
            route: this.options.route,
            statusCode: response.status,
            eventCount: events.length
          });
          (0, import_console_debug.sdkConsoleDebug)("batch send failed", {
            route: this.options.route,
            statusCode: response.status,
            retryable: false,
            failureKind: "http_response",
            eventCount: events.length
          });
          this.options.healthMonitor.recordFailure(this.options.route);
          this.totalDropped += events.length;
          for (const event of events) {
            const key = event.eventId ?? "";
            this.retryAttempts.delete(key);
            this.firstAttemptTimestamps.delete(key);
          }
          const nonRetryErr = new Error(`Transport non-retryable response (status ${response.status})`);
          for (const plugin of import_client.client.plugins) {
            if (typeof plugin.onTransportError === "function") {
              try {
                const hookId = `plugin:${plugin.meta.name}:onTransportError`;
                for (const event of events) (0, import_wire_snapshot.restoreEvent)(event);
                (0, import_observe_async_result.invokeAsyncHook)(hookId, () => plugin.onTransportError(nonRetryErr, events), "Plugin onTransportError", {
                  pluginName: plugin.meta.name
                });
              } catch (pluginErr) {
                (0, import_logger.getLogger)().error("Plugin onTransportError failed", { plugin: plugin.meta.name, error: pluginErr });
              }
            }
          }
          this.options.onDrop?.({
            route: this.options.route,
            reason: "route_unavailable",
            count: events.length,
            eventType: events[0]?.type
          });
        }
      } finally {
        clearTimeout(timeout);
        this.activeAbortControllers.delete(controller);
      }
    } catch (error) {
      const normalizedError = (0, import_errors.toError)(error);
      const aborted = normalizedError.name === "AbortError" || normalizedError.message.toLowerCase().includes("aborted");
      const abortReason = aborted ? this.destroyed ? "shutdown" : "timeout" : void 0;
      if (this.purgedGeneration !== purgeGen) {
        this.totalDropped += events.length;
        return;
      }
      this.options.healthMonitor.recordFailure(this.options.route);
      this.totalFailed += events.length;
      await this.persistOnFailure(events, "network_error");
      if (this.purgedGeneration === purgeGen) this.retryOrRetain(events);
      (0, import_logger.getLogger)().warn("[TransportRouter] Batch send failed", {
        route: this.options.route,
        error: normalizedError,
        errorName: normalizedError.name,
        errorMessage: normalizedError.message,
        errorCode: getErrorCode(normalizedError),
        errorCause: summarizeErrorCause(normalizedError.cause),
        abortReason,
        aborted,
        eventCount: events.length
      });
    } finally {
      this.options.healthMonitor.cancelProbe(this.options.route);
      this.activeBatches.delete(events);
      lease.release(true);
      this.activeSends--;
      this.batched -= events.length;
      if (this.options.queue.isEmpty()) {
        this.firstQueuedAt = 0;
      } else if (this.firstQueuedAt === 0) {
        this.firstQueuedAt = Date.now();
      }
      if (this.purgedGeneration === purgeGen) this.pump();
    }
  }
  retryOrRetain(events, retryAfterMs) {
    if (this.destroyed) {
      const retained = events.filter((event) => !this.handedOffEvents.has(event));
      this.options.queue.requeueFront(retained);
      for (const event of events) {
        const key = event.eventId ?? "";
        if (key) {
          this.retryAttempts.delete(key);
          this.firstAttemptTimestamps.delete(key);
        }
      }
      return;
    }
    if (!this.options.retry.enabled || this.options.retry.maxRetries <= 0) return;
    const now = Date.now();
    if (this.firstAttemptTimestamps.size > 1e3) {
      for (const [k, timestamp] of this.firstAttemptTimestamps.entries()) {
        if (now - timestamp > MAX_BATCH_RETENTION_AGE_MS) {
          this.firstAttemptTimestamps.delete(k);
          this.retryAttempts.delete(k);
        }
      }
    }
    const MAX_TRACKED_RETRIES = 5e3;
    if (this.firstAttemptTimestamps.size > MAX_TRACKED_RETRIES) {
      const excess = this.firstAttemptTimestamps.size - MAX_TRACKED_RETRIES;
      let evicted = 0;
      for (const k of this.firstAttemptTimestamps.keys()) {
        this.firstAttemptTimestamps.delete(k);
        this.retryAttempts.delete(k);
        evicted++;
        if (evicted >= excess) break;
      }
    }
    const retryable = [];
    let retryBytes = 0;
    let highestAttempt = 0;
    for (const event of events) {
      const key = event.eventId || (event.eventId = (0, import_uuid.generateId)());
      const firstAttempt = this.firstAttemptTimestamps.get(key) ?? now;
      this.firstAttemptTimestamps.delete(key);
      this.firstAttemptTimestamps.set(key, firstAttempt);
      const bytes = (0, import_transport_event_queue.estimateEventBytes)(event);
      const budget = this.options.budget;
      const overByteBudget = budget ? !budget.ensureSpace(bytes, (0, import_transport_event_queue.routeEvictionRank)(this.options.route)) : this.delayedBytes + retryBytes + bytes > import_transport_event_queue.MAX_BUFFERED_BYTES_PER_ROUTE;
      if (now - firstAttempt > MAX_BATCH_RETENTION_AGE_MS || overByteBudget || this.delayedEventCount + retryable.length >= Math.min(MAX_TRACKED_RETRIES, this.options.queue.maxSize)) {
        this.retryAttempts.delete(key);
        this.firstAttemptTimestamps.delete(key);
        this.totalDropped++;
        this.options.onDrop?.({
          route: this.options.route,
          reason: "route_unavailable",
          count: 1,
          eventType: event.type,
          eventId: event.eventId
        });
        continue;
      }
      const attempt = (this.retryAttempts.get(key) ?? 0) + 1;
      if (attempt > this.options.retry.maxRetries) {
        this.retryAttempts.delete(key);
        this.firstAttemptTimestamps.delete(key);
        this.totalDropped++;
        const exhaustedErr = new Error(`Transport retry limit (${this.options.retry.maxRetries}) exceeded`);
        for (const plugin of import_client.client.plugins) {
          if (typeof plugin.onTransportError === "function") {
            try {
              const hookId = `plugin:${plugin.meta.name}:onTransportError`;
              (0, import_observe_async_result.invokeAsyncHook)(hookId, () => plugin.onTransportError(exhaustedErr, [event]), "Plugin onTransportError", {
                pluginName: plugin.meta.name
              });
            } catch (pluginErr) {
              (0, import_logger.getLogger)().error("Plugin onTransportError failed", { plugin: plugin.meta.name, error: pluginErr });
            }
          }
        }
        this.options.onDrop?.({
          route: this.options.route,
          reason: "route_unavailable",
          count: 1,
          eventType: event.type,
          eventId: event.eventId
        });
        continue;
      }
      this.retryAttempts.set(key, attempt);
      highestAttempt = Math.max(highestAttempt, attempt);
      retryable.push(event);
      retryBytes += bytes;
      this.options.budget?.charge(bytes);
    }
    if (retryable.length === 0) return;
    this.delayedEventCount += retryable.length;
    this.delayedBytes += retryBytes;
    this.totalRetries += retryable.length;
    const delayMs = retryDelay(this.options.retry, highestAttempt, retryAfterMs);
    let resolveRetry;
    const pending = new Promise((resolve) => {
      resolveRetry = resolve;
    });
    this.pendingRetryPromises.add(pending);
    const timer = setTimeout(() => {
      this.delayedEventCount -= retryable.length;
      this.delayedBytes -= retryBytes;
      this.options.budget?.release(retryBytes);
      this.pendingRetryTimers.delete(timer);
      this.pendingRetryPromises.delete(pending);
      this.options.queue.requeueFront(retryable);
      if (!this.destroyed) this.ensureTimer(true);
      resolveRetry();
    }, delayMs);
    timer.unref?.();
    this.pendingRetryTimers.set(timer, { events: retryable, bytes: retryBytes, resolve: resolveRetry });
  }
  cancelPendingRetries() {
    for (const [timer, pending] of this.pendingRetryTimers) {
      clearTimeout(timer);
      this.options.budget?.release(pending.bytes);
      this.options.queue.requeueFront(pending.events);
      pending.resolve();
    }
    this.delayedEventCount = 0;
    this.delayedBytes = 0;
    this.pendingRetryTimers.clear();
    this.pendingRetryPromises.clear();
  }
  async persistOnFailure(batch, reason) {
    try {
      for (const event of batch) (0, import_wire_snapshot.restoreEvent)(event);
      if (!import_persistent_storage.persistentStorage.isInitialized) return;
      const survivable = batch.filter((event) => {
        if (this.persistedEvents.has(event)) return false;
        if (!import_persistence_governor.persistenceGovernor.shouldPersist(event)) return false;
        this.persistedEvents.add(event);
        return true;
      });
      if (survivable.length > 0) {
        import_persistent_storage.persistentStorage.persistBatch(survivable);
        await import_persistent_storage.persistentStorage.flush();
      }
    } catch (error) {
      (0, import_logger.getLogger)().debug("[TransportRouter] Failed to persist failed batch", {
        route: this.options.route,
        reason,
        eventCount: batch.length,
        error
      });
    }
  }
  async discardOnSuccess(batch) {
    if (!import_persistent_storage.persistentStorage.isInitialized) return;
    await import_persistent_storage.persistentStorage.discard(batch).catch((error) => {
      (0, import_logger.getLogger)().debug("[TransportRouter] Failed to discard delivered batch", {
        route: this.options.route,
        eventCount: batch.length,
        error
      });
    });
  }
  getEffectiveMaxBatchSize() {
    return this.effectiveMaxBatchSize();
  }
  effectiveMaxBatchSize() {
    const scaled = Math.floor(this.options.maxBatchSize * this.options.healthMonitor.batchScale(this.options.route));
    return Math.max(1, Math.min(scaled, this.serializationBatchSizeLimit));
  }
  getEffectiveConcurrency() {
    return this.effectiveConcurrency();
  }
  effectiveConcurrency() {
    const limit = this.options.connectionManager.maxForRoute(this.options.route);
    const scaled = Math.floor(limit * this.options.healthMonitor.concurrencyScale(this.options.route));
    const warmed = this.totalRequests >= WARMUP_SUCCESS_THRESHOLD ? scaled : Math.min(scaled, this.totalRequests + 1 + Math.min(3, Math.floor(this.options.queue.size() / this.getEffectiveMaxBatchSize())));
    return Math.max(1, warmed);
  }
  hasMaxWaitElapsed() {
    return this.maxWaitElapsed();
  }
  maxWaitElapsed() {
    if (!this.firstQueuedAt) return false;
    return Date.now() - this.firstQueuedAt >= this.getEffectiveMaxWaitMs();
  }
  getEffectiveMaxWaitMs(forceExtended = false) {
    return this.effectiveMaxWaitMs(forceExtended);
  }
  effectiveMaxWaitMs(forceExtended = false) {
    const state = this.options.healthMonitor.snapshot(this.options.route).healthState;
    return forceExtended || state !== "HEALTHY" ? this.options.maxWaitTimeMs * 2 : this.options.maxWaitTimeMs;
  }
  ensureTimer(extended = false) {
    if (this.timer) return;
    const waitMs = this.getEffectiveMaxWaitMs(extended);
    this.timer = setTimeout(() => {
      this.timer = null;
      (0, import_otel_suppress.withTracingSuppressed)(() => {
        this.pump(true, void 0, "timer");
      });
    }, waitMs);
    this.timer.unref?.();
  }
  ensureRateLimitTimer(waitMs) {
    if (this.rateLimitTimer || this.destroyed) return;
    this.rateLimitTimer = setTimeout(() => {
      this.rateLimitTimer = null;
      (0, import_otel_suppress.withTracingSuppressed)(() => {
        this.pump(false, void 0, "other");
      });
    }, Math.max(5, waitMs));
    this.rateLimitTimer.unref?.();
  }
  clearTimer() {
    if (!this.timer) return;
    clearTimeout(this.timer);
    this.timer = null;
  }
  clearRateLimitTimer() {
    if (!this.rateLimitTimer) return;
    clearTimeout(this.rateLimitTimer);
    this.rateLimitTimer = null;
  }
}
function getErrorCode(error) {
  return error.code;
}
function summarizeErrorCause(cause) {
  if (cause === void 0) return void 0;
  if (cause instanceof Error) {
    return {
      name: cause.name,
      message: cause.message,
      code: getErrorCode(cause)
    };
  }
  if (typeof cause === "string") return cause;
  if (cause && typeof cause === "object") {
    const code = cause.code;
    const message = cause.message;
    return {
      type: cause.constructor?.name,
      ...code !== void 0 ? { code } : {},
      ...message !== void 0 ? { message } : {}
    };
  }
  return String(cause);
}
async function settleWithin(promises, timeoutMs) {
  let timer;
  try {
    return await Promise.race([
      Promise.allSettled(promises).then(() => true),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(false), timeoutMs);
      })
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
function logTransportConsole(direction, details) {
  if (process.env["LYNKTRACE_TRANSPORT_CONSOLE"] !== "true" && process.env["PULSE_TRANSPORT_CONSOLE"] !== "true") return;
  const status = typeof details["statusCode"] === "number" ? details["statusCode"] : void 0;
  const count = typeof details["eventCount"] === "number" ? details["eventCount"] : void 0;
  console.log(`[Telemetry transport] ${direction}`, {
    ...status !== void 0 ? { statusCode: status } : {},
    ...count !== void 0 ? { eventCount: count } : {}
  });
}
function retryDelay(config, attempt, retryAfterMs) {
  if (typeof retryAfterMs === "number" && retryAfterMs > 0) {
    return Math.min(6e4, retryAfterMs);
  }
  const base = Math.max(0, config.baseDelayMs);
  let delay = base;
  if (config.backoff === "fixed") {
    delay = base;
  } else if (config.backoff === "linear") {
    delay = Math.min(3e4, base * attempt);
  } else {
    delay = Math.min(3e4, base * 2 ** Math.max(0, attempt - 1));
  }
  const jitter = 0.8 + Math.random() * 0.4;
  return Math.max(50, Math.floor(delay * jitter));
}
function parseRetryAfterHeader(headerValue) {
  const trimmed = headerValue.trim();
  if (!trimmed) return null;
  const seconds = Number(trimmed);
  if (!Number.isNaN(seconds) && seconds >= 0) {
    return Math.min(36e5, Math.floor(seconds * 1e3));
  }
  const dateMs = Date.parse(trimmed);
  if (!Number.isNaN(dateMs)) {
    const diff = dateMs - Date.now();
    return Math.max(0, Math.min(36e5, diff));
  }
  return null;
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  BatchManager,
  ByteRateLimiter,
  PostRateLimiter
});
