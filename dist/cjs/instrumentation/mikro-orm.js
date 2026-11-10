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
  (0, import_safe_wrapper.applyIdempotentPatch)(MIKROORM_GUARD, () => {
    const origFlush = EntityManager.prototype.flush;
    if (typeof origFlush === "function") {
      EntityManager.prototype.flush = function pulseMikroOrmFlush(...args) {
        if (!active) return origFlush.apply(this, args);
        const tracer = import_api.trace.getTracer("@lynktrace/node-mikroorm");
        const span = tracer.startSpan("mikroorm.flush", {
          kind: import_api.SpanKind.CLIENT,
          attributes: {
            "db.orm": "mikro-orm",
            "db.operation": "flush"
          }
        });
        const promise = origFlush.apply(this, args);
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
        span.end();
        return promise;
      };
    }
    return () => {
      if (typeof origFlush === "function") EntityManager.prototype.flush = origFlush;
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
  createMikroORMInstrumentation
});
