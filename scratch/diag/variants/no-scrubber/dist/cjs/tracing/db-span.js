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
var db_span_exports = {};
__export(db_span_exports, {
  startDbSpan: () => startDbSpan,
  withDbSpan: () => withDbSpan,
  withDbSpanSync: () => withDbSpanSync
});
module.exports = __toCommonJS(db_span_exports);
var import_tracer = require("./tracer.js");
var import_config_manager = require("../core/config-manager.js");
function getSlowQueryThreshold(options) {
  if (options.slowQueryThresholdMs !== void 0) {
    return options.slowQueryThresholdMs;
  }
  try {
    const remoteThreshold = import_config_manager.ConfigManager.getCurrent()?.getConfigOrNull()?.tracing?.slowQueryThresholdMs;
    if (remoteThreshold !== void 0) return remoteThreshold;
  } catch {
  }
  return 100;
}
function startDbSpan(options) {
  return (0, import_tracer.startSpan)(getDbSpanName(options), toSpanOptions(options));
}
async function withDbSpan(options, fn) {
  const thresholdMs = getSlowQueryThreshold(options);
  const start = Date.now();
  return (0, import_tracer.withSpan)(getDbSpanName(options), toSpanOptions(options), async (span) => {
    try {
      const result = await fn(span);
      const durationMs = Date.now() - start;
      if (durationMs >= thresholdMs) {
        span.setAttribute("db.slow_query", true);
        span.setAttribute("db.slow_query_threshold_ms", thresholdMs);
      }
      return result;
    } catch (err) {
      const durationMs = Date.now() - start;
      if (durationMs >= thresholdMs) {
        span.setAttribute("db.slow_query", true);
        span.setAttribute("db.slow_query_threshold_ms", thresholdMs);
      }
      throw err;
    }
  });
}
function withDbSpanSync(options, fn) {
  const thresholdMs = getSlowQueryThreshold(options);
  const start = Date.now();
  return (0, import_tracer.withSpanSync)(getDbSpanName(options), toSpanOptions(options), (span) => {
    try {
      const result = fn(span);
      const durationMs = Date.now() - start;
      if (durationMs >= thresholdMs) {
        span.setAttribute("db.slow_query", true);
        span.setAttribute("db.slow_query_threshold_ms", thresholdMs);
      }
      return result;
    } catch (err) {
      const durationMs = Date.now() - start;
      if (durationMs >= thresholdMs) {
        span.setAttribute("db.slow_query", true);
        span.setAttribute("db.slow_query_threshold_ms", thresholdMs);
      }
      throw err;
    }
  });
}
function toSpanOptions(options) {
  const attributes = {
    ...options.attributes ?? {},
    "db.system": options.system,
    "db.operation": options.operation
  };
  if (options.database !== void 0) attributes["db.name"] = options.database;
  if (options.table !== void 0) attributes["db.sql.table"] = options.table;
  if (options.collection !== void 0) attributes["db.collection"] = options.collection;
  if (options.statement !== void 0) attributes["db.statement"] = options.statement;
  return {
    kind: "client",
    attributes,
    ...options.parent !== void 0 ? { parent: options.parent } : {},
    ...options.startTime !== void 0 ? { startTime: options.startTime } : {},
    ...options.links !== void 0 ? { links: options.links } : {},
    ...options.timeoutMs !== void 0 ? { timeoutMs: options.timeoutMs } : {}
  };
}
function getDbSpanName(options) {
  if (options.name) return options.name;
  const target = options.table || options.collection || options.database;
  return target ? `${options.system}.${options.operation} ${target}` : `${options.system}.${options.operation}`;
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  startDbSpan,
  withDbSpan,
  withDbSpanSync
});
