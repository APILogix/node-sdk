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
var otlp_log_processor_exports = {};
__export(otlp_log_processor_exports, {
  createOtlpLogPipeline: () => createOtlpLogPipeline
});
module.exports = __toCommonJS(otlp_log_processor_exports);
var import_core = require("@opentelemetry/core");
var import_exporter_logs_otlp_http = require("@opentelemetry/exporter-logs-otlp-http");
var import_resources = require("@opentelemetry/resources");
var import_sdk_logs = require("@opentelemetry/sdk-logs");
var import_config_manager = require("../core/config-manager.js");
var import_entitlement_gate = require("../core/entitlement-gate.js");
var import_runtime_modules = require("../core/runtime-modules.js");
var import_sampling_engine = require("../core/sampling-engine.js");
var import_security_scrubber = require("../processors/security-scrubber.js");
var import_version = require("../constants/version.js");
var import_logger = require("../utils/logger.js");
function createOtlpLogPipeline(options, resourceAttributes) {
  const exporter = new import_exporter_logs_otlp_http.OTLPLogExporter({
    url: options.url,
    ...options.headers ? { headers: { ...options.headers } } : {},
    timeoutMillis: 5e3,
    concurrencyLimit: 2
  });
  const cachedResources = /* @__PURE__ */ new WeakMap();
  const processor = new import_sdk_logs.BatchLogRecordProcessor({
    exporter: {
      export(records, callback) {
        const config = import_config_manager.ConfigManager.getCurrent()?.getConfigOrNull();
        const policy = import_security_scrubber.SecurityScrubber.getInstance();
        if (!config || !policy || config.killswitches.disableSDK || config.killswitches.disableLogs || !config.features.logging || !import_entitlement_gate.EntitlementGate.isAllowed("logging")) {
          callback({ code: import_core.ExportResultCode.SUCCESS });
          return;
        }
        const sampling = import_sampling_engine.SamplingEngine.getInstance();
        const safe = [];
        for (const record of records) {
          const sampleKey = typeof record.attributes["event.id"] === "string" && record.attributes["event.id"] || `${record.severityText ?? "info"}:${typeof record.body === "string" ? record.body : ""}`;
          if (sampling && !sampling.shouldSampleLog(sampleKey).sampled) continue;
          try {
            let cached = cachedResources.get(record.resource);
            if (!cached || cached.config !== config || cached.policy !== policy || cached.revision !== policy.policyRevision) {
              const attrs = policy.scrubValue(record.resource.attributes);
              cached = { config, policy, revision: policy.policyRevision, resource: (0, import_resources.resourceFromAttributes)(attrs) };
              cachedResources.set(record.resource, cached);
            }
            const scrubbedBody = typeof record.body === "string" ? policy.scrubString(record.body) : record.body !== void 0 ? policy.scrubValue(record.body) : void 0;
            const scrubbedAttrs = policy.scrubValue(record.attributes);
            safe.push({
              hrTime: record.hrTime,
              hrTimeObserved: record.hrTimeObserved,
              ...record.spanContext ? { spanContext: record.spanContext } : {},
              ...record.severityText !== void 0 ? { severityText: record.severityText } : {},
              ...record.severityNumber !== void 0 ? { severityNumber: record.severityNumber } : {},
              ...scrubbedBody !== void 0 ? { body: scrubbedBody } : {},
              ...record.eventName !== void 0 ? { eventName: record.eventName } : {},
              resource: cached.resource,
              instrumentationScope: record.instrumentationScope,
              attributes: scrubbedAttrs,
              droppedAttributesCount: record.droppedAttributesCount
            });
          } catch {
          }
        }
        if (safe.length > 0) exporter.export(safe, callback);
        else callback({ code: import_core.ExportResultCode.SUCCESS });
      },
      shutdown: () => exporter.shutdown(),
      forceFlush: () => exporter.forceFlush()
    },
    maxQueueSize: 512,
    maxExportBatchSize: 128,
    scheduledDelayMillis: 1e3,
    exportTimeoutMillis: 5e3
  });
  const provider = new import_sdk_logs.LoggerProvider({
    resource: (0, import_resources.resourceFromAttributes)({ ...resourceAttributes }),
    processors: [processor]
  });
  const logger = provider.getLogger(import_version.SDK_NAME, import_version.SDK_VERSION);
  const pipeline = {
    emit(event) {
      try {
        const policy = import_security_scrubber.SecurityScrubber.getInstance();
        const attributes = {};
        if (event.attributes) Object.assign(attributes, event.attributes);
        if (event.eventId) attributes["event.id"] = event.eventId;
        if (event.logger) attributes["log.logger"] = event.logger;
        if (event.requestId) attributes["http.request.id"] = event.requestId;
        if (event.traceId) attributes["trace.id"] = event.traceId;
        if (event.spanId) attributes["span.id"] = event.spanId;
        if (event.args && event.args.length > 0) {
          attributes["log.args"] = JSON.stringify(policy ? policy.scrubValue(event.args) : event.args);
        }
        const body = policy ? policy.scrubString(event.message) : event.message;
        logger.emit({
          timestamp: event.timestamp,
          severityNumber: event.severityNumber,
          severityText: event.level,
          body,
          attributes
        });
      } catch (error) {
        (0, import_logger.getLogger)().debug("OTLP log discarded during sanitization", { error: String(error) });
      }
    },
    forceFlush: () => provider.forceFlush(),
    async shutdown() {
      try {
        await provider.shutdown();
      } finally {
        if (import_runtime_modules.runtimeModules.otlpLogs === handle) delete import_runtime_modules.runtimeModules.otlpLogs;
      }
    }
  };
  const handle = {
    flush: () => pipeline.forceFlush(),
    shutdown: () => pipeline.shutdown()
  };
  import_runtime_modules.runtimeModules.otlpLogs = handle;
  return pipeline;
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  createOtlpLogPipeline
});
