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
var captureEvent_exports = {};
__export(captureEvent_exports, {
  captureEvent: () => captureEvent
});
module.exports = __toCommonJS(captureEvent_exports);
var import_event_pipeline = require("../core/event-pipeline.js");
var import_logger = require("../utils/logger.js");
function captureEvent(event) {
  const logger = (0, import_logger.getLogger)();
  try {
    return (0, import_event_pipeline.enqueueEvent)(event);
  } catch (error) {
    logger.error("captureEvent failed unexpectedly", { error });
    const eventId = event && typeof event === "object" && "eventId" in event && typeof event.eventId === "string" ? event.eventId : "unknown";
    return {
      accepted: false,
      eventId,
      reason: "internal_error",
      processed: Promise.resolve(false)
    };
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  captureEvent
});
