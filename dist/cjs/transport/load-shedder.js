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
  CRITICAL_INFO_LOG_KEEP_RATE: () => CRITICAL_INFO_LOG_KEEP_RATE,
  CRITICAL_P2_GROUP_KEEP_RATE: () => CRITICAL_P2_GROUP_KEEP_RATE,
  CorrelationGroupTracker: () => CorrelationGroupTracker,
  DEFAULT_PRESSURE_METRIC_FLUSH_INTERVAL_MS: () => DEFAULT_PRESSURE_METRIC_FLUSH_INTERVAL_MS,
  LoadShedder: () => LoadShedder,
  MAX_PRESSURE_METRIC_SERIES: () => MAX_PRESSURE_METRIC_SERIES,
  PRESSURED_INFO_LOG_KEEP_RATE: () => PRESSURED_INFO_LOG_KEEP_RATE,
  PressureMetricAggregator: () => PressureMetricAggregator,
  loadShedder: () => loadShedder,
  pressureMetricAggregator: () => pressureMetricAggregator,
  toAggregatedMetricEvents: () => toAggregatedMetricEvents
});
module.exports = __toCommonJS(load_shedder_exports);
var import_adaptive_pressure = require("../utils/adaptive-pressure.js");
var import_logger = require("../utils/logger.js");
const CRITICAL_P2_GROUP_KEEP_RATE = 0.1;
const PRESSURED_INFO_LOG_KEEP_RATE = 0.25;
const CRITICAL_INFO_LOG_KEEP_RATE = 0.05;
const MAX_PRESSURE_METRIC_SERIES = 1e3;
const DEFAULT_PRESSURE_METRIC_FLUSH_INTERVAL_MS = 1e4;
class PressureMetricAggregator {
  constructor(maxSeries = MAX_PRESSURE_METRIC_SERIES) {
    this.maxSeries = maxSeries;
  }
  maxSeries;
  series = /* @__PURE__ */ new Map();
  timer = null;
  flushCallback = null;
  droppedSeries = 0;
  makeKey(name, tags) {
    const keys = Object.keys(tags).sort();
    let key = name;
    for (const k of keys) key += `\0${k}=${tags[k]}`;
    return key;
  }
  recordCounter(name, value, tags = {}, timestamp = Date.now(), unit) {
    const key = `c\0${this.makeKey(name, tags)}`;
    const existing = this.series.get(key);
    if (existing && existing.kind === "counter") {
      existing.value += value;
      existing.count++;
      existing.lastTimestamp = timestamp;
      return true;
    }
    if (this.series.size >= this.maxSeries) {
      this.droppedSeries++;
      return false;
    }
    this.series.set(key, { kind: "counter", name, tags: { ...tags }, ...unit ? { unit } : {}, value, count: 1, lastTimestamp: timestamp });
    return true;
  }
  recordHistogram(name, value, tags = {}, timestamp = Date.now(), unit, count = 1, sum = value, min = value, max = value) {
    const key = `h\0${this.makeKey(name, tags)}`;
    const existing = this.series.get(key);
    if (existing && existing.kind === "histogram") {
      existing.count += count;
      existing.sum += sum;
      if (min < existing.min) existing.min = min;
      if (max > existing.max) existing.max = max;
      existing.lastTimestamp = timestamp;
      return true;
    }
    if (this.series.size >= this.maxSeries) {
      this.droppedSeries++;
      return false;
    }
    this.series.set(key, {
      kind: "histogram",
      name,
      tags: { ...tags },
      ...unit ? { unit } : {},
      count,
      sum,
      min,
      max,
      lastTimestamp: timestamp
    });
    return true;
  }
  recordGauge(name, value, tags = {}, timestamp = Date.now(), unit) {
    const key = `g\0${this.makeKey(name, tags)}`;
    const existing = this.series.get(key);
    if (existing && existing.kind === "gauge") {
      existing.value = value;
      existing.lastTimestamp = timestamp;
      return true;
    }
    if (this.series.size >= this.maxSeries) {
      this.droppedSeries++;
      return false;
    }
    this.series.set(key, { kind: "gauge", name, tags: { ...tags }, ...unit ? { unit } : {}, value, lastTimestamp: timestamp });
    return true;
  }
  /** Start fixed-interval flushing (runs in EVERY pressure state). */
  start(flushCallback, intervalMs = DEFAULT_PRESSURE_METRIC_FLUSH_INTERVAL_MS) {
    this.stop();
    this.flushCallback = flushCallback;
    this.timer = setInterval(() => {
      try {
        this.flushNow();
      } catch {
      }
    }, intervalMs);
    if (typeof this.timer.unref === "function") this.timer.unref();
  }
  /** Flush all currently buffered aggregated metrics immediately. */
  flushNow() {
    if (this.series.size === 0 || !this.flushCallback) return 0;
    const drained = this.drain();
    if (drained.length > 0) this.flushCallback(drained);
    return drained.length;
  }
  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
  get size() {
    return this.series.size;
  }
  drain() {
    const out = [...this.series.values()];
    this.series.clear();
    return out;
  }
  clear() {
    this.series.clear();
    this.droppedSeries = 0;
  }
}
const pressureMetricAggregator = new PressureMetricAggregator();
function toAggregatedMetricEvents(drained, generateId, metadata) {
  return drained.map((entry) => {
    const base = {
      type: "metric",
      eventId: generateId(),
      metricName: entry.name,
      metricType: entry.kind,
      timestamp: entry.lastTimestamp,
      tags: entry.tags,
      ...entry.unit ? { unit: entry.unit } : {},
      ...metadata ? { metadata } : {},
      telemetry_degraded: true,
      sampling_reason: "pressure_aggregated"
    };
    if (entry.kind === "counter") {
      base["value"] = entry.value;
      base["count"] = entry.count;
    } else if (entry.kind === "histogram") {
      base["value"] = entry.count > 0 ? entry.sum / entry.count : 0;
      base["count"] = entry.count;
      base["sum"] = entry.sum;
      base["min"] = entry.min;
      base["max"] = entry.max;
    } else {
      base["value"] = entry.value;
    }
    return base;
  });
}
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
  droppedByType = {};
  appliedLogSampleRate = 1;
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
    if (type === "cron_checkin") {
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
    const eventType = typeof event["type"] === "string" ? event["type"] : "unknown";
    const eventId = typeof event["eventId"] === "string" && event["eventId"].trim() ? event["eventId"].trim() : "";
    let shed = false;
    let appliedSampleRate;
    if (eventType === "metric" || eventType === "cron_checkin") {
      shed = false;
    } else switch (state) {
      case "HEALTHY":
        shed = false;
        break;
      case "ELEVATED":
        shed = false;
        break;
      case "PRESSURED":
        if (priority === "p3_low" && eventType === "log") {
          appliedSampleRate = PRESSURED_INFO_LOG_KEEP_RATE;
          shed = !shouldKeepDeterministicGroupSample(eventId || groupKey || stableFallbackKey(event), appliedSampleRate);
        } else {
          shed = priority === "p3_low";
        }
        break;
      case "CRITICAL":
        if (priority === "p0_critical" || priority === "p1_error") {
          shed = false;
        } else if (priority === "p3_low" && eventType === "log") {
          appliedSampleRate = CRITICAL_INFO_LOG_KEEP_RATE;
          shed = !shouldKeepDeterministicGroupSample(eventId || groupKey || stableFallbackKey(event), appliedSampleRate);
        } else if (priority === "p3_low") {
          shed = true;
        } else if (priority === "p2_request") {
          const sampleKey = groupKey || stableFallbackKey(event);
          const keepGroup = shouldKeepDeterministicGroupSample(sampleKey, CRITICAL_P2_GROUP_KEEP_RATE);
          shed = !keepGroup;
        }
        break;
      case "RECOVERING":
        if (priority === "p3_low" && eventType === "log") {
          appliedSampleRate = PRESSURED_INFO_LOG_KEEP_RATE;
          shed = !shouldKeepDeterministicGroupSample(eventId || groupKey || stableFallbackKey(event), appliedSampleRate);
        } else {
          shed = priority === "p3_low";
        }
        break;
    }
    if (appliedSampleRate !== void 0) {
      this.appliedLogSampleRate = appliedSampleRate;
    } else if (state === "HEALTHY" || state === "ELEVATED") {
      this.appliedLogSampleRate = 1;
    }
    if (shed) {
      this.droppedCounts[priority]++;
      this.droppedByType[eventType] = (this.droppedByType[eventType] ?? 0) + 1;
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
      if ((state === "CRITICAL" || state === "PRESSURED" || state === "RECOVERING") && Object.isExtensible(event)) {
        event["telemetry_degraded"] = true;
        event["pressure_level"] = state;
        if (appliedSampleRate !== void 0) {
          event["sampling_reason"] = "pressure_log_sampled";
          event["sampling_rate"] = appliedSampleRate;
        } else if (priority === "p2_request" && state === "CRITICAL") {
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
    if (now - this.lastWarningAt < 6e4) return;
    this.lastWarningAt = now;
    const affected = priority === "p3_low" ? "info logs are being sampled" : "non-error spans/requests are being sampled";
    (0, import_logger.getLogger)().warn(`High load detected \u2014 ${affected} (errors and cron jobs are kept). Reduce app load or check memory/CPU if this continues.`);
    (0, import_logger.getLogger)().debug("Load shedder active", {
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
      droppedByType: { ...this.droppedByType },
      currentLevel: this.getPressureLevel(),
      currentState: normalizePressureState(this.getPressureState()),
      appliedLogSampleRate: this.appliedLogSampleRate,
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
    this.droppedByType = {};
    this.appliedLogSampleRate = 1;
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
  CRITICAL_INFO_LOG_KEEP_RATE,
  CRITICAL_P2_GROUP_KEEP_RATE,
  CorrelationGroupTracker,
  DEFAULT_PRESSURE_METRIC_FLUSH_INTERVAL_MS,
  LoadShedder,
  MAX_PRESSURE_METRIC_SERIES,
  PRESSURED_INFO_LOG_KEEP_RATE,
  PressureMetricAggregator,
  loadShedder,
  pressureMetricAggregator,
  toAggregatedMetricEvents
});
