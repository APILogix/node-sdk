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
var registry_exports = {};
__export(registry_exports, {
  MetricsRegistry: () => MetricsRegistry,
  metricsRegistry: () => metricsRegistry,
  serializeLabels: () => serializeLabels
});
module.exports = __toCommonJS(registry_exports);
var import_logger = require("../utils/logger.js");
var import_otel_adapter = require("./otel-adapter.js");
var import_cardinality_governor = require("../utils/cardinality-governor.js");
class MetricsRegistry {
  maxMetrics;
  defaultMaxCardinality;
  initialized = false;
  totalFlushed = 0;
  totalRecorded = 0;
  totalDropped = 0;
  registeredMetrics = /* @__PURE__ */ new Set();
  constructor(options = {}) {
    this.maxMetrics = options.maxMetrics ?? 500;
    this.defaultMaxCardinality = options.defaultMaxCardinality ?? 1e3;
  }
  start() {
    if (this.initialized) return;
    this.initialized = true;
  }
  stop() {
    this.initialized = false;
  }
  /**
   * Record a histogram value.
   * Delegates to OTel ExponentialHistogram — O(1) per record.
   * Backend computes percentiles from raw bucket data.
   */
  recordHistogram(name, value, options = {}) {
    if (!this.initialized) return;
    if (!this.canRegisterMetric(name)) {
      this.totalDropped++;
      return;
    }
    const labels = options.labels ?? {};
    const sanitized = import_cardinality_governor.cardinalityGovernor.sanitizeAttributes(name, labels);
    const seriesKey = serializeLabels(sanitized);
    if (!import_cardinality_governor.cardinalityGovernor.canRecordSeries(name, seriesKey)) {
      this.totalDropped++;
      return;
    }
    if (import_otel_adapter.otelMetrics.isInitialized()) {
      import_otel_adapter.otelMetrics.recordHistogram(name, value, sanitized, options.unit);
      this.totalRecorded++;
    } else {
      (0, import_logger.getLogger)().debug("Histogram recorded but OTel metrics not initialized", { name });
    }
  }
  incrementCounter(name, value = 1, options = {}) {
    if (!this.initialized) return;
    if (!this.canRegisterMetric(name)) {
      this.totalDropped++;
      return;
    }
    const labels = options.labels ?? {};
    const sanitized = import_cardinality_governor.cardinalityGovernor.sanitizeAttributes(name, labels);
    const seriesKey = serializeLabels(sanitized);
    if (!import_cardinality_governor.cardinalityGovernor.canRecordSeries(name, seriesKey)) {
      this.totalDropped++;
      return;
    }
    if (import_otel_adapter.otelMetrics.isInitialized()) {
      import_otel_adapter.otelMetrics.incrementCounter(name, value, sanitized, options.unit);
      this.totalRecorded++;
    }
  }
  addUpDownCounter(name, value, options = {}) {
    if (!this.initialized) return;
    if (!this.canRegisterMetric(name)) {
      this.totalDropped++;
      return;
    }
    const labels = options.labels ?? {};
    const sanitized = import_cardinality_governor.cardinalityGovernor.sanitizeAttributes(name, labels);
    const seriesKey = serializeLabels(sanitized);
    if (!import_cardinality_governor.cardinalityGovernor.canRecordSeries(name, seriesKey)) {
      this.totalDropped++;
      return;
    }
    if (import_otel_adapter.otelMetrics.isInitialized()) {
      import_otel_adapter.otelMetrics.addUpDownCounter(name, value, sanitized, options.unit);
      this.totalRecorded++;
    }
  }
  setGauge(name, value, options = {}) {
    if (!this.initialized) return;
    if (!this.canRegisterMetric(name)) {
      this.totalDropped++;
      return;
    }
    const labels = options.labels ?? {};
    const sanitized = import_cardinality_governor.cardinalityGovernor.sanitizeAttributes(name, labels);
    const seriesKey = serializeLabels(sanitized);
    if (!import_cardinality_governor.cardinalityGovernor.canRecordSeries(name, seriesKey)) {
      this.totalDropped++;
      return;
    }
    if (import_otel_adapter.otelMetrics.isInitialized()) {
      import_otel_adapter.otelMetrics.setGauge(name, value, sanitized, options.unit);
      this.totalRecorded++;
    }
  }
  /**
   * Flush pending metrics through the OTel reader → event pipeline.
   */
  async flush(internalTelemetry = false) {
    if (import_otel_adapter.otelMetrics.isInitialized()) {
      try {
        await import_otel_adapter.otelMetrics.flush(internalTelemetry);
        this.totalFlushed++;
      } catch {
      }
    }
  }
  getStats() {
    const otelStats = import_otel_adapter.otelMetrics.getStats();
    return {
      initialized: this.initialized,
      registeredMetrics: this.registeredMetrics.size,
      totalFlushed: this.totalFlushed,
      totalRecorded: this.totalRecorded,
      totalDropped: this.totalDropped,
      cardinalityStats: import_cardinality_governor.cardinalityGovernor.getStats(),
      otelStats: otelStats.initialized ? {
        histogramCount: otelStats.histogramCount,
        counterCount: otelStats.counterCount,
        upDownCounterCount: otelStats.upDownCounterCount,
        gaugeCount: otelStats.gaugeCount
      } : void 0
    };
  }
  reset() {
    this.registeredMetrics.clear();
    this.totalFlushed = 0;
    this.totalRecorded = 0;
    this.totalDropped = 0;
    import_cardinality_governor.cardinalityGovernor.reset();
  }
  // ─── Internal ───────────────────────────────────────────────────────────
  canRegisterMetric(name) {
    if (this.registeredMetrics.has(name)) return true;
    if (this.registeredMetrics.size >= this.maxMetrics) return false;
    this.registeredMetrics.add(name);
    return true;
  }
}
function serializeLabels(labels) {
  if (!labels) return "";
  const keys = Object.keys(labels);
  const len = keys.length;
  if (len === 0) return "";
  if (len === 1) {
    const k0 = keys[0];
    return `${k0}=${labels[k0] ?? ""}`;
  }
  if (len === 2) {
    const k0 = keys[0];
    const k1 = keys[1];
    if (k0 < k1) {
      return `${k0}=${labels[k0] ?? ""},${k1}=${labels[k1] ?? ""}`;
    }
    return `${k1}=${labels[k1] ?? ""},${k0}=${labels[k0] ?? ""}`;
  }
  if (len === 3) {
    let k0 = keys[0], k1 = keys[1], k2 = keys[2];
    if (k0 > k1) {
      const t = k0;
      k0 = k1;
      k1 = t;
    }
    if (k1 > k2) {
      const t = k1;
      k1 = k2;
      k2 = t;
    }
    if (k0 > k1) {
      const t = k0;
      k0 = k1;
      k1 = t;
    }
    return `${k0}=${labels[k0] ?? ""},${k1}=${labels[k1] ?? ""},${k2}=${labels[k2] ?? ""}`;
  }
  if (len === 4) {
    let k0 = keys[0], k1 = keys[1], k2 = keys[2], k3 = keys[3];
    if (k0 > k1) {
      const t = k0;
      k0 = k1;
      k1 = t;
    }
    if (k2 > k3) {
      const t = k2;
      k2 = k3;
      k3 = t;
    }
    if (k0 > k2) {
      const t = k0;
      k0 = k2;
      k2 = t;
    }
    if (k1 > k3) {
      const t = k1;
      k1 = k3;
      k3 = t;
    }
    if (k1 > k2) {
      const t = k1;
      k1 = k2;
      k2 = t;
    }
    return `${k0}=${labels[k0] ?? ""},${k1}=${labels[k1] ?? ""},${k2}=${labels[k2] ?? ""},${k3}=${labels[k3] ?? ""}`;
  }
  keys.sort();
  let result = "";
  for (let i = 0; i < len; i++) {
    if (i > 0) result += ",";
    const key = keys[i];
    result += key + "=" + (labels[key] ?? "");
  }
  return result;
}
const metricsRegistry = new MetricsRegistry();
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  MetricsRegistry,
  metricsRegistry,
  serializeLabels
});
