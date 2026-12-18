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
var mssql_exports = {};
__export(mssql_exports, {
  createMSSQLInstrumentation: () => createMSSQLInstrumentation
});
module.exports = __toCommonJS(mssql_exports);
var import_api = require("@opentelemetry/api");
var import_safe_wrapper = require("./safe-wrapper.js");
const MSSQL_GUARD = /* @__PURE__ */ Symbol.for("pulse-sdk.patch.mssql");
function createMSSQLInstrumentation(enabled, options, _captureConfig) {
  if (!enabled) return null;
  const tediousModule = (0, import_safe_wrapper.resolveModuleSafe)("tedious");
  const Connection = tediousModule?.Connection ?? tediousModule?.default?.Connection;
  if (!Connection || !Connection.prototype || typeof Connection.prototype.execSql !== "function") {
    return null;
  }
  const origExecSql = Connection.prototype.execSql;
  let active = true;
  let unpatch = () => {
  };
  const applied = (0, import_safe_wrapper.applyIdempotentPatch)(MSSQL_GUARD, () => {
    const wrapped = function pulseTediousExecSql(request, ...args) {
      if (!active || !request) return origExecSql.apply(this, [request, ...args]);
      let span;
      try {
        const tracer = import_api.trace.getTracer("@lynktrace/node-mssql");
        const rawSql = request.sqlTextOrProcedure ?? "";
        const statement = (0, import_safe_wrapper.sanitizeQueryStatement)(rawSql, 2048);
        span = tracer.startSpan("mssql.query", {
          kind: import_api.SpanKind.CLIENT,
          attributes: {
            "db.system": "mssql",
            ...options?.captureQueries !== false ? { "db.statement": statement } : {},
            "db.name": this?.config?.options?.database ?? "master"
          }
        });
        const origUserCallback = request.userCallback;
        if (!Object.isFrozen(request)) {
          request.userCallback = function pulseTediousCallback(err, rowCount, rows, ...cbRest) {
            try {
              if (err) {
                span.recordException(err instanceof Error ? err : new Error(String(err)));
                span.setStatus({ code: import_api.SpanStatusCode.ERROR, message: err?.message ?? String(err) });
              } else {
                if (rowCount != null) {
                  span.setAttribute("db.mssql.rows_affected", rowCount);
                }
                span.setStatus({ code: import_api.SpanStatusCode.OK });
              }
              span.end();
            } catch {
            }
            if (typeof origUserCallback === "function") {
              return origUserCallback.apply(this, [err, rowCount, rows, ...cbRest]);
            }
          };
        }
      } catch {
      }
      try {
        return origExecSql.apply(this, [request, ...args]);
      } catch (syncErr) {
        try {
          span?.recordException(syncErr instanceof Error ? syncErr : new Error(String(syncErr)));
          span?.setStatus({ code: import_api.SpanStatusCode.ERROR, message: syncErr?.message ?? String(syncErr) });
          span?.end();
        } catch {
        }
        throw syncErr;
      }
    };
    Connection.prototype.execSql = wrapped;
    let removed = false;
    unpatch = () => {
      if (removed) return;
      removed = true;
      try {
        if (Connection.prototype.execSql === wrapped) Connection.prototype.execSql = origExecSql;
      } catch {
      }
      delete globalThis[MSSQL_GUARD];
    };
    return unpatch;
  });
  if (!applied) return null;
  return {
    enable: () => {
      active = true;
    },
    disable: () => {
      active = false;
    },
    teardown: () => {
      active = false;
      unpatch();
    }
  };
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  createMSSQLInstrumentation
});
