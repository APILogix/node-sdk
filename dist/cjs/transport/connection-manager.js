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
var connection_manager_exports = {};
__export(connection_manager_exports, {
  ConnectionManager: () => ConnectionManager,
  Semaphore: () => Semaphore
});
module.exports = __toCommonJS(connection_manager_exports);
class Semaphore {
  constructor(capacity) {
    this.capacity = capacity;
    this.available = capacity;
  }
  capacity;
  available;
  waiters = /* @__PURE__ */ new Set();
  async acquire(timeoutMs) {
    if (this.available > 0) {
      this.available--;
      return true;
    }
    if (timeoutMs <= 0) return false;
    return new Promise((resolve) => {
      let settled = false;
      const wake = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.waiters.delete(wake);
        resolve(true);
      };
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        this.waiters.delete(wake);
        resolve(false);
      }, timeoutMs);
      timer.unref?.();
      this.waiters.add(wake);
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
  async acquire(route) {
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
  Semaphore
});
