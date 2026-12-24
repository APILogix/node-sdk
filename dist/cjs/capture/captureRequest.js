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
var captureRequest_exports = {};
__export(captureRequest_exports, {
  captureRequest: () => captureRequest
});
module.exports = __toCommonJS(captureRequest_exports);
var import_captureEvent = require("./captureEvent.js");
var import_logger = require("../utils/logger.js");
var import_api = require("@opentelemetry/api");
var import_context = require("../core/context.js");
function captureRequest(event) {
  const logger = (0, import_logger.getLogger)();
  try {
    if (event.type === "request" && event.requestId && event.traceId && event.spanId) {
      (0, import_captureEvent.captureEvent)(event);
      return;
    }
    const activeSpan = import_api.trace.getActiveSpan();
    const ctx = (0, import_context.getRequestContext)();
    const traceId = event.traceId ?? activeSpan?.spanContext().traceId ?? ctx?.traceId ?? (0, import_context.getTraceId)();
    const spanId = event.spanId ?? activeSpan?.spanContext().spanId ?? ctx?.spanId ?? (0, import_context.getSpanId)();
    const requestId = event.requestId || ctx?.requestId;
    const enriched = {
      ...event,
      type: "request",
      ...traceId ? { traceId } : {},
      ...spanId ? { spanId } : {},
      ...requestId ? { requestId } : {}
    };
    (0, import_captureEvent.captureEvent)(enriched);
  } catch (err) {
    logger.error("captureRequest failed", {
      error: err,
      requestId: event.requestId,
      endpoint: event.url
    });
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  captureRequest
});
