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
var captureMessage_exports = {};
__export(captureMessage_exports, {
  captureMessage: () => captureMessage
});
module.exports = __toCommonJS(captureMessage_exports);
var import_severity = require("../types/severity.js");
var import_captureEvent = require("./captureEvent.js");
var import_logger = require("../utils/logger.js");
var import_context = require("../core/context.js");
var import_time = require("../utils/time.js");
function captureMessage(message, severity = import_severity.Severity.Info, context) {
  const logger = (0, import_logger.getLogger)();
  try {
    const ctx = (0, import_context.getRequestContext)();
    const breadcrumbs = ctx?.breadcrumbs.toArray() ?? [];
    const event = {
      type: "message",
      message,
      severity,
      timestamp: (0, import_time.epochMs)(),
      context,
      breadcrumbs: breadcrumbs.length > 0 ? breadcrumbs : void 0,
      traceId: (0, import_context.getTraceId)(),
      spanId: (0, import_context.getSpanId)()
    };
    (0, import_captureEvent.captureEvent)(event);
  } catch (err) {
    logger.error("captureMessage failed", { error: err });
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  captureMessage
});
