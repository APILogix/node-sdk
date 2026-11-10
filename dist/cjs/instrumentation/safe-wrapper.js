const { pathToFileURL } = require('node:url');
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
var safe_wrapper_exports = {};
__export(safe_wrapper_exports, {
  applyIdempotentPatch: () => applyIdempotentPatch,
  resolveModuleSafe: () => resolveModuleSafe,
  sanitizeQueryStatement: () => sanitizeQueryStatement,
  withSafeSpan: () => withSafeSpan
});
module.exports = __toCommonJS(safe_wrapper_exports);
var import_node_module = require("node:module");
var import_api = require("@opentelemetry/api");
var import_logger = require("../utils/logger.js");
const import_meta = { url: pathToFileURL(__filename).href };
const TEARDOWN_REGISTRY = /* @__PURE__ */ Symbol.for("pulse-sdk.auto-instrumentation.teardowns");
function resolveModuleSafe(moduleName, force = false) {
  try {
    const cwdRequire = (0, import_node_module.createRequire)(process.cwd() + "/package.json");
    const resolved = cwdRequire.resolve(moduleName);
    if (cwdRequire.cache && cwdRequire.cache[resolved]) {
      return cwdRequire.cache[resolved].exports;
    }
    if (force) {
      return cwdRequire(moduleName);
    }
  } catch {
    try {
      const localRequire = (0, import_node_module.createRequire)(import_meta.url);
      const resolved = localRequire.resolve(moduleName);
      if (localRequire.cache && localRequire.cache[resolved]) {
        return localRequire.cache[resolved].exports;
      }
      if (force) {
        return localRequire(moduleName);
      }
    } catch {
      return null;
    }
  }
  return null;
}
function applyIdempotentPatch(guardSymbol, patchFn) {
  const g = globalThis;
  if (g[guardSymbol]) {
    return false;
  }
  try {
    const teardown = patchFn();
    g[guardSymbol] = true;
    if (typeof teardown === "function") {
      if (!g[TEARDOWN_REGISTRY]) {
        g[TEARDOWN_REGISTRY] = [];
      }
      g[TEARDOWN_REGISTRY].push(() => {
        try {
          teardown();
        } catch (err) {
          (0, import_logger.getLogger)().debug("[SafeWrapper] Teardown threw error", { error: String(err) });
        } finally {
          delete g[guardSymbol];
        }
      });
    }
    return true;
  } catch (err) {
    (0, import_logger.getLogger)().debug("[SafeWrapper] Idempotent patch failed to apply", {
      error: String(err)
    });
    return false;
  }
}
function sanitizeQueryStatement(query, maxLength = 2048) {
  if (typeof query !== "string") {
    if (query == null) return "";
    try {
      return String(query).slice(0, maxLength);
    } catch {
      return "";
    }
  }
  const bounded = query.slice(0, maxLength);
  return bounded.replace(/'(?:[^'\\]|\\.)*'/g, "'?'").replace(/\b(?:\d{16}|\d{4}[ -]\d{4}[ -]\d{4}[ -]\d{4})\b/g, "[REDACTED]");
}
function withSafeSpan(tracer, name, options, execute) {
  const span = tracer.startSpan(name, options);
  try {
    const result = execute(span);
    if (result && typeof result.then === "function") {
      return result.then(
        (val) => {
          try {
            span.setStatus({ code: import_api.SpanStatusCode.OK });
            span.end();
          } catch {
          }
          return val;
        },
        (err) => {
          try {
            span.recordException(err instanceof Error ? err : new Error(String(err)));
            span.setStatus({ code: import_api.SpanStatusCode.ERROR, message: err?.message ?? String(err) });
            span.end();
          } catch {
          }
          throw err;
        }
      );
    }
    try {
      span.setStatus({ code: import_api.SpanStatusCode.OK });
      span.end();
    } catch {
    }
    return result;
  } catch (err) {
    try {
      span.recordException(err instanceof Error ? err : new Error(String(err)));
      span.setStatus({ code: import_api.SpanStatusCode.ERROR, message: err?.message ?? String(err) });
      span.end();
    } catch {
    }
    throw err;
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  applyIdempotentPatch,
  resolveModuleSafe,
  sanitizeQueryStatement,
  withSafeSpan
});
