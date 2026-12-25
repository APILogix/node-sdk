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
var transport_router_exports = {};
__export(transport_router_exports, {
  DEFAULT_MAX_BYTES_PER_SECOND: () => DEFAULT_MAX_BYTES_PER_SECOND,
  DEFAULT_MAX_GLOBAL_POSTS_PER_SECOND: () => DEFAULT_MAX_GLOBAL_POSTS_PER_SECOND,
  DEFAULT_MAX_POSTS_PER_ROUTE_PER_SECOND: () => DEFAULT_MAX_POSTS_PER_ROUTE_PER_SECOND,
  DEFAULT_MAX_POSTS_PER_SECOND: () => DEFAULT_MAX_POSTS_PER_SECOND,
  FATAL_MAX_POSTS_PER_WINDOW: () => FATAL_MAX_POSTS_PER_WINDOW,
  FATAL_WINDOW_MS: () => FATAL_WINDOW_MS,
  IMMEDIATE_ROUTES: () => IMMEDIATE_ROUTES,
  MIN_FLUSH_INTERVAL_MS: () => MIN_FLUSH_INTERVAL_MS,
  MIN_MAX_BATCH_BYTES: () => MIN_MAX_BATCH_BYTES,
  TransportRouter: () => TransportRouter,
  clampRouteConfig: () => clampRouteConfig
});
module.exports = __toCommonJS(transport_router_exports);
var import_logger = require("../utils/logger.js");
var import_batch_manager = require("./batch-manager.js");
var import_connection_manager = require("./connection-manager.js");
var import_health_monitor = require("./health-monitor.js");
var import_route_registry = require("./route-registry.js");
var import_transport_event_queue = require("./transport-event-queue.js");
var import_api_key = require("../core/api-key.js");
var import_serialization_pool = require("./serialization-pool.js");
var import_limits = require("../constants/limits.js");
var import_buffer_budget = require("../utils/buffer-budget.js");
var import_memory_detector = require("../utils/memory-detector.js");
function toQueuePriority(priority) {
  if (priority === "critical" || priority === "high") return "high";
  if (priority === "normal") return "normal";
  if (priority === "low") return "low";
  return void 0;
}
const IMMEDIATE_ROUTES = /* @__PURE__ */ new Set(["errors", "crons"]);
const MIN_FLUSH_INTERVAL_MS = 1e3;
const DEFAULT_MAX_BYTES_PER_SECOND = 10 * 1024 * 1024;
const DEFAULT_MAX_POSTS_PER_ROUTE_PER_SECOND = 20;
const DEFAULT_MAX_GLOBAL_POSTS_PER_SECOND = 50;
const DEFAULT_MAX_POSTS_PER_SECOND = DEFAULT_MAX_POSTS_PER_ROUTE_PER_SECOND;
const FATAL_MAX_POSTS_PER_WINDOW = 5;
const FATAL_WINDOW_MS = 1e4;
const MIN_MAX_BATCH_BYTES = 1048576;
function emptyRouteCounts() {
  return { errors: 0, events: 0, traces: 0, spans: 0, metrics: 0, logs: 0, crons: 0, requests: 0 };
}
const MIN_BATCH_SIZE_FLOOR = Object.freeze({
  errors: 1,
  events: 10,
  traces: 100,
  spans: 100,
  metrics: 100,
  logs: 50,
  crons: 1,
  requests: 100
});
function emptyFlushReasons() {
  return { size: 0, bytes: 0, timer: 0, shutdown: 0, immediate: 0, other: 0 };
}
function clampRouteConfig(route, batchSize, flushIntervalMs, maxPayloadBytes) {
  const immediate = IMMEDIATE_ROUTES.has(route);
  const clampReasons = [];
  let resolvedBatchSize = Math.floor(batchSize);
  const minFloor = MIN_BATCH_SIZE_FLOOR[route];
  if (resolvedBatchSize < minFloor) {
    resolvedBatchSize = minFloor;
    clampReasons.push("batchSize_below_floor");
  }
  if (resolvedBatchSize > import_limits.SAFETY_CEILINGS.batchSize) {
    resolvedBatchSize = import_limits.SAFETY_CEILINGS.batchSize;
    clampReasons.push("batchSize_above_ceiling");
  }
  let resolvedFlushIntervalMs = Math.floor(flushIntervalMs);
  if (!immediate && resolvedFlushIntervalMs < MIN_FLUSH_INTERVAL_MS) {
    resolvedFlushIntervalMs = MIN_FLUSH_INTERVAL_MS;
    clampReasons.push("flushIntervalMs_below_min");
  }
  if (resolvedFlushIntervalMs > import_limits.SAFETY_CEILINGS.flushIntervalMs) {
    resolvedFlushIntervalMs = import_limits.SAFETY_CEILINGS.flushIntervalMs;
    clampReasons.push("flushIntervalMs_above_ceiling");
  }
  const floorBytes = Math.min(import_limits.SAFETY_CEILINGS.maxPayloadSize - 1, MIN_MAX_BATCH_BYTES);
  const hasValidMaxPayload = Number.isFinite(maxPayloadBytes) && maxPayloadBytes > 0;
  const scaledBytes = hasValidMaxPayload ? Math.floor(maxPayloadBytes * 0.9) : 0;
  const cappedToPlan = hasValidMaxPayload && scaledBytes < floorBytes;
  const maxBatchBytes = cappedToPlan ? Math.max(1, Math.min(floorBytes, scaledBytes)) : Math.min(import_limits.SAFETY_CEILINGS.maxPayloadSize - 1, Math.max(floorBytes, scaledBytes));
  if (!cappedToPlan && (!hasValidMaxPayload || maxPayloadBytes <= maxBatchBytes)) {
    clampReasons.push("maxBatchBytes_raised_to_floor");
  }
  const effectiveMaxPayloadBytes = cappedToPlan ? Math.min(import_limits.SAFETY_CEILINGS.maxPayloadSize, Math.max(1, maxPayloadBytes)) : Math.min(import_limits.SAFETY_CEILINGS.maxPayloadSize, Math.max(maxPayloadBytes, maxBatchBytes + 1));
  return {
    route,
    batchSize: resolvedBatchSize,
    rawBatchSize: batchSize,
    maxBatchBytes,
    maxPayloadBytes: effectiveMaxPayloadBytes,
    flushIntervalMs: resolvedFlushIntervalMs,
    rawFlushIntervalMs: flushIntervalMs,
    immediate,
    clamped: clampReasons.length > 0,
    clampReasons
  };
}
class TransportRouter {
  constructor(transportConfig, apiKey, fetchImpl, limitsConfig, options) {
    this.transportConfig = transportConfig;
    this.apiKey = apiKey;
    this.fetchImpl = fetchImpl;
    this.maxPostsPerRoutePerSecond = Math.max(1, Math.floor(options?.maxPostsPerRoutePerSecond ?? options?.maxPostsPerSecond ?? DEFAULT_MAX_POSTS_PER_ROUTE_PER_SECOND));
    this.budget = options?.budget ?? import_buffer_budget.sdkBufferBudget;
    if (!options?.budget) {
      this.budget.setLimitBytes((0, import_memory_detector.resolveMaxMemoryMb)(limitsConfig.maxMemoryMb) * 1024 * 1024);
    }
    this.globalRateLimiter = new import_batch_manager.PostRateLimiter(options?.maxGlobalPostsPerSecond ?? DEFAULT_MAX_GLOBAL_POSTS_PER_SECOND, 1e3);
    this.byteRateLimiter = new import_batch_manager.ByteRateLimiter(options?.maxBytesPerSecond ?? DEFAULT_MAX_BYTES_PER_SECOND, 1e3);
    this.fatalRateLimiter = new import_batch_manager.PostRateLimiter(FATAL_MAX_POSTS_PER_WINDOW, FATAL_WINDOW_MS);
    const runtime = this.buildRuntime(transportConfig, limitsConfig);
    this.registry = runtime.registry;
    this.healthMonitor = runtime.healthMonitor;
    this.connectionManager = runtime.connectionManager;
    this.queues = runtime.queues;
    this.batchManagers = runtime.batchManagers;
    this.resolvedRoutes = runtime.resolvedRoutes;
    this.logResolvedConfigOnce();
  }
  transportConfig;
  apiKey;
  fetchImpl;
  static instance = null;
  static clampWarnedKeys = /* @__PURE__ */ new Set();
  static clampDebugLoggedKeys = /* @__PURE__ */ new Set();
  static lastResolvedConfigLogKey = null;
  registry;
  connectionManager;
  healthMonitor;
  batchManagers;
  queues;
  resolvedRoutes;
  maxPostsPerRoutePerSecond;
  budget;
  routeRateLimiters = /* @__PURE__ */ new Map();
  globalRateLimiter;
  byteRateLimiter;
  fatalRateLimiter;
  reconfiguration = Promise.resolve();
  disabled = false;
  destroyed = false;
  dropped = [];
  droppedByRoute = emptyRouteCounts();
  dropLogCount = 0;
  /**
   * Initialize the singleton transport router.
   *
   * If a previous instance exists, this method awaits its shutdown before
   * installing the new instance. This prevents a stale BatchManager from
   * sending events through an out-of-date connection manager during a warm
   * reinit.
   *
   * NOTE: This method is async because shutdown drains in-flight batches.
   * Callers must await the returned promise before sending events.
   */
  static async initialize(config, apiKey, fetchImpl, limitsConfig, options) {
    (0, import_api_key.validateApiKey)(apiKey);
    if (!limitsConfig) {
      throw new import_route_registry.TransportConfigurationError("Complete limits config is required");
    }
    let residual = [];
    if (TransportRouter.instance) {
      try {
        residual = await TransportRouter.instance.shutdown();
      } catch (err) {
        (0, import_logger.getLogger)().warn("[TransportRouter] Previous instance shutdown failed during reinit", { error: err });
      }
      TransportRouter.instance = null;
    }
    import_serialization_pool.SerializationPool.initialize(1);
    const router = new TransportRouter(config, apiKey, fetchImpl, limitsConfig, options);
    router.sendBatch(residual);
    TransportRouter.instance = router;
    return router;
  }
  static getInstance() {
    return TransportRouter.instance;
  }
  send(event) {
    if (this.destroyed || this.disabled) {
      let route = "events";
      try {
        route = this.registry.resolve(event).route;
      } catch {
      }
      this.recordDrop({
        route,
        reason: "transport_disabled",
        count: 1,
        eventType: event.type
      });
      return false;
    }
    try {
      const definition = this.registry.resolve(event);
      if (!this.registry.isCanonicalType(event.type) && event.customType === void 0) {
        ;
        event.customType = event.type;
      }
      const manager = this.batchManagers.get(definition.route);
      if (!manager) {
        throw new import_route_registry.TransportConfigurationError("Route has no batch manager", {
          route: definition.route,
          eventType: event.type
        });
      }
      return manager.enqueue(event);
    } catch (error) {
      const logger = (0, import_logger.getLogger)();
      logger.error("[TransportRouter] Event dropped due to route configuration error", {
        error,
        eventType: event.type
      });
      return false;
    }
  }
  sendBatch(events) {
    for (const event of events) {
      this.send(event);
    }
  }
  disable() {
    this.disabled = true;
    let purged = 0;
    for (const manager of this.batchManagers.values()) {
      purged += manager.purge("transport_disabled");
    }
    (0, import_logger.getLogger)().warn("[TransportRouter] Transport disabled", purged > 0 ? { purgedEvents: purged } : void 0);
  }
  enable() {
    this.disabled = false;
    (0, import_logger.getLogger)().debug("[TransportRouter] Transport enabled");
  }
  isDisabled() {
    return this.disabled;
  }
  handleConfigChange(_diff, newConfig) {
    return this.updateTransport(newConfig.transport, newConfig.limits);
  }
  /** Build-then-swap transport reconfiguration serialized across refreshes. */
  updateTransport(transport, limits) {
    if (this.destroyed) return Promise.resolve();
    const operation = this.reconfiguration.then(async () => {
      if (this.destroyed) return;
      const candidate = this.buildRuntime(transport, limits, this.healthMonitor);
      const oldManagers = this.batchManagers;
      const oldQueues = this.queues;
      const oldConnections = this.connectionManager;
      const queued = [];
      for (const queue of oldQueues.values()) {
        for (const item of queue.drain(queue.size())) queued.push(item);
      }
      this.transportConfig = transport;
      this.registry = candidate.registry;
      this.connectionManager = candidate.connectionManager;
      this.healthMonitor = candidate.healthMonitor;
      this.batchManagers = candidate.batchManagers;
      this.queues = candidate.queues;
      this.resolvedRoutes = candidate.resolvedRoutes;
      this.logResolvedConfigOnce();
      const shutdownResults = await Promise.allSettled(
        [...oldManagers.values()].map((manager) => manager.shutdown())
      );
      await oldConnections.shutdown();
      const residual = [];
      for (const result of shutdownResults) {
        if (result.status === "fulfilled") {
          for (const item of result.value) residual.push(item);
        } else {
          (0, import_logger.getLogger)().warn("[TransportRouter] Detached manager shutdown failed", { error: result.reason });
        }
      }
      for (const queue of oldQueues.values()) {
        for (const item of queue.drain(queue.size())) residual.push(item);
      }
      if (residual.length > 0) {
        const byRoute = /* @__PURE__ */ new Map();
        for (const event of residual) {
          const def = this.registry.resolve(event);
          if (this.queues.has(def.route)) {
            const list = byRoute.get(def.route);
            if (list) list.push(event);
            else byRoute.set(def.route, [event]);
          } else {
            this.send(event);
          }
        }
        for (const [route, routeEvents] of byRoute) {
          const q = this.queues.get(route);
          const manager = this.batchManagers.get(route);
          if (q) {
            q.requeueFront(routeEvents);
            manager?.schedulePump();
          }
        }
      }
      if (queued.length > 0) this.sendBatch(queued);
      for (const oldQueue of oldQueues.values()) oldQueue.detachBudget();
    });
    this.reconfiguration = operation.catch((error) => {
      (0, import_logger.getLogger)().error("[TransportRouter] Transport reconfiguration failed; previous runtime retained", { error });
    });
    return operation;
  }
  getTotalBufferedBytes() {
    let total = 0;
    for (const queue of this.queues.values()) {
      total += queue.getBufferedBytes();
    }
    return total;
  }
  getHealth() {
    const routes = {};
    for (const route of this.registry.routes()) {
      routes[route] = this.routeHealth(route);
    }
    const pool = this.connectionManager.stats();
    return {
      routes,
      globalConnectionCount: pool.totalInUse,
      maxGlobalConnections: pool.maxTotalConnections,
      transportDisabled: this.disabled
    };
  }
  getDebugState() {
    const inFlightSends = emptyRouteCounts();
    const queuedEvents = emptyRouteCounts();
    const batchedEvents = emptyRouteCounts();
    const queueHighWaterMark = emptyRouteCounts();
    const rateLimitDeferrals = emptyRouteCounts();
    const flushReasons = {
      errors: emptyFlushReasons(),
      events: emptyFlushReasons(),
      traces: emptyFlushReasons(),
      spans: emptyFlushReasons(),
      metrics: emptyFlushReasons(),
      logs: emptyFlushReasons(),
      crons: emptyFlushReasons(),
      requests: emptyFlushReasons()
    };
    for (const route of this.registry.routes()) {
      const stats = this.batchManagers.get(route)?.stats();
      inFlightSends[route] = stats?.inFlightSends ?? 0;
      queuedEvents[route] = stats?.queuedEvents ?? 0;
      batchedEvents[route] = stats?.batchedEvents ?? 0;
      queueHighWaterMark[route] = stats?.queueHighWaterMark ?? 0;
      rateLimitDeferrals[route] = stats?.rateLimitDeferrals ?? 0;
      if (stats?.flushReasons) flushReasons[route] = { ...stats.flushReasons };
    }
    const clampedRoutes = {};
    for (const [route, cfg] of Object.entries(this.resolvedRoutes)) {
      if (cfg.rawBatchSize !== cfg.batchSize || cfg.rawFlushIntervalMs !== cfg.flushIntervalMs) {
        clampedRoutes[route] = {
          requestedBatchSize: cfg.rawBatchSize,
          resolvedBatchSize: cfg.batchSize,
          requestedFlushIntervalMs: cfg.rawFlushIntervalMs,
          resolvedFlushIntervalMs: cfg.flushIntervalMs,
          reasons: [...cfg.clampReasons]
        };
      }
    }
    return {
      inFlightSends,
      queuedEvents,
      batchedEvents,
      droppedEvents: [...this.dropped],
      droppedByRoute: { ...this.droppedByRoute },
      queueHighWaterMark,
      rateLimitDeferrals,
      flushReasons,
      resolvedRoutes: { ...this.resolvedRoutes },
      clampedRoutes,
      maxBytesPerSecond: this.byteRateLimiter.maxBytesPerWindow,
      maxPostsPerSecond: this.maxPostsPerRoutePerSecond,
      maxPostsPerRoutePerSecond: this.maxPostsPerRoutePerSecond,
      maxGlobalPostsPerSecond: this.globalRateLimiter.maxPostsPerWindow
    };
  }
  async flushAll(timeoutMs = 4e3, reason = "other") {
    await this.reconfiguration;
    if (this.disabled) return;
    await Promise.allSettled([...this.batchManagers.values()].map((manager) => manager.flush(timeoutMs, reason)));
  }
  /**
   * Drain every per-route queue and return the residual events.
   *
   * Called from the shutdown lifecycle AFTER `flushAll()` has done its best
   * to deliver everything via the network. Anything still in the queues at
   * this point is undelivered and would otherwise be lost when the process
   * exits — the lifecycle layer pipes these into `persistentStorage` so they
   * are replayed on the next start.
   *
   * Returns events in arbitrary route order. The caller is responsible for
   * persisting them; this method does not touch the filesystem itself so
   * tests can run without it.
   */
  drainAllQueues() {
    const residual = [];
    for (const queue of this.queues.values()) {
      const size = queue.size();
      if (size === 0) continue;
      for (const item of queue.drain(size)) residual.push(item);
    }
    return residual;
  }
  /** Snapshot queued, retrying, and active batches for a synchronous exit hook. */
  drainAllForExit(preserveQueues = false) {
    const residual = [];
    const seen = /* @__PURE__ */ new Set();
    for (const manager of this.batchManagers.values()) {
      for (const event of manager.drainForExit(preserveQueues)) {
        const id = event.eventId ?? "";
        if (id && seen.has(id)) continue;
        if (id) seen.add(id);
        residual.push(event);
      }
    }
    return residual;
  }
  async shutdown(budgetMs = 4e3) {
    const deadline = Date.now() + Math.max(0, budgetMs);
    if (this.destroyed) return this.drainAllQueues();
    this.destroyed = true;
    const residual = [];
    await this.reconfiguration.catch(() => void 0);
    const wasDisabled = this.disabled;
    if (wasDisabled) {
      for (const manager of this.batchManagers.values()) manager.purge("transport_disabled");
    }
    const routeBudget = Math.max(0, deadline - Date.now());
    const shutdownResults = await Promise.allSettled(
      [...this.batchManagers.values()].map((manager) => manager.shutdown(routeBudget))
    );
    for (const result of shutdownResults) {
      if (result.status === "rejected") {
        (0, import_logger.getLogger)().warn("[TransportRouter] BatchManager shutdown failed", { error: result.reason });
      } else if (!wasDisabled) {
        for (const item of result.value) residual.push(item);
      }
    }
    const queued = this.drainAllQueues();
    if (!wasDisabled) {
      for (const item of queued) residual.push(item);
    }
    for (const queue of this.queues.values()) queue.detachBudget();
    await this.connectionManager.shutdown(Math.max(0, deadline - Date.now()));
    this.batchManagers.clear();
    this.queues.clear();
    this.dropped.length = 0;
    this.dropLogCount = 0;
    if (TransportRouter.instance === this) {
      TransportRouter.instance = null;
    }
    await import_serialization_pool.SerializationPool.reset();
    return residual;
  }
  static async reset() {
    const inst = TransportRouter.instance;
    if (inst) {
      try {
        await inst.shutdown();
      } catch (err) {
        (0, import_logger.getLogger)().warn("[TransportRouter] reset failed", { error: err });
      }
    }
    TransportRouter.instance = null;
  }
  buildRuntime(config, limits, existingHealthMonitor) {
    const registry = new import_route_registry.RouteRegistry(config);
    const healthMonitor = existingHealthMonitor ?? new import_health_monitor.HealthMonitor(registry.routes());
    const connectionManager = this.createConnectionManager(config);
    const queues = /* @__PURE__ */ new Map();
    const batchManagers = /* @__PURE__ */ new Map();
    const resolvedRoutes = {};
    const overflowStrategy = config.queue.overflowStrategy;
    for (const route of registry.routes()) {
      const routeRemote = config.routes[route];
      const priority = toQueuePriority(routeRemote.priority);
      if (!priority) throw new import_route_registry.TransportConfigurationError("Route priority is invalid", { route });
      const maxSize = config.queue.maxSize;
      const resolved = clampRouteConfig(route, routeRemote.batchSize, routeRemote.flushIntervalMs, limits.maxPayloadSize);
      resolvedRoutes[route] = resolved;
      if (resolved.clamped) {
        const warnKey = `${route}:${resolved.rawBatchSize}:${resolved.rawFlushIntervalMs}:${resolved.batchSize}:${resolved.flushIntervalMs}`;
        if (!TransportRouter.clampWarnedKeys.has(warnKey)) {
          TransportRouter.clampWarnedKeys.add(warnKey);
          (0, import_logger.getLogger)().warn("[TransportRouter] Clamped out-of-range transport config", {
            route,
            rawBatchSize: resolved.rawBatchSize,
            batchSize: resolved.batchSize,
            rawFlushIntervalMs: resolved.rawFlushIntervalMs,
            flushIntervalMs: resolved.flushIntervalMs,
            maxBatchBytes: resolved.maxBatchBytes,
            maxPayloadBytes: resolved.maxPayloadBytes,
            reasons: resolved.clampReasons
          });
        }
      }
      if (resolved.rawBatchSize !== resolved.batchSize || resolved.rawFlushIntervalMs !== resolved.flushIntervalMs) {
        const debugKey = `${route}:${resolved.rawBatchSize}:${resolved.batchSize}:${resolved.rawFlushIntervalMs}:${resolved.flushIntervalMs}`;
        if (!TransportRouter.clampDebugLoggedKeys.has(debugKey)) {
          TransportRouter.clampDebugLoggedKeys.add(debugKey);
          (0, import_logger.getLogger)().debug("[TransportRouter] Requested vs resolved transport batch/flush settings differ", {
            route,
            requestedBatchSize: resolved.rawBatchSize,
            resolvedBatchSize: resolved.batchSize,
            requestedFlushIntervalMs: resolved.rawFlushIntervalMs,
            resolvedFlushIntervalMs: resolved.flushIntervalMs,
            reasons: resolved.clampReasons
          });
        }
      }
      const effectiveCompression = route === "crons" ? "none" : "gzip";
      (0, import_logger.getLogger)().debug("[TransportRouter] Configured route", {
        route,
        batchSize: resolved.batchSize,
        flushIntervalMs: resolved.flushIntervalMs,
        maxBatchBytes: resolved.maxBatchBytes,
        immediate: resolved.immediate,
        timeoutMs: routeRemote.timeoutMs,
        configuredCompression: routeRemote.compression,
        effectiveCompression,
        priority: routeRemote.priority
      });
      const queue = new import_transport_event_queue.TransportEventQueue({
        route,
        maxSize,
        criticalReserve: config.queue.criticalReserve,
        priority,
        overflowStrategy,
        budget: this.budget,
        onDrop: (info) => this.recordDrop(info)
      });
      let routeLimiter = this.routeRateLimiters.get(route);
      if (!routeLimiter) {
        routeLimiter = new import_batch_manager.PostRateLimiter(this.maxPostsPerRoutePerSecond, 1e3);
        this.routeRateLimiters.set(route, routeLimiter);
      }
      const manager = new import_batch_manager.BatchManager({
        route,
        definition: registry.get(route),
        apiKey: this.apiKey,
        queue,
        connectionManager,
        healthMonitor,
        maxBatchSize: resolved.batchSize,
        maxBatchBytes: resolved.maxBatchBytes,
        maxWaitTimeMs: resolved.flushIntervalMs,
        maxPayloadBytes: resolved.maxPayloadBytes,
        immediate: resolved.immediate,
        postRateLimiter: routeLimiter,
        globalRateLimiter: this.globalRateLimiter,
        byteRateLimiter: this.byteRateLimiter,
        maxDeferredBatchSize: import_limits.SAFETY_CEILINGS.batchSize,
        ...route === "errors" ? { fatalRateLimiter: this.fatalRateLimiter } : {},
        socketTimeoutMs: routeRemote.timeoutMs,
        compression: effectiveCompression,
        keepAlive: config.keepAlive,
        retry: config.retry,
        budget: this.budget,
        onDrop: (info) => this.recordDrop(info),
        ...this.fetchImpl !== void 0 ? { fetchImpl: this.fetchImpl } : {}
      });
      queues.set(route, queue);
      batchManagers.set(route, manager);
    }
    return { registry, healthMonitor, connectionManager, queues, batchManagers, resolvedRoutes };
  }
  logResolvedConfigOnce() {
    const summary = Object.fromEntries(
      Object.entries(this.resolvedRoutes).map(([route, cfg]) => [
        route,
        {
          batchSize: cfg.batchSize,
          flushIntervalMs: cfg.flushIntervalMs,
          maxBatchBytes: cfg.maxBatchBytes,
          immediate: cfg.immediate,
          ...cfg.clamped ? { clamped: true, rawBatchSize: cfg.rawBatchSize, rawFlushIntervalMs: cfg.rawFlushIntervalMs } : {}
        }
      ])
    );
    const key = JSON.stringify({
      maxBytesPerSecond: this.byteRateLimiter.maxBytesPerWindow,
      maxPostsPerRoutePerSecond: this.maxPostsPerRoutePerSecond,
      maxGlobalPostsPerSecond: this.globalRateLimiter.maxPostsPerWindow,
      summary
    });
    if (TransportRouter.lastResolvedConfigLogKey === key) return;
    TransportRouter.lastResolvedConfigLogKey = key;
    (0, import_logger.getLogger)().debug("[TransportRouter] Resolved transport config", {
      maxBytesPerSecond: this.byteRateLimiter.maxBytesPerWindow,
      maxPostsPerSecond: this.maxPostsPerRoutePerSecond,
      maxPostsPerRoutePerSecond: this.maxPostsPerRoutePerSecond,
      maxGlobalPostsPerSecond: this.globalRateLimiter.maxPostsPerWindow,
      fatalCap: { maxPosts: FATAL_MAX_POSTS_PER_WINDOW, windowMs: FATAL_WINDOW_MS },
      routes: summary
    });
  }
  createConnectionManager(config) {
    const requested = config.connections.maxConnectionsPerRoute;
    const activeRoutes = ["errors", "events", "traces", "spans", "metrics", "logs", "crons", "requests"];
    const perRoute = Object.fromEntries(
      activeRoutes.map((route) => [route, requested?.[route] ?? config.connections.maxTotalConnections])
    );
    return new import_connection_manager.ConnectionManager({
      maxTotalConnections: config.connections.maxTotalConnections,
      maxConnectionsPerRoute: perRoute,
      connectionTimeoutMs: config.connections.acquireTimeoutMs,
      socketTimeoutMs: 3e4,
      connectionTTLMs: 6e4,
      idleConnectionTimeoutMs: 3e4
    });
  }
  routeHealth(route) {
    const definition = this.registry.get(route);
    const stats = this.batchManagers.get(route)?.stats() ?? createEmptyStats(route);
    const health = this.healthMonitor.snapshot(route);
    const priority = toQueuePriority(this.transportConfig.routes[route].priority);
    if (!priority) throw new import_route_registry.TransportConfigurationError("Route priority is invalid", { route });
    return {
      route,
      url: definition.url,
      priority,
      queueSize: stats.queuedEvents,
      queueCapacity: this.queues.get(route)?.maxSize ?? 0,
      inFlightCount: stats.inFlightSends,
      totalSent: stats.totalSent,
      totalFailed: stats.totalFailed,
      totalDropped: stats.totalDropped,
      totalRetries: stats.totalRetries,
      circuitState: health.circuitState === "OPEN" ? "OPEN" : health.circuitState === "HALF_OPEN" ? "HALF_OPEN" : "CLOSED",
      lastSendAt: health.lastSuccessAt,
      lastErrorAt: health.lastErrorAt,
      avgLatencyMs: health.avgLatencyMs
    };
  }
  recordDrop(info) {
    this.droppedByRoute[info.route] = (this.droppedByRoute[info.route] ?? 0) + info.count;
    this.dropped.push(info);
    if (this.dropped.length > 500) this.dropped.shift();
    this.dropLogCount++;
    if (this.dropLogCount <= 10 || this.dropLogCount % 1e3 === 0) {
      (0, import_logger.getLogger)().warn("[TransportRouter] Event dropped", { ...info, totalDropNotifications: this.dropLogCount });
    }
  }
}
function createEmptyStats(route) {
  return {
    route,
    queuedEvents: 0,
    batchedEvents: 0,
    inFlightSends: 0,
    totalSent: 0,
    totalDropped: 0,
    totalFailed: 0,
    totalRetries: 0,
    totalRequests: 0,
    avgBatchSize: 0,
    flushReasons: emptyFlushReasons(),
    queueHighWaterMark: 0,
    rateLimitDeferrals: 0
  };
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  DEFAULT_MAX_BYTES_PER_SECOND,
  DEFAULT_MAX_GLOBAL_POSTS_PER_SECOND,
  DEFAULT_MAX_POSTS_PER_ROUTE_PER_SECOND,
  DEFAULT_MAX_POSTS_PER_SECOND,
  FATAL_MAX_POSTS_PER_WINDOW,
  FATAL_WINDOW_MS,
  IMMEDIATE_ROUTES,
  MIN_FLUSH_INTERVAL_MS,
  MIN_MAX_BATCH_BYTES,
  TransportRouter,
  clampRouteConfig
});
