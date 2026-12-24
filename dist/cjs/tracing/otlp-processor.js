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
var otlp_processor_exports = {};
__export(otlp_processor_exports, {
  createOtlpSpanProcessor: () => createOtlpSpanProcessor
});
module.exports = __toCommonJS(otlp_processor_exports);
var import_core = require("@opentelemetry/core");
var import_resources = require("@opentelemetry/resources");
var import_sdk_trace_base = require("@opentelemetry/sdk-trace-base");
var import_exporter_trace_otlp_http = require("@opentelemetry/exporter-trace-otlp-http");
var import_config_manager = require("../core/config-manager.js");
var import_killswitch_engine = require("../core/killswitch-engine.js");
var import_entitlement_gate = require("../core/entitlement-gate.js");
var import_security_scrubber = require("../processors/security-scrubber.js");
var import_load_shedder = require("../transport/load-shedder.js");
var import_logger = require("../utils/logger.js");
var import_semantic_attributes = require("./semantic-attributes.js");
function createOtlpSpanProcessor(options) {
  const exporter = new import_exporter_trace_otlp_http.OTLPTraceExporter({
    url: options.url,
    ...options.headers ? { headers: { ...options.headers } } : {},
    timeoutMillis: 5e3,
    concurrencyLimit: 2
  });
  const resources = /* @__PURE__ */ new WeakMap();
  const admissions = /* @__PURE__ */ new WeakMap();
  const processor = new import_sdk_trace_base.BatchSpanProcessor({
    export(spans, callback) {
      const config = import_config_manager.ConfigManager.getCurrent()?.getConfigOrNull();
      const policy = import_security_scrubber.SecurityScrubber.getInstance();
      if (!config || !policy || config.killswitches.disableSDK || config.killswitches.disableTracing || !config.features.tracing || !import_entitlement_gate.EntitlementGate.isAllowed("tracing")) {
        callback({ code: import_core.ExportResultCode.SUCCESS });
        return;
      }
      const safe = [];
      for (const span of spans) {
        const admission = admissions.get(span);
        try {
          safe.push(admission?.config === config && admission.policy === policy && admission.revision === policy.policyRevision ? span : sanitizeSpan(span, config, policy));
        } catch {
        }
      }
      if (safe.length) exporter.export(safe, callback);
      else callback({ code: import_core.ExportResultCode.SUCCESS });
    },
    shutdown: () => exporter.shutdown(),
    forceFlush: () => exporter.forceFlush()
  }, { maxQueueSize: 512, maxExportBatchSize: 128, scheduledDelayMillis: 1e3, exportTimeoutMillis: 5e3 });
  function sanitizeSpan(span, config, policy) {
    const identity = span.spanContext();
    let cached = resources.get(span.resource);
    if (!cached || cached.config !== config || cached.policy !== policy || cached.revision !== policy.policyRevision) {
      const attrs = scrubAttributes(span.resource.attributes, config, policy);
      cached = { config, policy, revision: policy.policyRevision, resource: (0, import_resources.resourceFromAttributes)(attrs) };
      resources.set(span.resource, cached);
    }
    return {
      name: scrubText(span.name, policy),
      kind: span.kind,
      spanContext: () => identity,
      ...span.parentSpanContext ? { parentSpanContext: span.parentSpanContext } : {},
      startTime: span.startTime,
      endTime: span.endTime,
      duration: span.duration,
      ended: span.ended,
      status: { code: span.status.code, ...span.status.message ? { message: scrubText(span.status.message, policy) } : {} },
      attributes: scrubAttributes(span.attributes, config, policy),
      events: span.events.length === 0 ? [] : span.events.slice(0, 128).map((event) => ({
        ...event,
        name: scrubText(event.name, policy),
        attributes: event.attributes ? scrubAttributes(event.attributes, config, policy) : {}
      })),
      links: span.links.length === 0 ? [] : span.links.slice(0, 128).map((link) => ({
        ...link,
        attributes: link.attributes ? scrubAttributes(link.attributes, config, policy) : {}
      })),
      resource: cached.resource,
      instrumentationScope: span.instrumentationScope,
      droppedAttributesCount: span.droppedAttributesCount,
      droppedEventsCount: span.droppedEventsCount,
      droppedLinksCount: span.droppedLinksCount
    };
  }
  return {
    onStart(_span, _parentContext) {
    },
    onEnd(span) {
      const identity = span.spanContext();
      if (!(identity.traceFlags & 1) || import_killswitch_engine.KillswitchEngine.getInstance()?.isKilled("disableTracing") || import_killswitch_engine.KillswitchEngine.getInstance()?.isSDKDisabled() || !import_entitlement_gate.EntitlementGate.isAllowed("tracing")) return;
      if (import_load_shedder.loadShedder.shouldShedEarlySpan(identity.traceId, span.status.code === 2)) return;
      const config = import_config_manager.ConfigManager.getCurrent()?.getConfigOrNull();
      const policy = import_security_scrubber.SecurityScrubber.getInstance();
      if (!config || !policy) return;
      try {
        const clean = sanitizeSpan(span, config, policy);
        admissions.set(clean, { config, policy, revision: policy.policyRevision });
        processor.onEnd(clean);
      } catch (error) {
        (0, import_logger.getLogger)().debug("OTLP span discarded during sanitization", { error: String(error) });
      }
    },
    forceFlush: () => processor.forceFlush(),
    shutdown: () => processor.shutdown()
  };
}
function scrubText(value, policy) {
  return policy.scrubString(value);
}
function scrubAttributes(attributes, config, policy) {
  const safe = /* @__PURE__ */ Object.create(null);
  const capture = config.privacy.capture;
  const max = config.limits.maxAttributeLength;
  const maxAttrs = config.limits.maxSpanAttributes;
  const isNullProto = Object.getPrototypeOf(attributes) === null;
  let count = 0;
  for (const key in attributes) {
    if (!isNullProto && !Object.prototype.hasOwnProperty.call(attributes, key)) continue;
    if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
    const input = attributes[key];
    if (input === void 0) continue;
    if (!capture.headers && (key.startsWith("http.request.header.") || key.startsWith("http.response.header."))) continue;
    if (!capture.cookies && (key === "http.request.header.cookie" || key === "http.request.header.set-cookie" || key === "http.response.header.set-cookie")) continue;
    if (!capture.body && (key === "http.request.body" || key === "http.response.body")) continue;
    if (!capture.response && key === "http.response.body") continue;
    if (!capture.query && (key === "url.query" || key === "http.query")) continue;
    if (count >= maxAttrs) break;
    count++;
    let value = input;
    if (policy.isSystemIdKey(key)) {
      if (typeof value === "string" && value.length > max) value = value.slice(0, max);
      else if (typeof value === "object" && value !== null) value = policy.scrubValue(value);
    } else if (policy.isKeySensitive(key)) {
      value = "[Redacted]";
    } else if (typeof value === "string") {
      const bounded = value.length > max ? value.slice(0, max) : value;
      if (key === "url.full" || key === "http.url" || key === "http.target" || key === "url.query" || key === "http.query") {
        const queryOnly = key === "url.query" || key === "http.query";
        if (!capture.query) {
          const q = bounded.indexOf("?");
          value = q >= 0 ? bounded.slice(0, q) : bounded;
        } else {
          const hasLeadingQuestion = queryOnly && bounded.startsWith("?");
          const url = queryOnly ? hasLeadingQuestion ? "/" + bounded : "/?" + bounded : bounded;
          const sanitized = policy.scrubUrlString(url);
          value = queryOnly ? sanitized.slice(hasLeadingQuestion ? 1 : 2) : sanitized;
        }
        value = policy.scrubString(value, max);
      } else {
        value = policy.scrubString(bounded, max);
      }
    } else if (Array.isArray(value)) {
      const limit = Math.min(value.length, 100);
      const out = new Array(limit);
      for (let i = 0; i < limit; i++) {
        const item = value[i];
        out[i] = typeof item === "string" ? policy.scrubString(item, max) : typeof item === "object" && item !== null ? policy.scrubValue(item) : item;
      }
      value = out;
    } else if (typeof value === "object" && value !== null) {
      value = policy.scrubValue(value);
    }
    ;
    safe[key] = value;
    const stable = import_semantic_attributes.LEGACY_TO_STABLE_ATTRIBUTE[key];
    if (stable && count < maxAttrs && attributes[stable] === void 0 && safe[stable] === void 0) {
      ;
      safe[stable] = value;
      count++;
    }
  }
  return safe;
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  createOtlpSpanProcessor
});
