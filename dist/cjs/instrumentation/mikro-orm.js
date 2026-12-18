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
var mikro_orm_exports = {};
__export(mikro_orm_exports, {
  createMikroORMInstrumentation: () => createMikroORMInstrumentation
});
module.exports = __toCommonJS(mikro_orm_exports);
var import_api = require("@opentelemetry/api");
var import_safe_wrapper = require("./safe-wrapper.js");
const MIKROORM_GUARD = /* @__PURE__ */ Symbol.for("pulse-sdk.patch.mikroorm");
function createMikroORMInstrumentation(enabled) {
  if (!enabled) return null;
  const mikro = (0, import_safe_wrapper.resolveModuleSafe)("@mikro-orm/core");
  if (!mikro) return null;
  const EntityManager = mikro.EntityManager ?? mikro.default?.EntityManager;
  if (!EntityManager || !EntityManager.prototype) return null;
  let active = true;
  let unpatch = () => {
  };
  const applied = (0, import_safe_wrapper.applyIdempotentPatch)(MIKROORM_GUARD, () => {
    const origFlush = EntityManager.prototype.flush;
    let wrapped;
    if (typeof origFlush === "function") {
      wrapped = function pulseMikroOrmFlush(...args) {
        if (!active) return origFlush.apply(this, args);
        let span;
        try {
          const tracer = import_api.trace.getTracer("@lynktrace/node-mikroorm");
          span = tracer.startSpan("mikroorm.flush", {
            kind: import_api.SpanKind.CLIENT,
            attributes: {
              "db.orm": "mikro-orm",
              "db.operation": "flush"
            }
          });
        } catch {
        }
        let promise;
        try {
          promise = origFlush.apply(this, args);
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
      EntityManager.prototype.flush = wrapped;
    }
    let removed = false;
    unpatch = () => {
      if (removed) return;
      removed = true;
      if (wrapped && EntityManager.prototype.flush === wrapped) {
        EntityManager.prototype.flush = origFlush;
      }
      delete globalThis[MIKROORM_GUARD];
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
  createMikroORMInstrumentation
});
