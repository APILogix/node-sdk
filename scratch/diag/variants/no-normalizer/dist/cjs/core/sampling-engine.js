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
var sampling_engine_exports = {};
__export(sampling_engine_exports, {
  SamplingEngine: () => SamplingEngine
});
module.exports = __toCommonJS(sampling_engine_exports);
var import_logger = require("../utils/logger.js");
var import_adaptive_pressure = require("../utils/adaptive-pressure.js");
const SAMPLING_EVENT_TYPES = [
  "traces",
  "requests",
  "spans",
  "errors",
  "messages",
  "profiles",
  "metrics",
  "logs",
  "events",
  "crons"
];
class SamplingEngine {
  static instance = null;
  config;
  adaptive = false;
  destroyed = false;
  constructor(config, options) {
    this.config = { ...config };
    this.adaptive = options?.adaptive ?? false;
  }
  static initialize(config, options) {
    if (SamplingEngine.instance) {
      SamplingEngine.instance.destroy();
    }
    SamplingEngine.instance = new SamplingEngine(config, options);
    return SamplingEngine.instance;
  }
  setAdaptive(enabled) {
    this.adaptive = enabled;
  }
  isAdaptive() {
    return this.adaptive;
  }
  static getInstance() {
    return SamplingEngine.instance;
  }
  // ─── Sampling Decision API ────────────────────────────────────────────────
  shouldSampleTrace(traceId, route) {
    return this.decide(traceId, "traces", route);
  }
  shouldSampleRequest(requestId, route) {
    return this.decide(requestId, "requests", route);
  }
  shouldSampleSpan(spanId, route) {
    return this.decide(spanId, "spans", route);
  }
  /** Only skip standalone export when no route can override the zero rate. */
  standaloneSpansDisabled() {
    return this.config.spans === 0 && !Object.values(this.config.routes ?? {}).some((r) => (r.spans ?? 0) > 0);
  }
  shouldSampleError(eventId, route) {
    return this.decide(eventId, "errors", route);
  }
  shouldSampleMessage(messageId, route) {
    return this.decide(messageId, "messages", route);
  }
  shouldSampleProfile(traceId, route) {
    return this.decide(traceId, "profiles", route);
  }
  shouldSampleMetric(metricId, route) {
    return this.decide(metricId, "metrics", route);
  }
  shouldSampleLog(logId, route) {
    return this.decide(logId, "logs", route);
  }
  shouldSampleEvent(eventId, route) {
    return this.decide(eventId, "events", route);
  }
  shouldSampleCron(cronId, route) {
    return this.decide(cronId, "crons", route);
  }
  // ─── Config Change ────────────────────────────────────────────────────────
  handleConfigChange(_diff, newConfig) {
    if (this.destroyed) return;
    const newSampling = newConfig.sampling;
    const old = this.config;
    if (SAMPLING_EVENT_TYPES.some((key) => old[key] !== newSampling[key])) {
      (0, import_logger.getLogger)().info(
        "[SamplingEngine] Rates updated",
        Object.fromEntries(SAMPLING_EVENT_TYPES.map((key) => [key, newSampling[key]]))
      );
    }
    this.config = { ...newSampling };
    if (newSampling?.adaptive !== void 0) {
      this.adaptive = newSampling.adaptive;
    } else if (newConfig?.features?.adaptiveSampling !== void 0) {
      this.adaptive = newConfig.features.adaptiveSampling;
    }
  }
  getConfig() {
    return { ...this.config };
  }
  // ─── Private ──────────────────────────────────────────────────────────────
  decide(id, eventType, route) {
    if (route) {
      const routeRates = this.findRouteRates(route);
      if (routeRates) {
        const routeRate = routeRates[eventType];
        if (routeRate !== void 0) {
          return this.evaluate(id, routeRate, "route_override", eventType);
        }
      }
    }
    const rate = this.config[eventType];
    return this.evaluate(id, rate, "global_rate", eventType);
  }
  evaluate(id, rate, reason, eventType) {
    if (rate <= 0) return { sampled: false, rate: 0, reason: "always_drop" };
    let effectiveRate = rate;
    let effectiveReason = reason;
    if (this.adaptive && eventType !== "errors") {
      const state = import_adaptive_pressure.adaptivePressure.getState();
      if (state === "CRITICAL") {
        effectiveRate = Math.min(rate, 0.1);
        effectiveReason = "adaptive_pressure";
      } else if (state === "PRESSURED") {
        effectiveRate = Math.min(rate, rate * 0.5);
        effectiveReason = "adaptive_pressure";
      } else if (state === "ELEVATED") {
        effectiveRate = Math.min(rate, rate * 0.8);
        effectiveReason = "adaptive_pressure";
      }
    }
    if (effectiveRate <= 0) return { sampled: false, rate: 0, reason: "always_drop" };
    if (effectiveRate >= 1 && effectiveReason !== "adaptive_pressure") {
      return { sampled: true, rate: 1, reason: "always_sample" };
    }
    const hash = SamplingEngine.fnv1a32(id);
    const normalized = hash / 4294967296;
    return {
      sampled: normalized < effectiveRate,
      rate: effectiveRate,
      reason: effectiveReason
    };
  }
  /**
   * Find the route-specific override map by longest-prefix match.
   * Returns the matched RouteSamplingRates record, or null.
   */
  findRouteRates(route) {
    const routes = this.config.routes;
    if (!routes || Object.keys(routes).length === 0) return null;
    let bestMatch = null;
    let bestLength = 0;
    for (const pattern of Object.keys(routes)) {
      if (route.startsWith(pattern) && pattern.length > bestLength) {
        bestMatch = pattern;
        bestLength = pattern.length;
      }
    }
    return bestMatch !== null ? routes[bestMatch] ?? null : null;
  }
  /**
   * FNV-1a 32-bit hash. Deterministic and fast.
   */
  static fnv1a32(input) {
    let hash = 2166136261;
    for (let i = 0; i < input.length; i++) {
      hash ^= input.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return hash >>> 0;
  }
  destroy() {
    this.destroyed = true;
    SamplingEngine.instance = null;
  }
  static reset() {
    if (SamplingEngine.instance) {
      SamplingEngine.instance.destroy();
    }
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  SamplingEngine
});
