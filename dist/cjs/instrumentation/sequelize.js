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
var sequelize_exports = {};
__export(sequelize_exports, {
  createSequelizeInstrumentation: () => createSequelizeInstrumentation
});
module.exports = __toCommonJS(sequelize_exports);
var import_api = require("@opentelemetry/api");
var import_safe_wrapper = require("./safe-wrapper.js");
const SEQUELIZE_GUARD = /* @__PURE__ */ Symbol.for("pulse-sdk.patch.sequelize");
function createSequelizeInstrumentation(enabled) {
  if (!enabled) return null;
  const seqModule = (0, import_safe_wrapper.resolveModuleSafe)("sequelize");
  if (!seqModule) return null;
  const Sequelize = seqModule.Sequelize ?? seqModule.default?.Sequelize;
  if (!Sequelize || !Sequelize.prototype || typeof Sequelize.prototype.query !== "function") {
    return null;
  }
  const origQuery = Sequelize.prototype.query;
  let active = true;
  let unpatch = () => {
  };
  const applied = (0, import_safe_wrapper.applyIdempotentPatch)(SEQUELIZE_GUARD, () => {
    const wrapped = function pulseSequelizeQuery(...args) {
      if (!active) return origQuery.apply(this, args);
      let span;
      try {
        const sql = args[0];
        const tracer = import_api.trace.getTracer("@lynktrace/node-sequelize");
        const rawSql = typeof sql === "string" ? sql : sql?.query ?? "";
        const statement = (0, import_safe_wrapper.sanitizeQueryStatement)(rawSql, 2048);
        span = tracer.startSpan("sequelize.query", {
          kind: import_api.SpanKind.CLIENT,
          attributes: {
            "db.system": "sequelize",
            "db.statement": statement,
            "db.sequelize.dialect": this?.getDialect?.() ?? "unknown"
          }
        });
      } catch {
      }
      let promise;
      try {
        promise = origQuery.apply(this, args);
      } catch (syncErr) {
        try {
          span?.recordException(syncErr instanceof Error ? syncErr : new Error(String(syncErr)));
          span?.setStatus({ code: import_api.SpanStatusCode.ERROR, message: syncErr?.message ?? String(syncErr) });
          span?.end();
        } catch {
        }
        throw syncErr;
      }
      if (!span) return promise;
      if (promise && typeof promise.then === "function") {
        return promise.then(
          (res) => {
            try {
              span.setStatus({ code: import_api.SpanStatusCode.OK });
              span.end();
            } catch {
            }
            return res;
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
        span.end();
      } catch {
      }
      return promise;
    };
    Sequelize.prototype.query = wrapped;
    let removed = false;
    unpatch = () => {
      if (removed) return;
      removed = true;
      if (Sequelize.prototype.query === wrapped) Sequelize.prototype.query = origQuery;
      delete globalThis[SEQUELIZE_GUARD];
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
  createSequelizeInstrumentation
});
