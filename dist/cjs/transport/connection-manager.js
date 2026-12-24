"use strict";
const { pathToFileURL } = require('node:url');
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
var connection_manager_exports = {};
__export(connection_manager_exports, {
  ConnectionManager: () => ConnectionManager,
  Semaphore: () => Semaphore,
  loadTransportClient: () => loadTransportClient
});
module.exports = __toCommonJS(connection_manager_exports);
var import_node_http = __toESM(require("node:http"), 1);
var import_node_https = __toESM(require("node:https"), 1);
var import_node_module = require("node:module");
const import_meta = { url: pathToFileURL(__filename).href };
let transportClient;
function loadTransportClient() {
  try {
    return transportClient ??= (0, import_node_module.createRequire)(import_meta.url)("undici");
  } catch {
    return void 0;
  }
}
class Semaphore {
  constructor(capacity) {
    this.capacity = capacity;
    this.available = capacity;
  }
  capacity;
  available;
  disposed = false;
  waiters = /* @__PURE__ */ new Set();
  cancelWaiters = /* @__PURE__ */ new Set();
  async acquire(timeoutMs) {
    if (this.disposed) return false;
    if (this.available > 0) {
      this.available--;
      return true;
    }
    if (timeoutMs <= 0) return false;
    return new Promise((resolve) => {
      let settled = false;
      const cleanup = () => {
        clearTimeout(timer);
        this.waiters.delete(wake);
        this.cancelWaiters.delete(cancel);
      };
      const wake = () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(!this.disposed);
      };
      const cancel = () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(false);
      };
      const timer = setTimeout(cancel, timeoutMs);
      this.waiters.add(wake);
      this.cancelWaiters.add(cancel);
    });
  }
  release() {
    const first = this.waiters.values().next();
    if (!first.done) {
      this.waiters.delete(first.value);
      first.value();
      return;
    }
    this.available = Math.min(this.capacity, this.available + 1);
  }
  dispose() {
    this.disposed = true;
    for (const cancel of [...this.cancelWaiters]) cancel();
    this.waiters.clear();
    this.cancelWaiters.clear();
  }
  inUse() {
    return this.capacity - this.available;
  }
}
class ConnectionManager {
  constructor(options) {
    this.options = options;
    this.globalSemaphore = new Semaphore(options.maxTotalConnections);
    this.routeSemaphores = new Map(
      Object.entries(options.maxConnectionsPerRoute).map(([route, limit]) => [route, new Semaphore(limit)])
    );
  }
  options;
  globalSemaphore;
  routeSemaphores;
  routeInUse = {
    errors: 0,
    events: 0,
    traces: 0,
    spans: 0,
    metrics: 0,
    logs: 0,
    profiles: 0,
    crons: 0,
    requests: 0
  };
  totalInUse = 0;
  dispatchers = /* @__PURE__ */ new Map();
  closingDispatchers = /* @__PURE__ */ new Map();
  nodeHttpAgent;
  nodeHttpsAgent;
  destroyed = false;
  async acquire(route) {
    if (this.destroyed) return null;
    const routeSemaphore = this.routeSemaphores.get(route);
    if (!routeSemaphore) return null;
    const deadline = Date.now() + this.options.connectionTimeoutMs;
    const routeAcquired = await routeSemaphore.acquire(this.options.connectionTimeoutMs);
    if (!routeAcquired) return null;
    const remainingMs = Math.max(0, deadline - Date.now());
    const globalAcquired = await this.globalSemaphore.acquire(remainingMs);
    if (!globalAcquired) {
      routeSemaphore.release();
      return null;
    }
    if (this.destroyed) {
      routeSemaphore.release();
      this.globalSemaphore.release();
      return null;
    }
    this.routeInUse[route]++;
    this.totalInUse++;
    let released = false;
    return {
      route,
      acquiredAt: Date.now(),
      release: (_healthy = true) => {
        if (released) return;
        released = true;
        this.routeInUse[route] = Math.max(0, this.routeInUse[route] - 1);
        this.totalInUse = Math.max(0, this.totalInUse - 1);
        routeSemaphore.release();
        this.globalSemaphore.release();
      }
    };
  }
  /** Lazily construct the real HTTP pool only when an outbound batch needs it. */
  getDispatcher(route) {
    if (this.destroyed) return void 0;
    const now = Date.now();
    const previous = this.dispatchers.get(route);
    if (previous && now - previous.createdAt < this.options.connectionTTLMs) return previous.dispatcher;
    const undiciMod = loadTransportClient();
    if (!undiciMod) return void 0;
    const { Agent, Pool } = undiciMod;
    const pools = /* @__PURE__ */ new Set();
    const dispatcher = new Agent({
      factory(origin, poolOptions) {
        const pool = new Pool(origin, poolOptions);
        pools.add(pool);
        return pool;
      },
      connections: Math.max(1, this.options.maxConnectionsPerRoute[route]),
      connectTimeout: this.options.connectionTimeoutMs,
      headersTimeout: this.options.socketTimeoutMs,
      bodyTimeout: this.options.socketTimeoutMs,
      keepAliveTimeout: this.options.idleConnectionTimeoutMs,
      keepAliveMaxTimeout: this.options.idleConnectionTimeoutMs
      // Leave undici's safety margin intact. Reuse up to the server's
      // advertised expiry races the peer closing the idle connection.
    });
    this.dispatchers.set(route, { dispatcher, createdAt: now, pools });
    if (previous) this.closeDispatcher(previous);
    return dispatcher;
  }
  /** Lazily construct dedicated node:http / node:https agents (never mutates globalAgent). */
  getNodeAgents() {
    if (this.destroyed) return void 0;
    if (!this.nodeHttpAgent || !this.nodeHttpsAgent) {
      const maxSockets = Math.max(1, this.options.maxTotalConnections);
      const maxFreeSockets = Math.max(1, Math.min(maxSockets, 32));
      const timeout = Math.max(1e3, this.options.idleConnectionTimeoutMs);
      const agentOptions = {
        keepAlive: true,
        scheduling: "lifo",
        maxSockets,
        maxFreeSockets,
        timeout,
        agentKeepAliveTimeoutBuffer: 1e3
      };
      this.nodeHttpAgent = new import_node_http.default.Agent(agentOptions);
      this.nodeHttpsAgent = new import_node_https.default.Agent(agentOptions);
    }
    return { http: this.nodeHttpAgent, https: this.nodeHttpsAgent };
  }
  /** Stop the pools after the transport has drained its in-flight sends. */
  async shutdown(timeoutMs = 4e3) {
    this.destroyed = true;
    this.globalSemaphore.dispose();
    for (const sem of this.routeSemaphores.values()) sem.dispose();
    this.nodeHttpAgent?.destroy();
    this.nodeHttpsAgent?.destroy();
    this.nodeHttpAgent = void 0;
    this.nodeHttpsAgent = void 0;
    for (const managed of this.dispatchers.values()) this.closeDispatcher(managed);
    this.dispatchers.clear();
    if (this.closingDispatchers.size === 0) return;
    let timer;
    try {
      const complete = await Promise.race([
        Promise.all([...this.closingDispatchers.keys()]).then(() => true),
        new Promise((resolve) => {
          timer = setTimeout(() => resolve(false), Math.max(0, timeoutMs));
        })
      ]);
      if (!complete) {
        const error = new Error("Transport connection shutdown deadline reached");
        for (const managed of this.closingDispatchers.values()) {
          for (const pool of managed.pools) void pool.destroy(error).catch(() => void 0);
          void managed.dispatcher.destroy(error).catch(() => void 0);
        }
      }
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  closeDispatcher(managed) {
    const operation = managed.dispatcher.close().catch(() => void 0);
    this.closingDispatchers.set(operation, managed);
    void operation.finally(() => {
      managed.pools.clear();
      this.closingDispatchers.delete(operation);
    });
  }
  getStats() {
    return {
      maxTotalConnections: this.options.maxTotalConnections,
      totalInUse: this.totalInUse,
      routeInUse: { ...this.routeInUse },
      routeLimits: { ...this.options.maxConnectionsPerRoute }
    };
  }
  stats() {
    return this.getStats();
  }
  getMaxForRoute(route) {
    return this.options.maxConnectionsPerRoute[route];
  }
  maxForRoute(route) {
    return this.getMaxForRoute(route);
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  ConnectionManager,
  Semaphore,
  loadTransportClient
});
