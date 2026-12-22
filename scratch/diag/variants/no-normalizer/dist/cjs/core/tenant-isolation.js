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
var tenant_isolation_exports = {};
__export(tenant_isolation_exports, {
  TenantGovernor: () => TenantGovernor,
  tenantGovernor: () => tenantGovernor
});
module.exports = __toCommonJS(tenant_isolation_exports);
var import_logger = require("../utils/logger.js");
var import_time = require("../utils/time.js");
const DEFAULT_TENANT = "_default";
const PRE_INIT_TENANT_GOVERNANCE = Object.freeze({
  enabled: false,
  maxTenantsTracked: 1,
  quotaPerWindow: 1,
  criticalReserve: 0,
  windowDurationMs: 6e4
});
class TenantGovernor {
  enabled = PRE_INIT_TENANT_GOVERNANCE.enabled;
  maxTenantsTracked = PRE_INIT_TENANT_GOVERNANCE.maxTenantsTracked;
  defaultQuota = PRE_INIT_TENANT_GOVERNANCE.quotaPerWindow;
  criticalReserve = PRE_INIT_TENANT_GOVERNANCE.criticalReserve;
  windowDurationMs = PRE_INIT_TENANT_GOVERNANCE.windowDurationMs;
  windows = /* @__PURE__ */ new Map();
  totalThrottled = 0;
  cleanupTimer = null;
  constructor(options = PRE_INIT_TENANT_GOVERNANCE) {
    this.configure(options);
  }
  configure(options) {
    this.enabled = options.enabled;
    this.maxTenantsTracked = options.maxTenantsTracked;
    this.defaultQuota = options.quotaPerWindow;
    this.criticalReserve = options.criticalReserve;
    this.windowDurationMs = options.windowDurationMs;
    if (!this.enabled && this.cleanupTimer) {
      this.shutdown();
    }
  }
  /** Atomically check and record one event. */
  admit(tenantId, critical = false) {
    if (!this.enabled) return true;
    const id = tenantId?.trim() || DEFAULT_TENANT;
    const now = (0, import_time.epochMs)();
    const window = this.getOrCreateWindow(id, now);
    if (!window) {
      this.totalThrottled++;
      return false;
    }
    if (now - window.windowStart >= this.windowDurationMs) {
      window.eventCount = 0;
      window.criticalCount = 0;
      window.windowStart = now;
    }
    window.lastSeen = now;
    this.touch(id, window);
    const normalAvailable = window.eventCount < this.defaultQuota;
    const reserveAvailable = critical && window.criticalCount < this.criticalReserve;
    if (normalAvailable || reserveAvailable) {
      window.eventCount++;
      if (!normalAvailable) window.criticalCount++;
      return true;
    }
    window.throttledCount++;
    this.totalThrottled++;
    if (window.throttledCount % 50 === 1) {
      (0, import_logger.getLogger)().warn("Tenant rate limited", {
        tenantId: id === DEFAULT_TENANT ? "(default)" : `${id.slice(0, 8)}...`,
        eventCount: window.eventCount,
        quota: this.defaultQuota,
        windowMs: this.windowDurationMs
      });
    }
    return false;
  }
  getStats() {
    let throttledTenants = 0;
    for (const window of this.windows.values()) {
      if (window.throttledCount > 0) {
        throttledTenants++;
      }
    }
    return {
      activeTenants: this.windows.size,
      throttledTenants,
      totalThrottled: this.totalThrottled
    };
  }
  reset() {
    this.windows.clear();
    this.totalThrottled = 0;
  }
  /**
   * Start the background cleanup timer if not running.
   */
  start() {
    if (!this.cleanupTimer) {
      this.cleanupTimer = setInterval(() => this.cleanup(), 3e4);
      this.cleanupTimer.unref();
    }
  }
  shutdown() {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
  }
  // ─── Internal ───────────────────────────────────────────────────────────
  getOrCreateWindow(id, now) {
    const existing = this.windows.get(id);
    if (existing) return existing;
    if (this.windows.size >= this.maxTenantsTracked) {
      this.evictExpired(now);
    }
    if (this.windows.size >= this.maxTenantsTracked) {
      return null;
    }
    const created = {
      eventCount: 0,
      criticalCount: 0,
      windowStart: now,
      lastSeen: now,
      throttledCount: 0
    };
    this.windows.set(id, created);
    return created;
  }
  touch(id, window) {
    this.windows.delete(id);
    this.windows.set(id, window);
  }
  evictExpired(now) {
    let evicted = false;
    for (const [tenantId, window] of this.windows.entries()) {
      if (now - window.lastSeen >= this.windowDurationMs || now - window.windowStart >= this.windowDurationMs) {
        this.windows.delete(tenantId);
        evicted = true;
        if (this.windows.size < this.maxTenantsTracked) break;
      }
    }
    return evicted;
  }
  cleanup() {
    const now = (0, import_time.epochMs)();
    const maxAge = this.windowDurationMs * 5;
    for (const [tenantId, window] of this.windows.entries()) {
      if (now - window.lastSeen > maxAge) {
        this.windows.delete(tenantId);
      }
    }
  }
}
const tenantGovernor = new TenantGovernor();
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  TenantGovernor,
  tenantGovernor
});
