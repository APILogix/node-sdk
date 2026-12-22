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
  TransportRouter: () => TransportRouter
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
function toQueuePriority(priority) {
  if (priority === "critical" || priority === "high") return "high";
  if (priority === "normal") return "normal";
  if (priority === "low") return "low";
  return void 0;
}
const MIN_BATCH_SIZE = Object.freeze({
  errors: 1,
  events: 1,
  traces: 10,
  spans: 10,
  metrics: 50,
  logs: 10,
  profiles: 1,
  crons: 1,
  requests: 10
});
class TransportRouter {
  constructor(transportConfig, apiKey, fetchImpl, limitsConfig) {
    this.transportConfig = transportConfig;
    this.apiKey = apiKey;
    this.fetchImpl = fetchImpl;
    const runtime = this.buildRuntime(transportConfig, limitsConfig);
    this.registry = runtime.registry;
    this.healthMonitor = runtime.healthMonitor;
    this.connectionManager = runtime.connectionManager;
    this.queues = runtime.queues;
    this.batchManagers = runtime.batchManagers;
  }
  transportConfig;
  apiKey;
  fetchImpl;
  static instance = null;
  registry;
  connectionManager;
  healthMonitor;
  batchManagers;
  queues;
  reconfiguration = Promise.resolve();
  disabled = false;
  destroyed = false;
  dropped = [];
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
  static async initialize(config, apiKey, fetchImpl, limitsConfig) {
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
    const router = new TransportRouter(config, apiKey, fetchImpl ?? fetch, limitsConfig);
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
    (0, import_logger.getLogger)().warn("[TransportRouter] Transport disabled");
  }
  enable() {
    this.disabled = false;
    (0, import_logger.getLogger)().info("[TransportRouter] Transport enabled");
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
    });
    this.reconfiguration = operation.catch((error) => {
      (0, import_logger.getLogger)().error("[TransportRouter] Transport reconfiguration failed; previous runtime retained", { error });
    });
    return operation;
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
    const inFlightSends = { errors: 0, events: 0, traces: 0, spans: 0, metrics: 0, logs: 0, profiles: 0, crons: 0, requests: 0 };
    const queuedEvents = { errors: 0, events: 0, traces: 0, spans: 0, metrics: 0, logs: 0, profiles: 0, crons: 0, requests: 0 };
    const batchedEvents = { errors: 0, events: 0, traces: 0, spans: 0, metrics: 0, logs: 0, profiles: 0, crons: 0, requests: 0 };
    for (const route of this.registry.routes()) {
      const stats = this.batchManagers.get(route)?.stats();
      inFlightSends[route] = stats?.inFlightSends ?? 0;
      queuedEvents[route] = stats?.queuedEvents ?? 0;
      batchedEvents[route] = stats?.batchedEvents ?? 0;
    }
    return {
      inFlightSends,
      queuedEvents,
      batchedEvents,
      droppedEvents: [...this.dropped]
    };
  }
  async flushAll(timeoutMs = 4e3) {
    await this.reconfiguration;
    await Promise.allSettled([...this.batchManagers.values()].map((manager) => manager.flush(timeoutMs)));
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
    const routeBudget = Math.max(0, deadline - Date.now());
    const shutdownResults = await Promise.allSettled(
      [...this.batchManagers.values()].map((manager) => manager.shutdown(routeBudget))
    );
    for (const result of shutdownResults) {
      if (result.status === "rejected") {
        (0, import_logger.getLogger)().warn("[TransportRouter] BatchManager shutdown failed", { error: result.reason });
      } else {
        for (const item of result.value) residual.push(item);
      }
    }
    for (const item of this.drainAllQueues()) residual.push(item);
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
    const overflowStrategy = config.queue.overflowStrategy;
    for (const route of registry.routes()) {
      const routeRemote = config.routes[route];
      const priority = toQueuePriority(routeRemote.priority);
      if (!priority) throw new import_route_registry.TransportConfigurationError("Route priority is invalid", { route });
      const maxSize = config.queue.maxSize;
      const effectiveCompression = route === "crons" ? "none" : "gzip";
      (0, import_logger.getLogger)().debug("[TransportRouter] Configured route", {
        route,
        batchSize: routeRemote.batchSize,
        flushIntervalMs: routeRemote.flushIntervalMs,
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
        onDrop: (info) => this.recordDrop(info)
      });
      const manager = new import_batch_manager.BatchManager({
        route,
        definition: registry.get(route),
        apiKey: this.apiKey,
        queue,
        connectionManager,
        healthMonitor,
        maxBatchSize: routeRemote.batchSize,
        minBatchSize: Math.min(MIN_BATCH_SIZE[route], routeRemote.batchSize),
        maxWaitTimeMs: routeRemote.flushIntervalMs,
        maxPayloadBytes: limits.maxPayloadSize,
        socketTimeoutMs: routeRemote.timeoutMs,
        compression: effectiveCompression,
        keepAlive: config.keepAlive,
        retry: config.retry,
        onDrop: (info) => this.recordDrop(info),
        fetchImpl: this.fetchImpl
      });
      queues.set(route, queue);
      batchManagers.set(route, manager);
    }
    return { registry, healthMonitor, connectionManager, queues, batchManagers };
  }
  createConnectionManager(config) {
    const requested = config.connections.maxConnectionsPerRoute;
    const perRoute = Object.fromEntries(
      Object.keys(config.routes).map((route) => [route, requested?.[route] ?? config.connections.maxTotalConnections])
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
    avgBatchSize: 0
  };
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  TransportRouter
});
