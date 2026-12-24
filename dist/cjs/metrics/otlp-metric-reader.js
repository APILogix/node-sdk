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
var otlp_metric_reader_exports = {};
__export(otlp_metric_reader_exports, {
  createOtlpMetricReader: () => createOtlpMetricReader
});
module.exports = __toCommonJS(otlp_metric_reader_exports);
var import_core = require("@opentelemetry/core");
var import_exporter_metrics_otlp_http = require("@opentelemetry/exporter-metrics-otlp-http");
var import_resources = require("@opentelemetry/resources");
var import_sdk_metrics = require("@opentelemetry/sdk-metrics");
var import_config_manager = require("../core/config-manager.js");
var import_entitlement_gate = require("../core/entitlement-gate.js");
var import_sampling_engine = require("../core/sampling-engine.js");
var import_security_scrubber = require("../processors/security-scrubber.js");
var import_semantic_attributes = require("../tracing/semantic-attributes.js");
function createOtlpMetricReader(options) {
  const exporter = new import_exporter_metrics_otlp_http.OTLPMetricExporter({
    url: options.url,
    ...options.headers ? { headers: { ...options.headers } } : {},
    timeoutMillis: 5e3
  });
  return new import_sdk_metrics.PeriodicExportingMetricReader({
    exportIntervalMillis: 1e4,
    exportTimeoutMillis: 5e3,
    exporter: {
      selectAggregationTemporality: (type) => exporter.selectAggregationTemporality(type),
      selectAggregation: (type) => exporter.selectAggregation(type),
      forceFlush: () => exporter.forceFlush(),
      shutdown: () => exporter.shutdown(),
      export(data, callback) {
        const config = import_config_manager.ConfigManager.getCurrent()?.getConfigOrNull();
        const policy = import_security_scrubber.SecurityScrubber.getInstance();
        if (!config || !policy || !config.features.metrics || config.killswitches.disableSDK || config.killswitches.disableMetrics || !import_entitlement_gate.EntitlementGate.isAllowed("metrics")) {
          callback({ code: import_core.ExportResultCode.SUCCESS });
          return;
        }
        const sampling = import_sampling_engine.SamplingEngine.getInstance();
        const scrub = (values) => {
          const scrubbed = policy.scrubValue(values);
          for (const key in scrubbed) {
            const stable = import_semantic_attributes.LEGACY_TO_STABLE_ATTRIBUTE[key];
            if (stable && scrubbed[stable] === void 0) scrubbed[stable] = scrubbed[key];
          }
          return scrubbed;
        };
        const scopeMetrics = data.scopeMetrics.flatMap(({ scope, metrics }) => {
          const allowed = metrics.filter((metric) => sampling?.shouldSampleMetric(metric.descriptor.name).sampled ?? false).map((metric) => ({ ...metric, dataPoints: metric.dataPoints.map((point) => ({
            ...point,
            attributes: scrub(point.attributes)
          })) }));
          return allowed.length ? [{ scope, metrics: allowed }] : [];
        });
        if (!scopeMetrics.length) {
          callback({ code: import_core.ExportResultCode.SUCCESS });
          return;
        }
        exporter.export({ resource: (0, import_resources.resourceFromAttributes)(scrub(data.resource.attributes)), scopeMetrics }, callback);
      }
    }
  });
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  createOtlpMetricReader
});
