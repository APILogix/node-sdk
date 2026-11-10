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
  BatchManager: () => BatchManager
});
module.exports = __toCommonJS(batch_manager_exports);
var import_logger = require("../utils/logger.js");
var import_transport_event_queue = require("./transport-event-queue.js");
var import_connection_manager = require("./connection-manager.js");
var import_health_monitor = require("./health-monitor.js");
var import_api = require("@opentelemetry/api");
var import_core = require("@opentelemetry/core");
var import_security_scrubber = require("../processors/security-scrubber.js");
var import_sanitizer = require("../processors/sanitizer.js");
var import_persistent_storage = require("../storage/persistent-storage.js");
var import_persistence_governor = require("../storage/persistence-governor.js");
var import_cost_governor = require("../utils/cost-governor.js");
var import_compression = require("../utils/compression.js");
var import_config_manager = require("../core/config-manager.js");
var import_quota_controller = require("../core/quota-controller.js");
var import_errors = require("../core/errors.js");
var import_console_debug = require("../utils/console-debug.js");
var import_serialization_pool = require("./serialization-pool.js");
var import_safe_json = require("../utils/safe-json.js");
var import_uuid = require("../utils/uuid.js");
var import_client = require("../core/client.js");
var import_observe_async_result = require("../utils/observe-async-result.js");
const WORKER_SERIALIZATION_THRESHOLD_BYTES = 50 * 1024;
const WARMUP_SUCCESS_THRESHOLD = 5;
const MAX_BATCH_RETENTION_AGE_MS = 3e5;
class BatchManager {
  constructor(options) {
    this.options = options;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }
  options;
  timer = null;
  activeSends = 0;
  activeSendPromises = /* @__PURE__ */ new Set();
  activeBatches = /* @__PURE__ */ new Set();
  activeAbortControllers = /* @__PURE__ */ new Set();
  handedOffEvents = /* @__PURE__ */ new WeakSet();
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
  destroyed = false;
  firstQueuedAt = 0;
  fetchImpl;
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
    if (this.options.queue.size() >= this.getEffectiveMaxBatchSize()) {
      this.pump();
    } else {
      this.ensureTimer();
    }
    return true;
  }
  /** Drain without event-loop polling; waits only on tracked work promises. */
  async flush() {
    this.clearTimer();
    const deadline = Date.now() + 4e3;
    const failedAtStart = this.totalFailed;
    const droppedAtStart = this.totalDropped;
    let deferBackoffRetries = import_quota_controller.quotaController.isExhausted();
    while (true) {
      if (import_quota_controller.quotaController.isExhausted()) deferBackoffRetries = true;
      const hasWork = !this.options.queue.isEmpty() || this.activeSendPromises.size > 0 || !deferBackoffRetries && this.pendingRetryPromises.size > 0;
      if (!hasWork) break;
      this.pump(true);
      const work = [
        ...this.activeSendPromises,
        ...deferBackoffRetries ? [] : this.pendingRetryPromises
      ];
      if (work.length === 0) break;
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) break;
      const completed = await settleWithin(work, remainingMs);
      if (!completed) break;
      const newFailures = this.totalFailed - failedAtStart + (this.totalDropped - droppedAtStart);
      if (newFailures >= Math.max(5, this.options.retry.maxRetries + 1)) break;
    }
  }
  /**
   * Stop new work, cancel delayed retries, abort active requests, and return
   * any batches that could not be quiesced within the bounded wait.
   */
  async shutdown(timeoutMs = 4e3) {
    this.destroyed = true;
    this.clearTimer();
    this.cancelPendingRetries();
    for (const controller of this.activeAbortControllers) controller.abort();
    const completed = await settleWithin([...this.activeSendPromises], Math.max(1, timeoutMs));
    this.cancelPendingRetries();
    this.retryAttempts.clear();
    this.firstAttemptTimestamps.clear();
    if (completed) return [];
    const residual = [...this.activeBatches].flatMap((events) => [...events]);
    for (const event of residual) this.handedOffEvents.add(event);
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
      avgBatchSize: this.totalRequests > 0 ? this.totalBatchEvents / this.totalRequests : 0
    };
  }
  /** Snapshot all unsent work synchronously for the process `exit` hook. */
  drainForExit() {
    const events = this.options.queue.drain(this.options.queue.size());
    for (const batch of this.activeBatches) events.push(...batch);
    for (const retry of this.pendingRetryTimers.values()) events.push(...retry.events);
    const seen = /* @__PURE__ */ new Set();
    return events.filter((event) => {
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
  pump(force = false) {
    if (this.destroyed && !force) return;
    if (!this.options.healthMonitor.canSend(this.options.route)) {
      this.ensureTimer(true);
      return;
    }
    const concurrency = this.getEffectiveConcurrency();
    while (this.activeSends < concurrency && !this.options.queue.isEmpty()) {
      if (!force && this.options.queue.size() < this.options.minBatchSize && !this.hasMaxWaitElapsed()) {
        this.ensureTimer();
        break;
      }
      const batch = this.nextSerializableBatch();
      if (!batch) break;
      this.activeSends++;
      this.batched += batch.events.length;
      this.activeBatches.add(batch.events);
      const sendPromise = this.sendBatch(batch);
      this.activeSendPromises.add(sendPromise);
      void sendPromise.then(
        () => this.activeSendPromises.delete(sendPromise),
        (error) => {
          this.activeSendPromises.delete(sendPromise);
          (0, import_logger.getLogger)().warn("[TransportRouter] Unhandled batch send failure", { route: this.options.route, error });
        }
      );
    }
  }
  nextSerializableBatch() {
    const targetSize = this.getEffectiveMaxBatchSize();
    const batch = this.options.queue.drain(targetSize);
    if (batch.length === 0) return null;
    return { events: batch };
  }
  async sendBatch(batch) {
    const startedAt = Date.now();
    const { events } = batch;
    const lease = await this.options.connectionManager.acquire(this.options.route);
    if (!lease) {
      this.activeBatches.delete(events);
      this.activeSends--;
      this.batched -= events.length;
      this.totalFailed += events.length;
      await this.persistOnFailure(events, "connection_acquire_failed");
      this.retryOrRetain(events);
      return;
    }
    try {
      const isGzip = (this.options.compression ?? (this.options.route === "crons" ? "none" : "gzip")) === "gzip";
      const compressionAlgo = isGzip ? "gzip" : "none";
      const scrubber = import_security_scrubber.SecurityScrubber.getInstance();
      const privacyConfig = scrubber?.getPrivacyConfig();
      const pool = import_serialization_pool.SerializationPool.getInstance();
      let wireBody;
      let originalPayloadBytes;
      try {
        let serializeResult;
        let offloadThreshold = WORKER_SERIALIZATION_THRESHOLD_BYTES;
        try {
          const remoteThreshold = import_config_manager.ConfigManager.getCurrent()?.getConfigOrNull()?.transport?.workerOffloadThresholdBytes;
          if (typeof remoteThreshold === "number") {
            offloadThreshold = remoteThreshold;
          }
        } catch {
        }
        const estimatedBytes = events.reduce((acc, ev) => acc + (typeof ev.message === "string" ? ev.message.length : 256), 0);
        const shouldOffload = Boolean(pool && (this.options.route === "profiles" || events.length > 5 || estimatedBytes >= offloadThreshold));
        if (shouldOffload && pool) {
          serializeResult = await pool.serializeBatch({
            events,
            route: this.options.route,
            timestamp: Date.now(),
            privacyConfig,
            compression: compressionAlgo,
            maxPayloadBytes: this.options.maxPayloadBytes
          });
        } else {
          const safeBatch = scrubber ? scrubber.scrubBatch(events) : events.map((e) => (0, import_sanitizer.sanitizeEvent)(e));
          const payload = { events: safeBatch, route: this.options.route, timestamp: Date.now() };
          const jsonStr = (0, import_safe_json.safeJsonStringify)(payload);
          const rawBuf = Buffer.from(jsonStr, "utf8");
          const compressed = isGzip ? await (0, import_compression.compressGzip)(rawBuf) : rawBuf;
          serializeResult = {
            buffer: compressed,
            algorithm: compressionAlgo,
            originalSize: rawBuf.byteLength,
            compressedSize: compressed.byteLength,
            tooLarge: rawBuf.byteLength > this.options.maxPayloadBytes
          };
        }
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
          const firstHalf = events.slice(0, half);
          const secondHalf = events.slice(half);
          this.options.queue.requeueFront(secondHalf);
          this.options.queue.requeueFront(firstHalf);
          return;
        }
        wireBody = serializeResult.buffer;
        originalPayloadBytes = serializeResult.originalSize;
      } catch (serializeErr) {
        if (this.options.route === "profiles") {
          this.totalDropped += events.length;
          this.options.onDrop?.({
            route: this.options.route,
            reason: "serialization_failed",
            count: events.length,
            eventType: events[0]?.type,
            eventId: events[0]?.eventId
          });
          return;
        }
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
          if (validEvents.length > 0) {
            this.options.queue.requeueFront(validEvents);
          }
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
      (0, import_logger.getLogger)().debug("[TransportRouter] Batch captured", {
        route: this.options.route,
        eventCount: events.length,
        eventTypes: [...new Set(events.map((event) => event.type))],
        queueSize: this.options.queue.size(),
        payloadBytes: originalPayloadBytes
      });
      (0, import_console_debug.sdkConsoleDebug)("batch captured", {
        route: this.options.route,
        eventCount: events.length,
        eventTypes: [...new Set(events.map((event) => event.type))],
        payloadBytes: originalPayloadBytes
      });
      (0, import_console_debug.sdkConsoleDebug)("batch built", {
        route: this.options.route,
        eventCount: events.length,
        eventTypes: [...new Set(events.map((event) => event.type))],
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
        ...isGzip ? { "Content-Encoding": "gzip" } : {},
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
          eventTypes: [...new Set(events.map((event) => event.type))],
          compression: compressionAlgo,
          configuredCompression: this.options.compression
        });
        (0, import_console_debug.sdkConsoleDebug)("batch sending", {
          route: this.options.route,
          method: this.options.definition.method,
          eventCount: events.length,
          eventTypes: [...new Set(events.map((event) => event.type))],
          compression: compressionAlgo
        });
        logTransportConsole("request", {
          route: this.options.route,
          method: this.options.definition.method,
          eventCount: events.length,
          eventTypes: [...new Set(events.map((event) => event.type))],
          compression: compressionAlgo
        });
        (0, import_console_debug.sdkConsoleDebug)("batch send request", {
          route: this.options.route,
          method: this.options.definition.method,
          eventCount: events.length,
          eventTypes: [...new Set(events.map((event) => event.type))],
          compression: compressionAlgo
        });
        const response = await this.fetchImpl(this.options.definition.url, {
          method: this.options.definition.method,
          headers,
          body: requestBody,
          signal: controller.signal,
          redirect: "manual"
        });
        const latency = Date.now() - startedAt;
        import_quota_controller.quotaController.inspectResponse(response.status, response.headers);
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
              try {
                const hookId = `plugin:${plugin.meta.name}:afterSend`;
                if (!(0, import_observe_async_result.canInvokeAsyncHook)(hookId)) continue;
                (0, import_observe_async_result.observeAsyncResult)(plugin.afterSend(events), "Plugin afterSend", {
                  pluginName: plugin.meta.name
                }, hookId);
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
          this.options.healthMonitor.recordFailure(this.options.route);
          this.totalFailed += events.length;
          await this.persistOnFailure(events, `http_${response.status}`);
          const retryAfterMs = retryAfterHeader ? parseRetryAfterHeader(retryAfterHeader) : null;
          this.retryOrRetain(events, retryAfterMs);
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
                if (!(0, import_observe_async_result.canInvokeAsyncHook)(hookId)) continue;
                (0, import_observe_async_result.observeAsyncResult)(plugin.onTransportError(nonRetryErr, events), "Plugin onTransportError", {
                  pluginName: plugin.meta.name
                }, hookId);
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
      this.options.healthMonitor.recordFailure(this.options.route);
      this.totalFailed += events.length;
      await this.persistOnFailure(events, "network_error");
      this.retryOrRetain(events);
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
      this.activeBatches.delete(events);
      lease.release(true);
      this.activeSends--;
      this.batched -= events.length;
      if (this.options.queue.isEmpty()) {
        this.firstQueuedAt = 0;
      } else if (this.firstQueuedAt === 0) {
        this.firstQueuedAt = Date.now();
      }
      this.pump();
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
    let highestAttempt = 0;
    for (const event of events) {
      const key = event.eventId || (event.eventId = (0, import_uuid.generateId)());
      const firstAttempt = this.firstAttemptTimestamps.get(key) ?? now;
      this.firstAttemptTimestamps.delete(key);
      this.firstAttemptTimestamps.set(key, firstAttempt);
      if (now - firstAttempt > MAX_BATCH_RETENTION_AGE_MS) {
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
              if (!(0, import_observe_async_result.canInvokeAsyncHook)(hookId)) continue;
              (0, import_observe_async_result.observeAsyncResult)(plugin.onTransportError(exhaustedErr, [event]), "Plugin onTransportError", {
                pluginName: plugin.meta.name
              }, hookId);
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
    }
    if (retryable.length === 0) return;
    this.totalRetries += retryable.length;
    const delayMs = retryDelay(this.options.retry, highestAttempt, retryAfterMs);
    let resolveRetry;
    const pending = new Promise((resolve) => {
      resolveRetry = resolve;
    });
    this.pendingRetryPromises.add(pending);
    const timer = setTimeout(() => {
      this.pendingRetryTimers.delete(timer);
      this.pendingRetryPromises.delete(pending);
      this.options.queue.requeueFront(retryable);
      if (!this.destroyed) this.ensureTimer(true);
      resolveRetry();
    }, delayMs);
    timer.unref?.();
    this.pendingRetryTimers.set(timer, { events: retryable, resolve: resolveRetry });
  }
  cancelPendingRetries() {
    for (const [timer, pending] of this.pendingRetryTimers) {
      clearTimeout(timer);
      this.options.queue.requeueFront(pending.events);
      pending.resolve();
    }
    this.pendingRetryTimers.clear();
    this.pendingRetryPromises.clear();
  }
  async persistOnFailure(batch, reason) {
    try {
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
    return Math.max(1, scaled);
  }
  getEffectiveConcurrency() {
    return this.effectiveConcurrency();
  }
  effectiveConcurrency() {
    const limit = this.options.connectionManager.maxForRoute(this.options.route);
    const scaled = Math.floor(limit * this.options.healthMonitor.concurrencyScale(this.options.route));
    const warmed = this.totalRequests >= WARMUP_SUCCESS_THRESHOLD ? scaled : Math.min(scaled, this.totalRequests + 1);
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
      import_api.context.with((0, import_core.suppressTracing)(import_api.context.active()), () => {
        this.pump(true);
      });
    }, waitMs);
    this.timer.unref?.();
  }
  clearTimer() {
    if (!this.timer) return;
    clearTimeout(this.timer);
    this.timer = null;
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
  BatchManager
});
