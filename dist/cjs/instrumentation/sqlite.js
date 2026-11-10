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
var sqlite_exports = {};
__export(sqlite_exports, {
  createSQLiteInstrumentation: () => createSQLiteInstrumentation
});
module.exports = __toCommonJS(sqlite_exports);
var import_api = require("@opentelemetry/api");
var import_safe_wrapper = require("./safe-wrapper.js");
const SQLITE_GUARD = /* @__PURE__ */ Symbol.for("pulse-sdk.patch.sqlite");
function createSQLiteInstrumentation(enabled, options, _captureConfig) {
  if (!enabled) return null;
  const betterSqlite = (0, import_safe_wrapper.resolveModuleSafe)("better-sqlite3");
  const sqlite3 = (0, import_safe_wrapper.resolveModuleSafe)("sqlite3");
  if (!betterSqlite && !sqlite3) return null;
  let active = true;
  (0, import_safe_wrapper.applyIdempotentPatch)(SQLITE_GUARD, () => {
    const unpatches = [];
    if (betterSqlite) {
      const DatabaseClass = typeof betterSqlite === "function" ? betterSqlite : betterSqlite.default;
      if (DatabaseClass?.prototype?.prepare) {
        const origPrepare = DatabaseClass.prototype.prepare;
        DatabaseClass.prototype.prepare = function pulseBetterSqlitePrepare(source, ...prepArgs) {
          const statement = origPrepare.apply(this, [source, ...prepArgs]);
          if (!active || !statement) return statement;
          for (const method of ["run", "get", "all"]) {
            const origMethod = statement[method];
            if (typeof origMethod !== "function") continue;
            statement[method] = function pulseBetterSqliteExec(...execArgs) {
              if (!active) return origMethod.apply(this, execArgs);
              const tracer = import_api.trace.getTracer("@lynktrace/node-sqlite");
              const startHr = process.hrtime.bigint();
              const span = tracer.startSpan(`sqlite.${method}`, {
                kind: import_api.SpanKind.CLIENT,
                attributes: {
                  "db.system": "sqlite",
                  "db.operation": method,
                  "db.statement": options?.captureQueries !== false ? (0, import_safe_wrapper.sanitizeQueryStatement)(source, 2048) : void 0
                }
              });
              try {
                const res = origMethod.apply(this, execArgs);
                const endHr = process.hrtime.bigint();
                const durationMs = Number(endHr - startHr) / 1e6;
                span.setAttribute("db.sqlite.duration_ms", Math.round(durationMs * 100) / 100);
                span.setStatus({ code: import_api.SpanStatusCode.OK });
                span.end();
                return res;
              } catch (err) {
                span.recordException(err instanceof Error ? err : new Error(String(err)));
                span.setStatus({ code: import_api.SpanStatusCode.ERROR, message: err?.message ?? String(err) });
                span.end();
                throw err;
              }
            };
          }
          return statement;
        };
        unpatches.push(() => {
          DatabaseClass.prototype.prepare = origPrepare;
        });
      }
    }
    return () => {
      for (const fn of unpatches) fn();
    };
  });
  return {
    enable: () => {
      active = true;
    },
    disable: () => {
      active = false;
    },
    teardown: () => {
      active = false;
    }
  };
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  createSQLiteInstrumentation
});
