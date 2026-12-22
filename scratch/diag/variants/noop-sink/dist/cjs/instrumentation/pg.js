"use strict";
const { pathToFileURL } = require('node:url');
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
var pg_exports = {};
__export(pg_exports, {
  OTelPgInstrumentation: () => import_instrumentation_pg.PgInstrumentation,
  createPgInstrumentation: () => createPgInstrumentation,
  default: () => pg_default,
  patchPgPoolConnectOnce: () => patchPgPoolConnectOnce
});
module.exports = __toCommonJS(pg_exports);
var import_instrumentation_pg = require("@opentelemetry/instrumentation-pg");
var import_api = require("@opentelemetry/api");
var import_tracer = require("../tracing/tracer.js");
var import_node_module = require("node:module");
const import_meta = { url: pathToFileURL(__filename).href };
function resolvePgModule(force = false) {
  try {
    const cwdRequire = (0, import_node_module.createRequire)(process.cwd() + "/package.json");
    const resolved = cwdRequire.resolve("pg");
    if (cwdRequire.cache && cwdRequire.cache[resolved]) {
      return cwdRequire.cache[resolved].exports;
    }
    if (force) {
      return cwdRequire("pg");
    }
  } catch {
    try {
      const localRequire = (0, import_node_module.createRequire)(import_meta.url);
      const resolved = localRequire.resolve("pg");
      if (localRequire.cache && localRequire.cache[resolved]) {
        return localRequire.cache[resolved].exports;
      }
      if (force) {
        return localRequire("pg");
      }
    } catch {
      return null;
    }
  }
  return null;
}
const PG_POOL_PATCH_GUARD = /* @__PURE__ */ Symbol.for("lynktrace.pg-pool.connect-patched");
const PG_POOL_PATCH_GUARD_LEGACY = /* @__PURE__ */ Symbol.for("pulse-sdk.pg-pool.connect-patched");
function patchPgPoolConnectOnce(force = true) {
  const globalState = globalThis;
  if (globalState[PG_POOL_PATCH_GUARD] || globalState[PG_POOL_PATCH_GUARD_LEGACY]) return;
  try {
    const pgModule = resolvePgModule(force);
    const PoolClass = pgModule?.Pool ?? pgModule?.default?.Pool;
    if (!PoolClass || !PoolClass.prototype || typeof PoolClass.prototype.connect !== "function") return;
    const origConnect = PoolClass.prototype.connect;
    PoolClass.prototype.connect = function lynktracePoolConnect(callback) {
      const activeSpan = import_api.trace.getActiveSpan();
      const totalCount = this.totalCount ?? 0;
      const idleCount = this.idleCount ?? 0;
      const waitingCount = this.waitingCount ?? 0;
      const startTime = Date.now();
      const startHr = process.hrtime.bigint();
      if (typeof callback === "function") {
        return origConnect.call(this, (err, client, release) => {
          const endHr = process.hrtime.bigint();
          const durationMs = Number(endHr - startHr) / 1e6;
          if ((durationMs >= 1 || err) && activeSpan) {
            try {
              const span = (0, import_tracer.startSpan)("db.pool.acquire", {
                startTime,
                kind: "client",
                attributes: {
                  "db.system": "postgresql",
                  "db.pool.total": totalCount,
                  "db.pool.idle": idleCount,
                  "db.pool.waiting": waitingCount,
                  "db.pool.acquire_duration_ms": Math.round(durationMs * 100) / 100
                }
              });
              if (err) {
                span.recordError(err instanceof Error ? err : new Error(String(err)));
                span.setStatus("error", err.message);
              } else {
                span.setStatus("ok");
              }
              span.end(startTime + Math.max(1, durationMs));
            } catch {
            }
          }
          callback(err, client, release);
        });
      }
      const connectResult = origConnect.call(this);
      if (!connectResult || typeof connectResult.then !== "function") return connectResult;
      return connectResult.then(
        (client) => {
          const endHr = process.hrtime.bigint();
          const durationMs = Number(endHr - startHr) / 1e6;
          if (durationMs >= 1 && activeSpan) {
            try {
              const span = (0, import_tracer.startSpan)("db.pool.acquire", {
                startTime,
                kind: "client",
                attributes: {
                  "db.system": "postgresql",
                  "db.pool.total": totalCount,
                  "db.pool.idle": idleCount,
                  "db.pool.waiting": waitingCount,
                  "db.pool.acquire_duration_ms": Math.round(durationMs * 100) / 100
                }
              });
              span.setStatus("ok");
              span.end(startTime + Math.max(1, durationMs));
            } catch {
            }
          }
          return client;
        },
        (err) => {
          const endHr = process.hrtime.bigint();
          const durationMs = Number(endHr - startHr) / 1e6;
          if (activeSpan) {
            try {
              const span = (0, import_tracer.startSpan)("db.pool.acquire", {
                startTime,
                kind: "client",
                attributes: {
                  "db.system": "postgresql",
                  "db.pool.total": totalCount,
                  "db.pool.idle": idleCount,
                  "db.pool.waiting": waitingCount,
                  "db.pool.acquire_duration_ms": Math.round(durationMs * 100) / 100
                }
              });
              span.recordError(err instanceof Error ? err : new Error(String(err)));
              span.setStatus("error", err.message);
              span.end(startTime + Math.max(1, durationMs));
            } catch {
            }
          }
          throw err;
        }
      );
    };
    globalState[PG_POOL_PATCH_GUARD] = true;
    globalState[PG_POOL_PATCH_GUARD_LEGACY] = true;
  } catch {
  }
}
function createPgInstrumentation(enabled, mergedOptions, captureConfig) {
  if (!enabled) {
    return null;
  }
  if (mergedOptions?.instrumentPool !== false) {
    patchPgPoolConnectOnce(false);
  }
  const captureBody = captureConfig?.body ?? false;
  const instrumentationOptions = {
    enabled: true,
    enhancedDatabaseReporting: mergedOptions?.captureParams ?? mergedOptions?.captureQueries ?? captureBody,
    addSqlCommenterCommentToQueries: false,
    requireParentSpan: mergedOptions?.requireParentSpan ?? false,
    ...mergedOptions?.ignoreConnectSpans !== void 0 ? { ignoreConnectSpans: mergedOptions.ignoreConnectSpans } : {},
    responseHook: (span, responseInfo) => {
      try {
        patchPgPoolConnectOnce(false);
        if (typeof responseInfo.data?.rowCount === "number") {
          span.setAttribute("db.rows_affected", responseInfo.data.rowCount);
        }
        const readable = span;
        if (readable.startTime && Array.isArray(readable.startTime)) {
          const startMs = readable.startTime[0] * 1e3 + readable.startTime[1] / 1e6;
          const durationMs = Date.now() - startMs;
          if (durationMs >= 100) {
            span.setAttribute("db.slow_query", true);
            span.setAttribute("db.slow_query_threshold_ms", 100);
          }
        }
      } catch {
      }
    }
  };
  return new import_instrumentation_pg.PgInstrumentation(instrumentationOptions);
}
var pg_default = createPgInstrumentation;
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  OTelPgInstrumentation,
  createPgInstrumentation,
  patchPgPoolConnectOnce
});
