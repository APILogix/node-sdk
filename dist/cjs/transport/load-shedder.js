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
var load_shedder_exports = {};
__export(load_shedder_exports, {
  CorrelationGroupTracker: () => CorrelationGroupTracker,
  LoadShedder: () => LoadShedder,
  loadShedder: () => loadShedder
});
module.exports = __toCommonJS(load_shedder_exports);
var import_adaptive_pressure = require("../utils/adaptive-pressure.js");
var import_logger = require("../utils/logger.js");
const CRITICAL_P2_GROUP_KEEP_RATE = 0.1;
class CorrelationGroupTracker {
  maxGroups = 5e3;
  errorGroups = /* @__PURE__ */ new Map();
  markError(groupKey, isFatal = false) {
    if (!groupKey) return;
    const existing = this.errorGroups.get(groupKey);
    if (existing) {
      this.errorGroups.delete(groupKey);
    }
    this.errorGroups.set(groupKey, {
      timestamp: Date.now(),
      fatal: Boolean(existing?.fatal || isFatal)
    });
    if (this.errorGroups.size > this.maxGroups) {
      const iterator = this.errorGroups.keys();
      for (let i = 0; i < 500; i++) {
        const next = iterator.next();
        if (next.done) break;
        this.errorGroups.delete(next.value);
      }
    }
  }
  hasError(groupKey) {
    if (!groupKey) return false;
    const entry = this.errorGroups.get(groupKey);
    if (!entry) return false;
    if (Date.now() - entry.timestamp > 3e5) {
      this.errorGroups.delete(groupKey);
      return false;
    }
    return true;
  }
  isFatal(groupKey) {
    if (!groupKey) return false;
    const entry = this.errorGroups.get(groupKey);
    return Boolean(entry?.fatal);
  }
  clear() {
    this.errorGroups.clear();
  }
}
class LoadShedder {
  constructor(getPressureState = () => import_adaptive_pressure.adaptivePressure.getState()) {
    this.getPressureState = getPressureState;
  }
  getPressureState;
  droppedCounts = {
    p0_critical: 0,
    p1_error: 0,
    p2_request: 0,
    p3_low: 0
  };
  admittedCounts = {
    p0_critical: 0,
    p1_error: 0,
    p2_request: 0,
    p3_low: 0
  };
  totalShed = 0;
  totalAdmitted = 0;
  lastWarningAt = -Infinity;
  groupsAdmitted = 0;
  groupsShed = 0;
  seenGroups = /* @__PURE__ */ new Map();
  groupTracker = new CorrelationGroupTracker();
  pruneSeenGroups() {
    if (this.seenGroups.size > 5e3) {
      const iter = this.seenGroups.keys();
      for (let i = 0; i < 500; i++) {
        const next = iter.next();
        if (next.done) break;
        this.seenGroups.delete(next.value);
      }
    }
  }
  /**
   * Extract or resolve the stable correlation group key for an event.
   * Priority: traceId > requestId > eventId.
   */
  resolveCorrelationKey(event) {
    const traceId = event["traceId"];
    if (typeof traceId === "string" && traceId.trim()) return traceId.trim();
    const requestId = event["requestId"];
    if (typeof requestId === "string" && requestId.trim()) return requestId.trim();
    const spanContext = event["spanContext"];
    if (typeof spanContext?.traceId === "string" && spanContext.traceId.trim()) {
      return spanContext.traceId.trim();
    }
    const eventId = event["eventId"];
    if (typeof eventId === "string" && eventId.trim()) return eventId.trim();
    return "";
  }
  /**
   * Classify an event into an enterprise telemetry priority tier.
   */
  classifyEvent(event) {
    const type = event["type"];
    const mechanism = event["mechanism"];
    const severity = event["severity"];
    const level = event["level"];
    const groupKey = this.resolveCorrelationKey(event);
    if (type === "error") {
      const mechanismType = typeof mechanism === "object" && mechanism !== null ? mechanism["type"] : typeof mechanism === "string" ? mechanism : void 0;
      if (severity === "fatal" || mechanismType === "uncaughtException" || mechanismType === "unhandledRejection" || mechanismType === "onunhandledrejection" || mechanismType === "onerror") {
        if (groupKey) this.groupTracker.markError(groupKey, true);
        return "p0_critical";
      }
      if (groupKey) this.groupTracker.markError(groupKey, false);
      return "p1_error";
    }
    if (type === "log") {
      if (level === "fatal") return "p0_critical";
      if (level === "error") {
        if (groupKey) this.groupTracker.markError(groupKey, false);
        return "p1_error";
      }
    }
    if (type === "cron_checkin" && event["status"] === "error") {
      return "p1_error";
    }
    if (groupKey && this.groupTracker.hasError(groupKey)) {
      if (type === "request" || type === "span" || type === "trace") {
        return "p1_error";
      }
    }
    if (type === "request" || type === "span" || type === "trace") {
      return "p2_request";
    }
    return "p3_low";
  }
  /**
   * Fast pre-allocation bailout for finished spans under CRITICAL pressure.
   * Avoids running `spanToEvent()`, `generateId()`, and `postMessage()` for
   * non-error spans belonging to traces outside the deterministic keep sample.
   * Returns true if the span should be dropped immediately.
   */
  shouldShedEarlySpan(traceId, isErrorSpan = false) {
    if (isErrorSpan) {
      if (traceId) this.groupTracker.markError(traceId, false);
      return false;
    }
    const state = normalizePressureState(this.getPressureState());
    if (state !== "CRITICAL") return false;
    if (traceId && this.groupTracker.hasError(traceId)) return false;
    if (traceId && shouldKeepDeterministicGroupSample(traceId, CRITICAL_P2_GROUP_KEEP_RATE)) {
      return false;
    }
    this.droppedCounts.p2_request++;
    this.totalShed++;
    if (traceId && !this.seenGroups.has(traceId)) {
      this.seenGroups.set(traceId, false);
      this.groupsShed++;
      this.pruneSeenGroups();
    }
    this.logShed("p2_request", state);
    return true;
  }
  /** Resolve the correlation ID only when a completed request can be shed. */
  shouldShedCompletedRequest(statusCode, resolveGroup) {
    if (normalizePressureState(this.getPressureState()) !== "CRITICAL") return false;
    return this.shouldShedEarlySpan(resolveGroup(), statusCode >= 400);
  }
  /**
   * Determine if an event should be shed based on current system pressure
   * and correlation group semantics.
   * Returns true if the event should be DROPPED.
   */
  shouldShed(event, priorityOverride) {
    const priority = priorityOverride ?? this.classifyEvent(event);
    const rawState = this.getPressureState();
    const state = normalizePressureState(rawState);
    const groupKey = this.resolveCorrelationKey(event);
    let shed = false;
    switch (state) {
      case "HEALTHY":
        shed = false;
        break;
      case "ELEVATED":
        shed = false;
        break;
      case "PRESSURED":
        shed = priority === "p3_low";
        break;
      case "CRITICAL":
        if (priority === "p0_critical" || priority === "p1_error") {
          shed = false;
        } else if (priority === "p3_low") {
          shed = true;
        } else if (priority === "p2_request") {
          const sampleKey = groupKey || stableFallbackKey(event);
          const keepGroup = shouldKeepDeterministicGroupSample(sampleKey, CRITICAL_P2_GROUP_KEEP_RATE);
          shed = !keepGroup;
        }
        break;
      case "RECOVERING":
        shed = priority === "p3_low";
        break;
    }
    if (shed) {
      this.droppedCounts[priority]++;
      this.totalShed++;
      if (groupKey && !this.seenGroups.has(groupKey)) {
        this.seenGroups.set(groupKey, false);
        this.groupsShed++;
        this.pruneSeenGroups();
      }
      this.logShed(priority, state);
    } else {
      this.admittedCounts[priority]++;
      this.totalAdmitted++;
      if (groupKey && !this.seenGroups.has(groupKey)) {
        this.seenGroups.set(groupKey, true);
        this.groupsAdmitted++;
        this.pruneSeenGroups();
      }
      if ((state === "CRITICAL" || state === "PRESSURED") && Object.isExtensible(event)) {
        event["telemetry_degraded"] = true;
        event["pressure_level"] = state;
        if (priority === "p2_request") {
          event["sampling_reason"] = "pressure_group_sampled";
        }
      }
    }
    return shed;
  }
  getPressureLevel() {
    return import_adaptive_pressure.adaptivePressure.getLevel();
  }
  logShed(priority, state) {
    const now = Date.now();
    if (now - this.lastWarningAt < 1e4) return;
    this.lastWarningAt = now;
    (0, import_logger.getLogger)().warn("Load shedder active \u2014 dropping telemetry", {
      priority,
      pressureLevel: this.getPressureLevel(),
      pressureState: state,
      totalShed: this.totalShed
    });
  }
  getStats() {
    return {
      droppedByPriority: { ...this.droppedCounts },
      admittedByPriority: { ...this.admittedCounts },
      currentLevel: this.getPressureLevel(),
      currentState: normalizePressureState(this.getPressureState()),
      totalShed: this.totalShed,
      totalAdmitted: this.totalAdmitted,
      groupsAdmitted: this.groupsAdmitted,
      groupsShed: this.groupsShed
    };
  }
  reset() {
    this.droppedCounts = {
      p0_critical: 0,
      p1_error: 0,
      p2_request: 0,
      p3_low: 0
    };
    this.admittedCounts = {
      p0_critical: 0,
      p1_error: 0,
      p2_request: 0,
      p3_low: 0
    };
    this.totalShed = 0;
    this.totalAdmitted = 0;
    this.lastWarningAt = -Infinity;
    this.groupsAdmitted = 0;
    this.groupsShed = 0;
    this.seenGroups.clear();
    this.groupTracker.clear();
  }
}
const loadShedder = new LoadShedder();
function shouldKeepDeterministicGroupSample(groupKey, rate) {
  if (rate >= 1) return true;
  if (rate <= 0) return false;
  return hashToUnitInterval(groupKey) < rate;
}
function stableFallbackKey(event) {
  const type = event["type"];
  const timestamp = event["timestamp"];
  return `${typeof type === "string" ? type : "unknown"}:${typeof timestamp === "number" ? timestamp : Date.now()}`;
}
function hashToUnitInterval(value) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index++) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 2246822507);
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 3266489909);
  hash ^= hash >>> 16;
  return (hash >>> 0) / 4294967296;
}
function normalizePressureState(raw) {
  if (raw === "HEALTHY" || raw === "normal" || raw === "healthy") return "HEALTHY";
  if (raw === "ELEVATED" || raw === "elevated") return "ELEVATED";
  if (raw === "PRESSURED" || raw === "high" || raw === "pressured") return "PRESSURED";
  if (raw === "CRITICAL" || raw === "critical") return "CRITICAL";
  if (raw === "RECOVERING" || raw === "recovering") return "RECOVERING";
  return "HEALTHY";
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  CorrelationGroupTracker,
  LoadShedder,
  loadShedder
});
