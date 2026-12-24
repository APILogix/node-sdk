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
var request_capture_utils_exports = {};
__export(request_capture_utils_exports, {
  captureBodySnapshot: () => captureBodySnapshot,
  evaluateCaptureGate: () => evaluateCaptureGate,
  headerString: () => headerString,
  matchesIgnoredPath: () => matchesIgnoredPath,
  resolveClientIp: () => resolveClientIp,
  resolveTraceIdForSampling: () => resolveTraceIdForSampling,
  scrubHeaders: () => scrubHeaders,
  scrubQuery: () => scrubQuery
});
module.exports = __toCommonJS(request_capture_utils_exports);
var import_api = require("@opentelemetry/api");
var import_config_manager = require("../core/config-manager.js");
var import_feature_controller = require("../core/feature-controller.js");
var import_killswitch_engine = require("../core/killswitch-engine.js");
var import_sampling_engine = require("../core/sampling-engine.js");
var import_entitlement_gate = require("../core/entitlement-gate.js");
var import_security_scrubber = require("../processors/security-scrubber.js");
var import_context_propagation = require("../tracing/context-propagation.js");
var import_hash = require("../utils/hash.js");
var import_logger = require("../utils/logger.js");
var import_safe_json = require("../utils/safe-json.js");
const MAX_BODY_INSPECT_BYTES = 64 * 1024;
function resolveTraceIdForSampling(headers, activeSpan) {
  const spanCtx = activeSpan?.spanContext?.();
  if (spanCtx && (0, import_context_propagation.isValidTraceContextIds)(spanCtx)) return spanCtx.traceId;
  try {
    const extracted = (0, import_context_propagation.extractTraceContext)(headers);
    const extCtx = extracted ? import_api.trace.getSpanContext(extracted) : void 0;
    if (extCtx && (0, import_context_propagation.isValidTraceContextIds)(extCtx)) return extCtx.traceId;
  } catch {
  }
  return void 0;
}
function evaluateCaptureGate(input) {
  const method = (input.method || "").toUpperCase();
  if (!input.ignorePathChecked && matchesIgnoredPath(input.path, input.localIgnorePaths)) {
    return denied("local_ignore_path");
  }
  if (input.localIgnoreMethods && input.localIgnoreMethods.some((m) => m.toUpperCase() === method)) {
    return denied("local_ignore_method");
  }
  const killswitch = import_killswitch_engine.KillswitchEngine.getInstance();
  if (killswitch?.isSDKDisabled()) {
    return denied("sdk_disabled");
  }
  if (killswitch?.isKilled("disableTracing")) {
    return denied("tracing_disabled");
  }
  if (!import_entitlement_gate.EntitlementGate.isAllowed("requestCapture")) {
    return denied("request_capture_not_entitled");
  }
  const featureCtrl = import_feature_controller.FeatureController.getInstance();
  if (featureCtrl) {
    if (!featureCtrl.isEnabled("requestCapture")) return denied("request_capture_feature_off");
    if (!featureCtrl.isEnabled("tracing")) return denied("tracing_feature_off");
  }
  let privacy;
  try {
    privacy = import_config_manager.ConfigManager.getInstance().getConfig().privacy;
  } catch {
    return denied("config_unavailable");
  }
  const samplingEngine = import_sampling_engine.SamplingEngine.getInstance();
  let sampledRate = 1;
  if (samplingEngine && input.sampleKey !== void 0) {
    const rate = samplingEngine.getRequestSampleRate(input.path);
    if (rate <= 0) return denied("sampling_always_drop");
    if (rate >= 1 && !samplingEngine.isAdaptive()) {
      sampledRate = 1;
    } else {
      const sampleKey = typeof input.sampleKey === "function" ? input.sampleKey() : input.sampleKey;
      if (sampleKey) {
        const decision = samplingEngine.shouldSampleRequest(sampleKey, input.path);
        sampledRate = decision.rate;
        if (!decision.sampled) return denied(`sampling_${decision.reason}`);
      }
    }
  }
  return {
    capture: true,
    allowHeaders: privacy.capture.headers,
    allowQuery: privacy.capture.query,
    allowBody: privacy.capture.body,
    allowResponse: privacy.capture.response,
    allowCookies: privacy.capture.cookies,
    maskIp: privacy.piiDetection.maskIPs,
    sampledRate
  };
}
function scrubHeaders(headers) {
  if (!headers) return void 0;
  const scrubber = import_security_scrubber.SecurityScrubber.getInstance();
  if (!scrubber) return void 0;
  try {
    const wrapped = scrubber.scrub({ type: "request", headers });
    return wrapped.headers;
  } catch (error) {
    (0, import_logger.getLogger)().debug("SecurityScrubber.scrub(headers) failed; omitting headers", { error });
    return void 0;
  }
}
function scrubQuery(query) {
  if (!query || typeof query !== "object" || Array.isArray(query)) return void 0;
  const scrubber = import_security_scrubber.SecurityScrubber.getInstance();
  if (!scrubber) return void 0;
  try {
    const wrapped = scrubber.scrub({ type: "request", query });
    return wrapped.query;
  } catch (error) {
    (0, import_logger.getLogger)().debug("SecurityScrubber.scrub(query) failed; omitting query", { error });
    return void 0;
  }
}
function estimateJsonBytesBounded(value, maxBytes) {
  let bytes = 0;
  const stack = [value];
  const seen = /* @__PURE__ */ new WeakSet();
  while (stack.length > 0) {
    const curr = stack.pop();
    if (curr === null || curr === void 0) {
      bytes += 4;
    } else if (typeof curr === "string") {
      bytes += curr.length + 2;
    } else if (typeof curr === "number" || typeof curr === "boolean") {
      bytes += 8;
    } else if (curr instanceof Uint8Array) {
      bytes += curr.byteLength;
    } else if (typeof curr === "object") {
      if (seen.has(curr)) {
        bytes += 12;
        continue;
      }
      seen.add(curr);
      if (Array.isArray(curr)) {
        bytes += 2 + curr.length;
        for (let i = 0; i < curr.length; i++) stack.push(curr[i]);
      } else {
        bytes += 2;
        for (const [k, v] of Object.entries(curr)) {
          bytes += k.length + 4;
          if (bytes > maxBytes) return { size: bytes, exceeded: true };
          stack.push(v);
        }
      }
    }
    if (bytes > maxBytes) return { size: bytes, exceeded: true };
  }
  return { size: bytes, exceeded: false };
}
function captureBodySnapshot(rawBody, allowBody) {
  if (!allowBody) {
    const cheapSize = rawBody != null && typeof rawBody === "object" && !(rawBody instanceof Uint8Array) ? void 0 : computeBodySize(rawBody);
    return { bodySize: cheapSize, body: void 0 };
  }
  if (rawBody == null) return { bodySize: 0, body: void 0 };
  if (typeof rawBody !== "object" || Array.isArray(rawBody)) {
    return { bodySize: computeBodySize(rawBody), body: void 0 };
  }
  const estimate = estimateJsonBytesBounded(rawBody, MAX_BODY_INSPECT_BYTES);
  if (estimate.exceeded) {
    return { bodySize: estimate.size, body: { __truncated: true } };
  }
  const size = computeBodySize(rawBody);
  const scrubber = import_security_scrubber.SecurityScrubber.getInstance();
  if (!scrubber) return { bodySize: size, body: void 0 };
  try {
    const wrapped = scrubber.scrub({ type: "request", body: rawBody });
    return { bodySize: size, body: wrapped.body };
  } catch (error) {
    (0, import_logger.getLogger)().debug("SecurityScrubber.scrub(body) failed; omitting body", { error });
    return { bodySize: size, body: void 0 };
  }
}
function headerString(value) {
  if (Array.isArray(value)) return value[0];
  if (typeof value === "string") return value;
  return void 0;
}
const IP_HASH_CACHE_MAX = 1024;
const ipHashCache = /* @__PURE__ */ new Map();
function resolveClientIp(headers, socketRemoteAddress, trustedProxies, maskIp, preferredIp) {
  const rawIp = preferredIp ?? resolveRawClientIp(headers, socketRemoteAddress, trustedProxies);
  if (!rawIp) return void 0;
  if (maskIp ?? true) {
    const cached = ipHashCache.get(rawIp);
    if (cached !== void 0) return cached;
    const hashed = (0, import_hash.sha256)(rawIp).slice(0, 16);
    if (ipHashCache.size >= IP_HASH_CACHE_MAX) {
      const oldest = ipHashCache.keys().next().value;
      if (oldest !== void 0) ipHashCache.delete(oldest);
    }
    ipHashCache.set(rawIp, hashed);
    return hashed;
  }
  return rawIp;
}
function resolveRawClientIp(headers, socketRemoteAddress, trustedProxies) {
  if (!headers || typeof headers !== "object") return socketRemoteAddress;
  if (socketRemoteAddress && isTrustedProxy(socketRemoteAddress, trustedProxies)) {
    const xff = headerString(headers["x-forwarded-for"] ?? headers["X-Forwarded-For"]);
    if (xff) {
      const first = xff.split(",")[0]?.trim();
      if (first) return first;
    }
    const real = headerString(headers["x-real-ip"] ?? headers["X-Real-IP"]);
    if (real) return real;
  }
  return socketRemoteAddress;
}
function isTrustedProxy(socketRemoteAddress, trustedProxies) {
  if (!trustedProxies || trustedProxies.length === 0) return false;
  const normalized = socketRemoteAddress.startsWith("::ffff:") ? socketRemoteAddress.slice("::ffff:".length) : socketRemoteAddress;
  return trustedProxies.some((proxy) => {
    if (proxy === "*") return true;
    const entry = proxy.startsWith("::ffff:") ? proxy.slice("::ffff:".length) : proxy;
    return entry === normalized || proxy === socketRemoteAddress;
  });
}
function matchesIgnoredPath(path, patterns) {
  if (!patterns || patterns.length === 0) return false;
  return patterns.some((p) => typeof p === "string" ? path.startsWith(p) : p.test(path));
}
const DENIED_CACHE = /* @__PURE__ */ new Map();
function denied(reason) {
  let cached = DENIED_CACHE.get(reason);
  if (!cached) {
    cached = Object.freeze({
      capture: false,
      reason,
      allowHeaders: false,
      allowQuery: false,
      allowBody: false,
      allowResponse: false,
      allowCookies: false,
      maskIp: true,
      sampledRate: 0
    });
    if (DENIED_CACHE.size < 64) DENIED_CACHE.set(reason, cached);
  }
  return cached;
}
function computeBodySize(rawBody) {
  if (rawBody == null) return 0;
  if (typeof rawBody === "string") return Buffer.byteLength(rawBody);
  if (typeof rawBody === "number" || typeof rawBody === "boolean" || typeof rawBody === "bigint") {
    return Buffer.byteLength(String(rawBody));
  }
  if (rawBody instanceof Uint8Array) return rawBody.byteLength;
  if (typeof rawBody === "object") {
    try {
      return Buffer.byteLength((0, import_safe_json.safeJsonStringify)(rawBody));
    } catch {
      return void 0;
    }
  }
  return void 0;
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  captureBodySnapshot,
  evaluateCaptureGate,
  headerString,
  matchesIgnoredPath,
  resolveClientIp,
  resolveTraceIdForSampling,
  scrubHeaders,
  scrubQuery
});
