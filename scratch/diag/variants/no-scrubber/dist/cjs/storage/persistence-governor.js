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
var persistence_governor_exports = {};
__export(persistence_governor_exports, {
  PersistenceGovernor: () => PersistenceGovernor,
  persistenceGovernor: () => persistenceGovernor
});
module.exports = __toCommonJS(persistence_governor_exports);
var import_adaptive_pressure = require("../utils/adaptive-pressure.js");
var import_logger = require("../utils/logger.js");
var import_time = require("../utils/time.js");
const DEFAULT_MAX_PERSIST_PER_MINUTE = 2e4;
const DEFAULT_BUDGET_EXCEEDED_LOG_INTERVAL_MS = 6e4;
class PersistenceGovernor {
  maxPersistPerMinute;
  enableAdaptive;
  budgetExceededLogIntervalMs;
  // Sliding window for per-minute budget tracking
  persistWindows = [];
  persistWindowHead = 0;
  windowDurationMs = 6e4;
  // Stats
  totalEvaluated = 0;
  totalPersisted = 0;
  totalSkipped = 0;
  skippedByTier = {
    critical: 0,
    important: 0,
    transient: 0
  };
  skippedByBudget = 0;
  skippedSinceLastBudgetLog = 0;
  lastBudgetExceededLogAt = 0;
  lastPruneAt = 0;
  constructor(options = {}) {
    this.maxPersistPerMinute = options.maxPersistPerMinute ?? DEFAULT_MAX_PERSIST_PER_MINUTE;
    this.enableAdaptive = options.enableAdaptive ?? true;
    this.budgetExceededLogIntervalMs = options.budgetExceededLogIntervalMs ?? DEFAULT_BUDGET_EXCEEDED_LOG_INTERVAL_MS;
  }
  /**
   * Apply the backend-owned persistence governance policy from remote config.
   * No SDK init option can override this.
   */
  configure(config) {
    this.maxPersistPerMinute = config.maxPersistPerMinute;
    this.enableAdaptive = config.adaptive;
    this.budgetExceededLogIntervalMs = config.budgetExceededLogIntervalMs;
    (0, import_logger.getLogger)().debug("Persistence governor configured from remote config", {
      adaptive: this.enableAdaptive
    });
  }
  /**
   * Determine if an event should be persisted to disk.
   *
   * Decision factors:
   *   1. Durability tier (based on event type)
   *   2. Current adaptive pressure level
   *   3. Per-minute persist budget
   *
   * Critical events (errors/crashes) ALWAYS persist regardless of pressure or budget.
   */
  shouldPersist(event) {
    this.totalEvaluated++;
    const tier = this.classifyDurability(event);
    const pressure = this.enableAdaptive ? import_adaptive_pressure.adaptivePressure.getLevel() : "normal";
    if (tier === "critical") {
      this.recordPersist();
      return true;
    }
    if (this.isOverBudget()) {
      this.skippedByBudget++;
      this.totalSkipped++;
      this.skippedSinceLastBudgetLog++;
      const now = (0, import_time.epochMs)();
      if (now - this.lastBudgetExceededLogAt >= this.budgetExceededLogIntervalMs) {
        (0, import_logger.getLogger)().warn("Persistence governor: persist budget exceeded", {
          utilization: this.maxPersistPerMinute > 0 ? Math.round(this.getCurrentPersistRate() / this.maxPersistPerMinute * 100) / 100 : 0,
          skippedSinceLastLog: this.skippedSinceLastBudgetLog,
          tier,
          pressure
        });
        this.skippedSinceLastBudgetLog = 0;
        this.lastBudgetExceededLogAt = now;
      }
      return false;
    }
    const shouldPersist = this.evaluatePressureMatrix(tier, pressure, event);
    if (shouldPersist) {
      this.recordPersist();
    } else {
      this.skippedByTier[tier]++;
      this.totalSkipped++;
    }
    return shouldPersist;
  }
  /**
   * Classify an event into a durability tier.
   *
   * - critical: errors, unhandled exceptions — must survive crashes
   * - important: spans, requests — valuable for debugging but sheddable
   * - transient: metrics, messages — easily re-emitted, lowest priority
   */
  classifyDurability(event) {
    const type = event.type;
    if (type === "error") {
      return "critical";
    }
    if (type === "request" || type === "span") {
      return "important";
    }
    return "transient";
  }
  getStats() {
    return {
      totalEvaluated: this.totalEvaluated,
      totalPersisted: this.totalPersisted,
      totalSkipped: this.totalSkipped,
      skippedByTier: { ...this.skippedByTier },
      skippedByBudget: this.skippedByBudget,
      currentPersistRate: this.getCurrentPersistRate(),
      budgetUtilization: this.maxPersistPerMinute > 0 ? this.getCurrentPersistRate() / this.maxPersistPerMinute : 0
    };
  }
  reset() {
    this.totalEvaluated = 0;
    this.totalPersisted = 0;
    this.totalSkipped = 0;
    this.skippedByTier = { critical: 0, important: 0, transient: 0 };
    this.skippedByBudget = 0;
    this.skippedSinceLastBudgetLog = 0;
    this.lastBudgetExceededLogAt = 0;
    this.lastPruneAt = 0;
    this.persistWindows.length = 0;
    this.persistWindowHead = 0;
  }
  // ─── Internal ─────────────────────────────────────────────────────────
  evaluatePressureMatrix(tier, pressure, event) {
    switch (pressure) {
      case "normal":
        return true;
      case "elevated":
        if (tier === "important") return true;
        if (tier === "transient") return this.deterministicSample(event, 0.5);
        return true;
      case "high":
        if (tier === "important") return this.deterministicSample(event, 0.5);
        if (tier === "transient") return false;
        return true;
      case "critical":
        return false;
      default:
        return true;
    }
  }
  /**
   * Deterministic sampling based on eventId hash.
   * The same eventId always gets the same persist/skip decision.
   * This prevents non-deterministic replay behavior.
   */
  deterministicSample(event, rate) {
    const id = event.eventId ?? "";
    if (!id) return rate > 0.5;
    let hash = 0;
    for (let i = 0; i < id.length; i++) {
      hash = hash * 31 + id.charCodeAt(i) | 0;
    }
    return Math.abs(hash) % 100 < rate * 100;
  }
  pruneExpired(now, force = false) {
    const activeLength = this.persistWindows.length - this.persistWindowHead;
    if (!force && now - this.lastPruneAt < 100 && activeLength < 1e3) {
      return;
    }
    this.lastPruneAt = now;
    const cutoff = now - this.windowDurationMs;
    const len = this.persistWindows.length;
    while (this.persistWindowHead < len && (this.persistWindows[this.persistWindowHead]?.timestamp ?? 0) < cutoff) {
      this.persistWindowHead++;
    }
    if (this.persistWindowHead > 0 && this.persistWindowHead * 2 >= this.persistWindows.length) {
      this.persistWindows = this.persistWindows.slice(this.persistWindowHead);
      this.persistWindowHead = 0;
    }
  }
  isOverBudget() {
    return this.getCurrentPersistRate() >= this.maxPersistPerMinute;
  }
  getCurrentPersistRate() {
    const now = (0, import_time.epochMs)();
    this.pruneExpired(now, true);
    return this.persistWindows.length - this.persistWindowHead;
  }
  recordPersist() {
    const now = (0, import_time.epochMs)();
    this.pruneExpired(now);
    const maxTracked = Math.max(1e3, this.maxPersistPerMinute * 2);
    if (this.persistWindows.length - this.persistWindowHead < maxTracked) {
      this.persistWindows.push({ timestamp: now });
    }
    this.totalPersisted++;
  }
}
const persistenceGovernor = new PersistenceGovernor();
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  PersistenceGovernor,
  persistenceGovernor
});
