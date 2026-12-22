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
var worker_context_exports = {};
__export(worker_context_exports, {
  createWorkerData: () => createWorkerData,
  extractWorkerContext: () => extractWorkerContext,
  serializeContext: () => serializeContext
});
module.exports = __toCommonJS(worker_context_exports);
var import_api = require("@opentelemetry/api");
var import_context = require("./context.js");
function serializeContext() {
  const activeSpan = import_api.trace.getActiveSpan();
  const spanContext = activeSpan?.spanContext();
  if (!spanContext) {
    return null;
  }
  const requestContext = (0, import_context.getRequestContext)();
  return {
    traceId: spanContext.traceId,
    spanId: spanContext.spanId,
    traceFlags: spanContext.traceFlags,
    traceState: spanContext.traceState?.serialize(),
    requestId: requestContext?.requestId,
    sessionId: requestContext?.sessionId,
    tenantId: requestContext?.extra?.["tenantId"]
  };
}
function createWorkerData(additionalData) {
  const serialized = serializeContext();
  return {
    ...additionalData,
    __lynktraceContext: serialized,
    __pulseContext: serialized
  };
}
function extractWorkerContext(workerData) {
  const ctx = workerData["__lynktraceContext"] ?? workerData["__pulseContext"];
  if (!ctx || typeof ctx !== "object") return null;
  return ctx;
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  createWorkerData,
  extractWorkerContext,
  serializeContext
});
