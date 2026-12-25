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
var axios_exports = {};
__export(axios_exports, {
  SUPPRESS_INNER_HTTP: () => SUPPRESS_INNER_HTTP,
  SUPPRESS_INNER_HTTP_LYNKTRACE: () => SUPPRESS_INNER_HTTP_LYNKTRACE,
  createAxiosInstrumentation: () => createAxiosInstrumentation,
  default: () => axios_default
});
module.exports = __toCommonJS(axios_exports);
var import_api = require("@opentelemetry/api");
var import_logger = require("../utils/logger.js");
var import_security_scrubber = require("../processors/security-scrubber.js");
var import_sanitizer = require("../processors/sanitizer.js");
var import_safe_json = require("../utils/safe-json.js");
const import_meta = { url: pathToFileURL(__filename).href };
function scrubAxiosHeaders(headers) {
  const scrubber = import_security_scrubber.SecurityScrubber.getInstance();
  if (scrubber) {
    const scrubbed = scrubber.scrub({
      type: "request",
      headers
    });
    return scrubbed.headers ?? (0, import_sanitizer.sanitizeHeaders)(headers);
  }
  return (0, import_sanitizer.sanitizeHeaders)(headers);
}
function isStreamOrBinary(data) {
  if (!data || typeof data !== "object") return false;
  if (Buffer.isBuffer(data) || data instanceof Uint8Array || data instanceof ArrayBuffer) return true;
  return typeof data.pipe === "function";
}
const SUPPRESS_INNER_HTTP_LYNKTRACE = (0, import_api.createContextKey)("lynktrace.suppress_inner_http");
const SUPPRESS_INNER_HTTP = (0, import_api.createContextKey)("pulse.suppress_inner_http");
const AXIOS_TRACER = import_api.trace.getTracer("@lynktrace/axios", "1.0.0");
function createAxiosInstrumentation(enabled, mergedOptions, captureConfig) {
  if (!enabled) {
    return null;
  }
  const captureBody = captureConfig?.body ?? false;
  const captureHeaders = captureConfig?.headers ?? false;
  const captureResponse = captureConfig?.response ?? false;
  const options = {
    enabled: true,
    captureRequestData: mergedOptions?.captureRequestData ?? captureBody,
    captureResponseData: mergedOptions?.captureResponseData ?? captureResponse,
    requestTimeout: mergedOptions?.requestTimeout ?? 3e4,
    maxBodySize: mergedOptions?.maxBodySize ?? 1024 * 1024
  };
  const logger = (0, import_logger.getLogger)();
  const requestInterceptorPatchers = [];
  const responseInterceptorPatchers = [];
  let generation = 0;
  let pending;
  function setup() {
    if (pending) return pending;
    if (requestInterceptorPatchers.length) return Promise.resolve();
    const current = generation;
    pending = install(current).finally(() => {
      if (current === generation) pending = void 0;
    });
    return pending;
  }
  async function install(current) {
    if (typeof globalThis === "undefined") return;
    try {
      const axiosModules = await loadAxiosInstances();
      if (current !== generation) return;
      if (axiosModules.length === 0) {
        logger.debug("Axios not found, skipping instrumentation");
        return;
      }
      const patchTargets = [];
      const seenTargets = /* @__PURE__ */ new Set();
      for (const axiosModule of axiosModules) {
        const axiosCtor = axiosModule.Axios;
        if (axiosCtor?.prototype && typeof axiosCtor.prototype["request"] === "function") {
          if (!seenTargets.has(axiosCtor.prototype)) {
            seenTargets.add(axiosCtor.prototype);
            patchTargets.push(axiosCtor.prototype);
          }
        } else if (typeof axiosModule["request"] === "function" && !seenTargets.has(axiosModule)) {
          seenTargets.add(axiosModule);
          patchTargets.push(axiosModule);
        }
      }
      if (patchTargets.length === 0) return;
      for (const target of patchTargets) {
        const originalRequest = target["request"];
        const patchedRequest = async function(...reqArgs) {
          const first = reqArgs[0];
          const second = reqArgs[1];
          let config;
          if (typeof first === "string" || first instanceof URL) {
            const cfgObj = second && typeof second === "object" ? second : {};
            config = { ...cfgObj, url: String(first) };
          } else if (first && typeof first === "object") {
            config = first;
          } else {
            config = {};
          }
          let span;
          let activeContext = import_api.context.active();
          try {
            const rawUrl = config.url != null ? String(config.url) : "";
            const rawBase = config.baseURL != null ? String(config.baseURL) : "";
            span = AXIOS_TRACER.startSpan(`HTTP ${config.method?.toUpperCase() ?? "REQUEST"}`, {
              kind: import_api.SpanKind.CLIENT,
              attributes: {
                "http.method": config.method?.toUpperCase() ?? "GET",
                "http.url": buildUrl(rawBase, rawUrl),
                "http.host": extractHost(rawBase || rawUrl),
                "http.scheme": extractScheme(rawBase || rawUrl),
                "http.user_agent": "axios",
                "http.axios.request_timeout": config.timeout ?? options.requestTimeout
              }
            });
            if (!config.headers && !Object.isFrozen(config)) {
              config.headers = {};
            }
            if (captureHeaders && config.headers && typeof config.headers === "object") {
              try {
                span.setAttribute("http.request.headers", (0, import_safe_json.safeJsonStringify)(scrubAxiosHeaders(config.headers)));
              } catch {
              }
            }
            if (options.captureRequestData && config.params) {
              try {
                span.setAttribute("http.request.query", (0, import_safe_json.safeJsonStringify)(config.params).slice(0, options.maxBodySize));
              } catch {
              }
            }
            activeContext = import_api.trace.setSpan(import_api.context.active(), span).setValue(SUPPRESS_INNER_HTTP_LYNKTRACE, true).setValue(SUPPRESS_INNER_HTTP, true);
            let hasExplicitTraceparent = false;
            if (config.headers) {
              const h = config.headers;
              if (typeof h.has === "function") {
                hasExplicitTraceparent = Boolean(h.has("traceparent") || h.has("Traceparent"));
              } else if (typeof h.get === "function") {
                hasExplicitTraceparent = h.get("traceparent") != null || h.get("Traceparent") != null;
              } else if (typeof h === "object") {
                hasExplicitTraceparent = Object.keys(h).some(
                  (k) => k.toLowerCase() === "traceparent" && h[k] != null
                );
              }
            }
            if (!hasExplicitTraceparent && config.headers && typeof config.headers === "object" && !Object.isFrozen(config.headers)) {
              import_api.propagation.inject(activeContext, config.headers, {
                set(carrier, key, value) {
                  if (!carrier) return;
                  try {
                    if (typeof carrier.set === "function") {
                      carrier.set(key, value);
                    } else if (!Object.isFrozen(carrier)) {
                      carrier[key] = value;
                    }
                  } catch {
                  }
                }
              });
            }
          } catch {
          }
          if (!span) {
            return originalRequest.apply(this, reqArgs);
          }
          return import_api.context.with(activeContext, async () => {
            let response;
            try {
              response = await originalRequest.apply(this, reqArgs);
            } catch (error) {
              try {
                span.setStatus({
                  code: import_api.SpanStatusCode.ERROR,
                  message: error instanceof Error ? error.message : "Request failed"
                });
                if (error instanceof Error) {
                  span.recordException(error);
                }
                const errStatus = error?.response?.status;
                if (typeof errStatus === "number") {
                  span.setAttribute("http.status_code", errStatus);
                }
              } catch {
              } finally {
                span.end();
              }
              throw error;
            }
            try {
              span.setAttribute("http.status_code", response.status ?? 0);
              span.setAttribute("http.status_text", response.statusText ?? "");
              if (captureHeaders && response.headers && typeof response.headers === "object") {
                span.setAttribute("http.response.headers", (0, import_safe_json.safeJsonStringify)(scrubAxiosHeaders(response.headers)));
              }
              if (options.captureResponseData && response.data !== void 0 && !isStreamOrBinary(response.data)) {
                const dataStr = typeof response.data === "string" ? response.data.slice(0, options.maxBodySize) : (0, import_safe_json.safeJsonStringify)(response.data).slice(0, options.maxBodySize);
                span.setAttribute("http.response.body", dataStr);
              }
              span.setStatus({ code: import_api.SpanStatusCode.OK });
            } catch {
            } finally {
              span.end();
            }
            return response;
          });
        };
        target["request"] = patchedRequest;
        requestInterceptorPatchers.push(() => {
          if (target["request"] === patchedRequest) {
            target["request"] = originalRequest;
          }
        });
      }
      logger.debug("Axios instrumentation registered", {
        captureRequestData: options.captureRequestData,
        captureResponseData: options.captureResponseData
      });
    } catch (error) {
      logger.warn("Failed to register Axios instrumentation", { error: String(error) });
    }
  }
  function teardown() {
    generation++;
    pending = void 0;
    for (const patcher of requestInterceptorPatchers) {
      try {
        patcher();
      } catch {
      }
    }
    for (const patcher of responseInterceptorPatchers) {
      try {
        patcher();
      } catch {
      }
    }
    requestInterceptorPatchers.length = 0;
    responseInterceptorPatchers.length = 0;
  }
  return { setup, teardown };
}
async function loadAxiosInstances() {
  const logger = (0, import_logger.getLogger)();
  const instances = [];
  try {
    const mod = await import("axios");
    const resolved = mod.default ?? mod;
    if (resolved) instances.push(resolved);
  } catch {
  }
  try {
    const { createRequire } = await import("node:module");
    const cwdRequire = createRequire(process.cwd() + "/package.json");
    const mod = cwdRequire("axios");
    const resolved = mod.default ?? mod;
    if (resolved && !instances.includes(resolved)) instances.push(resolved);
  } catch {
  }
  try {
    const { createRequire } = await import("node:module");
    const req = createRequire(import_meta.url);
    const mod = req("axios");
    const resolved = mod.default ?? mod;
    if (resolved && !instances.includes(resolved)) instances.push(resolved);
  } catch {
  }
  if (instances.length === 0) {
    logger.debug("Axios module not found in any resolution path");
  }
  return instances;
}
function buildUrl(baseURL, url) {
  if (url.startsWith("http://") || url.startsWith("https://")) {
    return url;
  }
  if (baseURL) {
    return baseURL.endsWith("/") && url.startsWith("/") ? baseURL + url.slice(1) : baseURL + url;
  }
  return url;
}
function extractHost(url) {
  try {
    const parsed = new URL(url.startsWith("http") ? url : `https://${url}`);
    return parsed.host;
  } catch {
    return "unknown";
  }
}
function extractScheme(url) {
  if (url.startsWith("https://")) return "https";
  if (url.startsWith("http://")) return "http";
  return "https";
}
var axios_default = createAxiosInstrumentation;
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  SUPPRESS_INNER_HTTP,
  SUPPRESS_INNER_HTTP_LYNKTRACE,
  createAxiosInstrumentation
});
