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
var typeorm_exports = {};
__export(typeorm_exports, {
  createTypeORMInstrumentation: () => createTypeORMInstrumentation
});
module.exports = __toCommonJS(typeorm_exports);
var import_api = require("@opentelemetry/api");
var import_safe_wrapper = require("./safe-wrapper.js");
const TYPEORM_GUARD = /* @__PURE__ */ Symbol.for("pulse-sdk.patch.typeorm");
function createTypeORMInstrumentation(enabled, _options, _captureConfig) {
  if (!enabled) return null;
  const typeorm = (0, import_safe_wrapper.resolveModuleSafe)("typeorm");
  if (!typeorm) return null;
  const Repository = typeorm.Repository ?? typeorm.default?.Repository;
  if (!Repository || !Repository.prototype) return null;
  let active = true;
  (0, import_safe_wrapper.applyIdempotentPatch)(TYPEORM_GUARD, () => {
    const unpatches = [];
    const methods = ["find", "findOne", "save", "remove", "delete", "update", "count"];
    for (const method of methods) {
      const orig = Repository.prototype[method];
      if (typeof orig !== "function") continue;
      Repository.prototype[method] = function pulseTypeOrmRepoMethod(...args) {
        if (!active) return orig.apply(this, args);
        const tracer = import_api.trace.getTracer("@lynktrace/node-typeorm");
        const targetName = this.metadata?.name ?? this.target?.name ?? "Entity";
        const span = tracer.startSpan(`typeorm.${method}`, {
          kind: import_api.SpanKind.CLIENT,
          attributes: {
            "db.system": "typeorm",
            "typeorm.entity": String(targetName),
            "typeorm.operation": method
          }
        });
        const promise = orig.apply(this, args);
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
      unpatches.push(() => {
        Repository.prototype[method] = orig;
      });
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
  createTypeORMInstrumentation
});
