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
var otel_adapter_exports = {};
__export(otel_adapter_exports, {
  OtelMetricsManager: () => OtelMetricsManager,
  otelMetrics: () => otelMetrics
});
module.exports = __toCommonJS(otel_adapter_exports);
var import_node_module = require("node:module");
var import_resources = require("@opentelemetry/resources");
var import_semantic_conventions = require("@opentelemetry/semantic-conventions");
var import_api = require("@opentelemetry/api");
var import_core = require("@opentelemetry/core");
var import_runtime_modules = require("../core/runtime-modules.js");
var import_registry = require("./registry.js");
var import_logger = require("../utils/logger.js");
var import_version = require("../constants/version.js");
var import_node_os = __toESM(require("node:os"), 1);
const import_meta = { url: pathToFileURL(__filename).href };
const METER_PROVIDER_SYMBOL = /* @__PURE__ */ Symbol.for("lynktrace.otel.meter-provider");
const METER_PROVIDER_SYMBOL_LEGACY = /* @__PURE__ */ Symbol.for("pulse-sdk.otel.meter-provider");
class OtelMetricsManager {
  provider = null;
  meter = null;
  reader = null;
  initialized = false;
  flushTimer = null;
  flushIntervalMs;
  histograms = /* @__PURE__ */ new Map();
  counters = /* @__PURE__ */ new Map();
  upDownCounters = /* @__PURE__ */ new Map();
  gauges = /* @__PURE__ */ new Map();
  ownsProvider = false;
  stopping = null;
  constructor(options = {}) {
    this.flushIntervalMs = options.flushIntervalMs ?? 1e4;
  }
  /**
   * Initialize the OTel MeterProvider with exponential histogram aggregation.
   * Called during SDK init when `enableMetrics: true`.
   */
  init(config, options = {}, customResources) {
    if (this.initialized) return;
    const logger = (0, import_logger.getLogger)();
    try {
      const globalState = globalThis;
      if (globalState[METER_PROVIDER_SYMBOL] || globalState[METER_PROVIDER_SYMBOL_LEGACY]) {
        this.meter = import_api.metrics.getMeter(import_version.SDK_NAME, import_version.SDK_VERSION);
        this.initialized = true;
        this.ownsProvider = false;
        logger.debug("OpenTelemetry meter provider already registered by APM telemetry; reusing global provider");
        return;
      }
      const load = (0, import_node_module.createRequire)(import_meta.url);
      const { MeterProvider, AggregationType, InstrumentType } = load("@opentelemetry/sdk-metrics");
      const { LynkTraceMetricReader } = load("./pulse-metric-reader.js");
      const maxBuckets = options.maxHistogramBuckets ?? 160;
      const percentiles = options.percentiles ?? [50, 75, 90, 95, 99];
      const cardinalityLimit = options.cardinalityLimit ?? 2e3;
      const resource = (0, import_resources.resourceFromAttributes)({
        [import_semantic_conventions.ATTR_SERVICE_NAME]: config.service,
        [import_semantic_conventions.ATTR_SERVICE_VERSION]: config.release,
        [import_semantic_conventions.ATTR_DEPLOYMENT_ENVIRONMENT_NAME]: config.environment,
        "host.name": import_node_os.default.hostname(),
        "host.arch": import_node_os.default.arch(),
        "os.type": import_node_os.default.type(),
        "os.version": import_node_os.default.release(),
        "process.pid": process.pid,
        "process.runtime.name": "node",
        "process.runtime.version": process.version,
        "telemetry.sdk.name": import_version.SDK_NAME,
        "telemetry.sdk.version": import_version.SDK_VERSION,
        "telemetry.sdk.language": "nodejs",
        ...customResources ?? {}
      });
      const reader = options.otlp ? load("./otlp-metric-reader.js").createOtlpMetricReader(options.otlp) : this.reader = new LynkTraceMetricReader({ percentiles, omitResource: true });
      const meterProviderOptions = {
        resource,
        readers: [reader],
        views: [
          {
            instrumentType: InstrumentType.HISTOGRAM,
            aggregationCardinalityLimit: cardinalityLimit,
            aggregation: { type: AggregationType.EXPONENTIAL_HISTOGRAM, options: { maxSize: maxBuckets } }
          },
          ...[
            InstrumentType.COUNTER,
            InstrumentType.UP_DOWN_COUNTER,
            InstrumentType.GAUGE,
            InstrumentType.OBSERVABLE_COUNTER,
            InstrumentType.OBSERVABLE_UP_DOWN_COUNTER,
            InstrumentType.OBSERVABLE_GAUGE
          ].map((instrumentType) => ({
            instrumentType,
            aggregationCardinalityLimit: cardinalityLimit
          }))
        ]
      };
      this.provider = new MeterProvider(meterProviderOptions);
      this.meter = this.provider.getMeter(import_version.SDK_NAME, import_version.SDK_VERSION);
      import_api.metrics.setGlobalMeterProvider(this.provider);
      globalState[METER_PROVIDER_SYMBOL] = true;
      globalState[METER_PROVIDER_SYMBOL_LEGACY] = true;
      this.ownsProvider = true;
      if (this.reader) this.flushTimer = setInterval(() => {
        import_api.context.with((0, import_core.suppressTracing)(import_api.context.active()), () => {
          void this.flush();
        });
      }, this.flushIntervalMs);
      this.flushTimer?.unref();
      this.initialized = true;
      logger.debug("OpenTelemetry metrics initialized", {
        service: config.service,
        environment: config.environment,
        maxHistogramBuckets: maxBuckets,
        percentiles,
        cardinalityLimit
      });
    } catch (err) {
      logger.error("Failed to initialize OpenTelemetry metrics", { error: err });
    }
  }
  /**
   * Record a histogram value using OTel exponential histogram.
   * O(1) per record — no raw value storage, no sorting.
   */
  recordHistogram(name, value, labels = {}, unit) {
    if (!this.initialized || !this.meter) return;
    try {
      let histogram = this.histograms.get(name);
      if (!histogram) {
        histogram = this.meter.createHistogram(name, {
          description: `Histogram for ${name}`,
          unit: unit || "ms"
        });
        this.histograms.set(name, histogram);
      }
      histogram.record(value, labels);
    } catch (err) {
      (0, import_logger.getLogger)().warn("Failed to record OTel histogram", { name, value, error: err });
    }
  }
  /**
   * Increment a counter using OTel.
   */
  incrementCounter(name, value, labels = {}, unit) {
    if (!this.initialized || !this.meter) return;
    try {
      let counter = this.counters.get(name);
      if (!counter) {
        counter = this.meter.createCounter(name, {
          description: `Counter for ${name}`,
          unit: unit || "1"
        });
        this.counters.set(name, counter);
      }
      counter.add(value, labels);
    } catch (err) {
      (0, import_logger.getLogger)().warn("Failed to record OTel counter", { name, value, error: err });
    }
  }
  /**
   * Record an up-down counter value using OTel.
   */
  addUpDownCounter(name, value, labels = {}, unit) {
    if (!this.initialized || !this.meter) return;
    try {
      let upDownCounter = this.upDownCounters.get(name);
      if (!upDownCounter) {
        upDownCounter = this.meter.createUpDownCounter(name, {
          description: `UpDownCounter for ${name}`,
          unit: unit || "1"
        });
        this.upDownCounters.set(name, upDownCounter);
      }
      upDownCounter.add(value, labels);
    } catch (err) {
      (0, import_logger.getLogger)().warn("Failed to record OTel upDownCounter", { name, value, error: err });
    }
  }
  /**
   * Set a gauge value using OTel.
   */
  setGauge(name, value, labels = {}, unit) {
    if (!this.initialized || !this.meter) return;
    try {
      let gauge = this.gauges.get(name);
      if (!gauge) {
        gauge = this.meter.createGauge(name, {
          description: `Gauge for ${name}`,
          unit: unit || "1"
        });
        this.gauges.set(name, gauge);
      }
      gauge.record(value, labels);
    } catch (err) {
      (0, import_logger.getLogger)().warn("Failed to record OTel gauge", { name, value, error: err });
    }
  }
  /**
   * Force-flush all pending metrics through the event pipeline.
   */
  async flush(internalTelemetry = false) {
    if (this.stopping) return;
    try {
      if (this.reader) await this.reader.collectAndExport(internalTelemetry);
      else await this.provider?.forceFlush();
    } catch (err) {
      (0, import_logger.getLogger)().error("Failed to flush OTel metrics", { error: err });
    }
  }
  /**
   * Shut down the OTel metrics provider.
   */
  shutdown() {
    if (this.stopping) return this.stopping;
    if (!this.initialized && !this.provider && !this.flushTimer) return Promise.resolve();
    this.stopping = Promise.resolve().then(() => this.stopProvider()).finally(() => {
      this.stopping = null;
    });
    return this.stopping;
  }
  async stopProvider() {
    const logger = (0, import_logger.getLogger)();
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
    try {
      if (this.ownsProvider && this.provider) await this.provider.shutdown();
    } catch (err) {
      logger.error("Failed to shut down OpenTelemetry metrics", { error: err });
    } finally {
      if (this.ownsProvider && this.provider) {
        if (import_api.metrics.getMeterProvider() === this.provider) import_api.metrics.disable();
        const g = globalThis;
        delete g[METER_PROVIDER_SYMBOL];
        delete g[METER_PROVIDER_SYMBOL_LEGACY];
      }
      this.initialized = false;
      this.provider = null;
      this.meter = null;
      this.reader = null;
      this.histograms.clear();
      this.counters.clear();
      this.upDownCounters.clear();
      this.gauges.clear();
      this.ownsProvider = false;
      logger.debug("OpenTelemetry metrics shut down");
    }
  }
  getStats() {
    return {
      initialized: this.initialized,
      histogramCount: this.histograms.size,
      counterCount: this.counters.size,
      upDownCounterCount: this.upDownCounters.size,
      gaugeCount: this.gauges.size,
      readerStats: this.reader?.getStats()
    };
  }
  isInitialized() {
    return this.initialized;
  }
}
const otelMetrics = new OtelMetricsManager();
(0, import_registry.registerOtelMetricsAdapter)(otelMetrics);
import_runtime_modules.runtimeModules.otelMetrics = { shutdown: () => otelMetrics.shutdown() };
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  OtelMetricsManager,
  otelMetrics
});
