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
var captureMetric_exports = {};
__export(captureMetric_exports, {
  addUpDownCounter: () => addUpDownCounter,
  captureMetric: () => captureMetric,
  incrementCounter: () => incrementCounter,
  recordHistogram: () => recordHistogram,
  setGauge: () => setGauge
});
module.exports = __toCommonJS(captureMetric_exports);
var import_captureEvent = require("./captureEvent.js");
var import_logger = require("../utils/logger.js");
var import_time = require("../utils/time.js");
var import_registry = require("../metrics/registry.js");
var import_killswitch_engine = require("../core/killswitch-engine.js");
var import_entitlement_gate = require("../core/entitlement-gate.js");
function captureMetric(name, value, type = "gauge", options) {
  const logger = (0, import_logger.getLogger)();
  try {
    if (!admitMetric(name, options?.tags)) return;
    const labels = options?.tags ?? {};
    const unit = options?.unit;
    if (type === "histogram") {
      import_registry.metricsRegistry.recordHistogram(name, value, { labels, unit });
      return;
    }
    if (type === "counter") {
      import_registry.metricsRegistry.incrementCounter(name, value, { labels, unit });
      return;
    }
    if (type === "gauge") {
      import_registry.metricsRegistry.setGauge(name, value, { labels, unit });
      return;
    }
    const event = {
      type: "metric",
      metricName: name,
      metricType: type,
      value,
      unit: options?.unit,
      tags: options?.tags,
      timestamp: (0, import_time.epochMs)()
    };
    (0, import_captureEvent.captureEvent)(event);
  } catch (err) {
    logger.error("captureMetric failed", { error: err, metricName: name });
  }
}
function admitMetric(_name, _tags) {
  if (!import_entitlement_gate.EntitlementGate.isAllowed("customMetrics")) return false;
  return !import_killswitch_engine.KillswitchEngine.getInstance()?.isKilled("disableMetrics");
}
function incrementCounter(name, value = 1, tags, unit) {
  try {
    if (!admitMetric(name, tags)) return;
    import_registry.metricsRegistry.incrementCounter(name, value, { labels: tags ?? {}, unit });
  } catch (err) {
    (0, import_logger.getLogger)().warn("incrementCounter failed", { error: err, metricName: name });
  }
}
function setGauge(name, value, tags, unit) {
  try {
    if (!admitMetric(name, tags)) return;
    import_registry.metricsRegistry.setGauge(name, value, { labels: tags ?? {}, unit });
  } catch (err) {
    (0, import_logger.getLogger)().warn("setGauge failed", { error: err, metricName: name });
  }
}
function recordHistogram(name, value, tags, unit) {
  try {
    if (!admitMetric(name, tags)) return;
    import_registry.metricsRegistry.recordHistogram(name, value, { labels: tags ?? {}, unit });
  } catch (err) {
    (0, import_logger.getLogger)().warn("recordHistogram failed", { error: err, metricName: name });
  }
}
function addUpDownCounter(name, value, tags, unit) {
  try {
    if (!admitMetric(name, tags)) return;
    import_registry.metricsRegistry.addUpDownCounter(name, value, { labels: tags ?? {}, unit });
  } catch (err) {
    (0, import_logger.getLogger)().warn("addUpDownCounter failed", { error: err, metricName: name });
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  addUpDownCounter,
  captureMetric,
  incrementCounter,
  recordHistogram,
  setGauge
});
