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
var mongodb_exports = {};
__export(mongodb_exports, {
  OTelMongoDBInstrumentation: () => import_instrumentation_mongodb.MongoDBInstrumentation,
  SUPPRESS_MONGODB_DRIVER_SPANS: () => SUPPRESS_MONGODB_DRIVER_SPANS,
  SUPPRESS_MONGODB_DRIVER_SPANS_LEGACY: () => SUPPRESS_MONGODB_DRIVER_SPANS_LEGACY,
  createMongoDBInstrumentation: () => createMongoDBInstrumentation,
  default: () => mongodb_default
});
module.exports = __toCommonJS(mongodb_exports);
var import_instrumentation_mongodb = require("@opentelemetry/instrumentation-mongodb");
var import_api = require("@opentelemetry/api");
var import_safe_json = require("../utils/safe-json.js");
const SUPPRESS_MONGODB_DRIVER_SPANS = (0, import_api.createContextKey)("lynktrace.mongodb.suppress-driver-spans");
const SUPPRESS_MONGODB_DRIVER_SPANS_LEGACY = (0, import_api.createContextKey)("pulse-sdk.mongodb.suppress-driver-spans");
function createMongoDBInstrumentation(enabled, mergedOptions, captureConfig) {
  if (!enabled) {
    return null;
  }
  const captureBody = captureConfig?.body ?? false;
  const instrumentationOptions = {
    enabled: true,
    enhancedDatabaseReporting: mergedOptions?.enhancedDatabaseReporting ?? false,
    requireParentSpan: mergedOptions?.requireParentSpan ?? false,
    dbStatementSerializer: mergedOptions?.dbStatementSerializer ?? ((command) => {
      if (!captureBody) {
        return "[REDACTED]";
      }
      try {
        const safeCmd = {};
        for (const [k, v] of Object.entries(command)) {
          if (k === "documents" || k === "updates" || k === "deletes" || k === "lsid" || k === "$clusterTime") {
            safeCmd[k] = Array.isArray(v) ? `[Array(${v.length})]` : "[OMITTED]";
          } else {
            safeCmd[k] = v;
          }
        }
        const str = JSON.stringify(safeCmd);
        return str.length > 2048 ? `${str.slice(0, 2048)}...[truncated]` : str;
      } catch {
        return "[UNSERIALIZABLE]";
      }
    })
  };
  const instrumentation = new import_instrumentation_mongodb.MongoDBInstrumentation(instrumentationOptions);
  const originalSkipCheck = instrumentation._checkSkipInstrumentation;
  if (typeof originalSkipCheck === "function") {
    ;
    instrumentation._checkSkipInstrumentation = function lynktraceCheckSkipMongoDBInstrumentation(currentSpan) {
      if (import_api.context.active().getValue(SUPPRESS_MONGODB_DRIVER_SPANS) === true || import_api.context.active().getValue(SUPPRESS_MONGODB_DRIVER_SPANS_LEGACY) === true) {
        return true;
      }
      return originalSkipCheck.call(this, currentSpan);
    };
  }
  const origV4Promise = instrumentation._getV4PatchCommandPromise;
  if (typeof origV4Promise === "function") {
    ;
    instrumentation._getV4PatchCommandPromise = function lynktraceGetV4PatchCommandPromise(...promiseArgs) {
      const patcher = origV4Promise.apply(this, promiseArgs);
      return function(original) {
        const patched = patcher(original);
        return function patchedV4ServerCommand(...args) {
          const [, cmd] = args;
          const currentSpan = import_api.trace.getSpan(import_api.context.active());
          if (!currentSpan && cmd && typeof cmd === "object" && (cmd.createIndexes || cmd.create || cmd.listIndexes || cmd.buildInfo)) {
            return original.apply(this, args);
          }
          return patched.apply(this, args);
        };
      };
    };
  }
  const origV4Callback = instrumentation._getV4PatchCommandCallback;
  if (typeof origV4Callback === "function") {
    ;
    instrumentation._getV4PatchCommandCallback = function lynktraceGetV4PatchCommandCallback(...callbackArgs) {
      const patcher = origV4Callback.apply(this, callbackArgs);
      return function(original) {
        const patched = patcher(original);
        return function patchedV4ServerCommand(ns, cmd, options, callback) {
          const currentSpan = import_api.trace.getSpan(import_api.context.active());
          if (!currentSpan && cmd && typeof cmd === "object" && (cmd.createIndexes || cmd.create || cmd.listIndexes || cmd.buildInfo)) {
            return original.call(this, ns, cmd, options, callback);
          }
          return patched.call(this, ns, cmd, options, callback);
        };
      };
    };
  }
  return instrumentation;
}
var mongodb_default = createMongoDBInstrumentation;
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  OTelMongoDBInstrumentation,
  SUPPRESS_MONGODB_DRIVER_SPANS,
  SUPPRESS_MONGODB_DRIVER_SPANS_LEGACY,
  createMongoDBInstrumentation
});
