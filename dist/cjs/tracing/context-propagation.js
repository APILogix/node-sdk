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
var context_propagation_exports = {};
__export(context_propagation_exports, {
  TRACE_HEADERS: () => TRACE_HEADERS,
  extractTraceContext: () => extractTraceContext,
  headerGetter: () => headerGetter,
  headerSetter: () => headerSetter,
  injectTraceContext: () => injectTraceContext,
  isValidTraceContextIds: () => isValidTraceContextIds
});
module.exports = __toCommonJS(context_propagation_exports);
var import_api = require("@opentelemetry/api");
var import_core = require("@opentelemetry/core");
var import_logger = require("../utils/logger.js");
var import_config_manager = require("../core/config-manager.js");
var import_internal_defaults = require("../constants/internal-defaults.js");
var import_client = require("../core/client.js");
const TRACEPARENT_HEADER = "traceparent";
const TRACESTATE_HEADER = "tracestate";
const LYNKTRACE_TRACE_ID_HEADER = "x-lynktrace-trace-id";
const LYNKTRACE_SPAN_ID_HEADER = "x-lynktrace-span-id";
const LYNKTRACE_SAMPLED_HEADER = "x-lynktrace-sampled";
const PULSE_TRACE_ID_HEADER = "x-pulse-trace-id";
const PULSE_SPAN_ID_HEADER = "x-pulse-span-id";
const PULSE_SAMPLED_HEADER = "x-pulse-sampled";
const KNOWN_THIRD_PARTY_DOMAINS = [
  "stripe.com",
  "amazonaws.com",
  "github.com",
  "twilio.com",
  "slack.com",
  "sentry.io",
  "datadoghq.com",
  "google.com",
  "googleapis.com",
  "paypal.com"
];
function isThirdPartyHostname(hostname) {
  const lower = hostname.toLowerCase();
  return KNOWN_THIRD_PARTY_DOMAINS.some((domain) => lower === domain || lower.endsWith("." + domain));
}
function shouldInjectCustomHeaders(targetUrl) {
  const propagationTargets = import_client.client.options?.propagationTargets;
  if (targetUrl) {
    const urlString = typeof targetUrl === "string" ? targetUrl : targetUrl.toString();
    let parsed = null;
    try {
      parsed = typeof targetUrl === "string" ? new URL(targetUrl) : targetUrl;
    } catch {
    }
    if (parsed && isThirdPartyHostname(parsed.hostname)) {
      return false;
    }
    if (propagationTargets && propagationTargets.length > 0) {
      return propagationTargets.some((target) => {
        if (typeof target === "string") {
          return urlString.includes(target) || parsed?.hostname && parsed.hostname === target;
        }
        if (target instanceof RegExp) {
          return target.test(urlString);
        }
        return false;
      });
    }
    if (parsed) {
      const host = parsed.hostname.toLowerCase();
      const isInternal = host === "localhost" || host === "127.0.0.1" || host === "::1" || host.startsWith("10.") || host.startsWith("192.168.") || /^172\.(1[6-9]|2[0-9]|3[0-1])\./.test(host);
      return isInternal;
    }
  }
  return !propagationTargets || propagationTargets.length === 0;
}
const fallbackW3CPropagator = new import_core.W3CTraceContextPropagator();
const headerGetter = {
  keys(carrier) {
    if (!carrier || typeof carrier !== "object") return [];
    return Object.keys(carrier);
  },
  get(carrier, key) {
    if (!carrier || typeof carrier !== "object") return void 0;
    if (key in carrier) {
      const value = carrier[key];
      return Array.isArray(value) ? value[0] : value;
    }
    const lowerKey = key.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(carrier, lowerKey)) {
      const value = carrier[lowerKey];
      return Array.isArray(value) ? value[0] : value;
    }
    for (const k of Object.keys(carrier)) {
      if (k.toLowerCase() === lowerKey) {
        const value = carrier[k];
        return Array.isArray(value) ? value[0] : value;
      }
    }
    return void 0;
  }
};
function isHexAscii(value, expectedLen) {
  if (typeof value !== "string" || value.length !== expectedLen) return false;
  let nonZero = false;
  for (let i = 0; i < expectedLen; i++) {
    const c = value.charCodeAt(i);
    if (!(c >= 48 && c <= 57 || c >= 65 && c <= 70 || c >= 97 && c <= 102)) return false;
    if (c !== 48) nonZero = true;
  }
  return nonZero;
}
function isValidTraceContextIds(value) {
  return isHexAscii(value.traceId, 32) && isHexAscii(value.spanId, 16);
}
const headerSetter = {
  set(carrier, key, value) {
    if (!carrier || typeof carrier !== "object") return;
    carrier[key] = value;
  }
};
function extractTraceContext(headers) {
  if (!headers || typeof headers !== "object") {
    return import_api.context.active();
  }
  const logger = (0, import_logger.getLogger)();
  try {
    const current = import_api.context.active();
    let extracted = import_api.propagation.extract(current, headers, headerGetter);
    let spanContext = import_api.trace.getSpanContext(extracted);
    let valid = spanContext !== void 0 && isValidTraceContextIds(spanContext);
    if (!valid) {
      const direct = fallbackW3CPropagator.extract(current, headers, headerGetter);
      const directSpanContext = import_api.trace.getSpanContext(direct);
      if (directSpanContext && isValidTraceContextIds(directSpanContext)) {
        extracted = direct;
        spanContext = directSpanContext;
        valid = true;
      }
    }
    if (!valid) {
      const traceIdCandidate = headerGetter.get(headers, LYNKTRACE_TRACE_ID_HEADER) ?? headerGetter.get(headers, PULSE_TRACE_ID_HEADER);
      const spanIdCandidate = headerGetter.get(headers, LYNKTRACE_SPAN_ID_HEADER) ?? headerGetter.get(headers, PULSE_SPAN_ID_HEADER);
      if (typeof traceIdCandidate === "string" && typeof spanIdCandidate === "string" && isHexAscii(traceIdCandidate, 32) && isHexAscii(spanIdCandidate, 16)) {
        const sampledCandidate = headerGetter.get(headers, LYNKTRACE_SAMPLED_HEADER) ?? headerGetter.get(headers, PULSE_SAMPLED_HEADER);
        const traceFlags = sampledCandidate === "1" || sampledCandidate === "true" ? 1 : 0;
        const customSpanContext = {
          traceId: traceIdCandidate.toLowerCase(),
          spanId: spanIdCandidate.toLowerCase(),
          traceFlags,
          isRemote: true
        };
        extracted = import_api.trace.setSpanContext(extracted, customSpanContext);
        spanContext = customSpanContext;
      }
    }
    if (spanContext) {
      logger.debug("Trace context extracted from headers", {
        traceId: spanContext.traceId,
        spanId: spanContext.spanId,
        sampled: (spanContext.traceFlags & 1) === 1
      });
    }
    return extracted;
  } catch (err) {
    logger.warn("Failed to extract trace context from headers", { error: err });
    return import_api.context.active();
  }
}
function injectTraceContext(headers, ctx, targetUrl) {
  if (!headers || typeof headers !== "object") return;
  const logger = (0, import_logger.getLogger)();
  try {
    const activeCtx = ctx ?? import_api.context.active();
    const shouldInjectW3C = import_internal_defaults.TRACING_DEFAULTS.propagation.w3c;
    if (shouldInjectW3C) {
      import_api.propagation.inject(activeCtx, headers, headerSetter);
      if (!headers[TRACEPARENT_HEADER]) {
        fallbackW3CPropagator.inject(activeCtx, headers, headerSetter);
      }
    }
    if (shouldInjectCustomHeaders(targetUrl)) {
      const spanContext = import_api.trace.getSpanContext(activeCtx);
      if (spanContext && import_api.trace.isSpanContextValid(spanContext)) {
        headers[LYNKTRACE_TRACE_ID_HEADER] = spanContext.traceId;
        headers[LYNKTRACE_SPAN_ID_HEADER] = spanContext.spanId;
        headers[LYNKTRACE_SAMPLED_HEADER] = (spanContext.traceFlags & 1) === 1 ? "1" : "0";
        headers[PULSE_TRACE_ID_HEADER] = spanContext.traceId;
        headers[PULSE_SPAN_ID_HEADER] = spanContext.spanId;
        headers[PULSE_SAMPLED_HEADER] = (spanContext.traceFlags & 1) === 1 ? "1" : "0";
        logger.debug("Trace context injected into headers", {
          traceId: spanContext.traceId,
          spanId: spanContext.spanId
        });
      }
    }
  } catch (err) {
    logger.warn("Failed to inject trace context into headers", { error: err });
  }
}
const TRACE_HEADERS = {
  TRACEPARENT: TRACEPARENT_HEADER,
  TRACESTATE: TRACESTATE_HEADER,
  LYNKTRACE_TRACE_ID: LYNKTRACE_TRACE_ID_HEADER,
  LYNKTRACE_SPAN_ID: LYNKTRACE_SPAN_ID_HEADER,
  LYNKTRACE_SAMPLED: LYNKTRACE_SAMPLED_HEADER,
  PULSE_TRACE_ID: PULSE_TRACE_ID_HEADER,
  PULSE_SPAN_ID: PULSE_SPAN_ID_HEADER,
  PULSE_SAMPLED: PULSE_SAMPLED_HEADER
};
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  TRACE_HEADERS,
  extractTraceContext,
  headerGetter,
  headerSetter,
  injectTraceContext,
  isValidTraceContextIds
});
