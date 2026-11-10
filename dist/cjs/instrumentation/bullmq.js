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
var bullmq_exports = {};
__export(bullmq_exports, {
  OTelBullMQInstrumentation: () => import_opentelemetry_instrumentation_bullmq.BullMQInstrumentation,
  createBullMQInstrumentation: () => createBullMQInstrumentation,
  default: () => bullmq_default
});
module.exports = __toCommonJS(bullmq_exports);
var import_opentelemetry_instrumentation_bullmq = require("opentelemetry-instrumentation-bullmq");
function createBullMQInstrumentation(enabled, mergedOptions, captureConfig) {
  if (!enabled) {
    return null;
  }
  const captureBody = captureConfig?.body ?? false;
  const instrumentationOptions = {
    enabled: true,
    captureJobData: mergedOptions?.captureJobData ?? captureBody,
    captureWorkerEvents: mergedOptions?.captureWorkerEvents ?? true,
    captureQueueEvents: mergedOptions?.captureQueueEvents ?? false,
    maxJobDataSize: mergedOptions?.maxJobDataSize ?? 1024,
    ...mergedOptions?.emitCreateSpansForBulk !== void 0 ? { emitCreateSpansForBulk: mergedOptions.emitCreateSpansForBulk } : {},
    ...mergedOptions?.emitCreateSpansForFlow !== void 0 ? { emitCreateSpansForFlow: mergedOptions.emitCreateSpansForFlow } : {},
    ...mergedOptions?.requireParentSpanForPublish !== void 0 ? { requireParentSpanForPublish: mergedOptions.requireParentSpanForPublish } : {}
  };
  return new import_opentelemetry_instrumentation_bullmq.BullMQInstrumentation(instrumentationOptions);
}
var bullmq_default = createBullMQInstrumentation;
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  OTelBullMQInstrumentation,
  createBullMQInstrumentation
});
