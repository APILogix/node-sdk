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
var cron_subsystem_exports = {};
__export(cron_subsystem_exports, {
  CronSubsystem: () => CronSubsystem
});
module.exports = __toCommonJS(cron_subsystem_exports);
var import_logger = require("../utils/logger.js");
var import_otel_suppress = require("../utils/otel-suppress.js");
var import_entitlement_gate = require("../core/entitlement-gate.js");
var import_runtime_modules = require("../core/runtime-modules.js");
const MAX_IN_FLIGHT_MONITORS = 1024;
const DEFAULT_MONITOR_TIMEOUT_MS = 5 * 60 * 1e3;
class CronSubsystem {
  static instance = null;
  emitter;
  metadata;
  inFlight = /* @__PURE__ */ new Map();
  monitorTimeoutMs = DEFAULT_MONITOR_TIMEOUT_MS;
  destroyed = false;
  constructor(emitter, metadata) {
    this.emitter = emitter;
    this.metadata = metadata;
  }
  static initialize(emitter, metadata, cronsConfig) {
    if (CronSubsystem.instance) {
      CronSubsystem.instance.destroy();
    }
    CronSubsystem.instance = new CronSubsystem(emitter, metadata);
    if (cronsConfig?.timeoutMs) {
      CronSubsystem.instance.monitorTimeoutMs = cronsConfig.timeoutMs;
    }
    return CronSubsystem.instance;
  }
  static getInstance() {
    return CronSubsystem.instance;
  }
  updateMetadata(metadata) {
    this.metadata = metadata;
  }
  /**
   * Send a cron check-in event.
   *
   * @param monitorSlug Unique identifier for this cron job (e.g., "daily-cleanup")
   * @param status Check-in status: 'in_progress', 'ok', or 'error'
   * @param options Optional: duration (ms), environment
   */
  checkIn(monitorSlug, status, options) {
    if (this.destroyed || !import_entitlement_gate.EntitlementGate.isAllowed("crons")) return;
    const logger = (0, import_logger.getLogger)();
    let startedAtMs;
    if (status === "in_progress" && (this.inFlight.size < MAX_IN_FLIGHT_MONITORS || this.inFlight.has(monitorSlug))) {
      const timeoutMs = this.monitorTimeoutMs;
      const environment = options?.environment ?? this.metadata.environment;
      const existing = this.inFlight.get(monitorSlug);
      if (existing?.timeoutHandle) {
        clearTimeout(existing.timeoutHandle);
      }
      const timeoutHandle = setTimeout(() => {
        (0, import_otel_suppress.withTracingSuppressed)(() => {
          if (!import_entitlement_gate.EntitlementGate.isAllowed("crons")) {
            this.inFlight.delete(monitorSlug);
            return;
          }
          logger.warn(`[CronSubsystem] Monitor '${monitorSlug}' timed out after ${timeoutMs}ms`);
          this.inFlight.delete(monitorSlug);
          const now2 = Date.now();
          const iso2 = new Date(now2).toISOString();
          const timeoutEvent = {
            type: "cron_checkin",
            monitorSlug,
            status: "error",
            timestamp: now2,
            timestampIso: iso2,
            clientTimestamp: iso2,
            duration: timeoutMs,
            environment,
            metadata: this.metadata
          };
          try {
            this.emitter(timeoutEvent);
          } catch {
          }
        });
      }, timeoutMs);
      if (typeof timeoutHandle === "object" && "unref" in timeoutHandle) {
        ;
        timeoutHandle.unref();
      }
      this.inFlight.set(monitorSlug, {
        monitorSlug,
        startedAt: Date.now(),
        timeoutHandle
      });
    } else if (status !== "in_progress") {
      const existing = this.inFlight.get(monitorSlug);
      if (existing) {
        startedAtMs = existing.startedAt;
        if (existing.timeoutHandle) clearTimeout(existing.timeoutHandle);
        this.inFlight.delete(monitorSlug);
      }
    }
    const now = Date.now();
    const iso = new Date(now).toISOString();
    const resolvedStartedAt = options?.startedAt ?? (status === "in_progress" ? iso : startedAtMs !== void 0 ? new Date(startedAtMs).toISOString() : void 0);
    const resolvedFinishedAt = options?.finishedAt ?? (status !== "in_progress" ? iso : void 0);
    const resolvedDuration = options?.duration ?? (status !== "in_progress" && startedAtMs !== void 0 ? Math.max(0, now - startedAtMs) : void 0);
    const event = {
      type: "cron_checkin",
      monitorSlug,
      status,
      timestamp: now,
      timestampIso: iso,
      clientTimestamp: iso,
      duration: resolvedDuration,
      ...options?.monitorName ? { monitorName: options.monitorName } : {},
      ...resolvedStartedAt ? { startedAt: resolvedStartedAt } : {},
      ...resolvedFinishedAt ? { finishedAt: resolvedFinishedAt } : {},
      ...options?.checkinType ? { checkinType: options.checkinType } : {},
      ...options?.scheduleType ? { scheduleType: options.scheduleType } : {},
      environment: options?.environment ?? this.metadata.environment,
      metadata: this.metadata
    };
    try {
      this.emitter(event);
    } catch {
      logger.warn("[CronSubsystem] Check-in delivery failed");
    }
    logger.debug(`[CronSubsystem] Check-in: ${monitorSlug} \u2192 ${status}`);
  }
  /**
   * Handle config change.
   *
   * The crons feature toggle itself is owned by the FeatureController (it
   * initializes/resets this subsystem), but that flip travels an async void
   * path — if this instance is still alive when the diff lands, stop the
   * in-flight monitors immediately so no pending timeout can emit an error
   * check-in against a feature the control plane has already disabled.
   */
  handleConfigChange(diff, newConfig) {
    if (diff.featuresChanged && !newConfig.features.crons) {
      this.stop();
    }
    if (typeof newConfig.crons?.timeoutMs === "number" && Number.isFinite(newConfig.crons.timeoutMs) && newConfig.crons.timeoutMs > 0) {
      this.monitorTimeoutMs = newConfig.crons.timeoutMs;
    }
  }
  /** Get list of in-flight monitors. */
  getInFlightMonitors() {
    return Array.from(this.inFlight.keys());
  }
  /** Stop and clean up all in-flight monitors. */
  stop() {
    for (const [, monitor] of this.inFlight) {
      if (monitor.timeoutHandle) clearTimeout(monitor.timeoutHandle);
    }
    this.inFlight.clear();
    (0, import_logger.getLogger)().debug("[CronSubsystem] Stopped");
  }
  destroy() {
    this.stop();
    this.destroyed = true;
    CronSubsystem.instance = null;
  }
  static reset() {
    if (CronSubsystem.instance) {
      CronSubsystem.instance.destroy();
    }
  }
}
import_runtime_modules.runtimeModules.cron = {
  getInstance: () => CronSubsystem.getInstance(),
  reset: () => CronSubsystem.reset()
};
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  CronSubsystem
});
