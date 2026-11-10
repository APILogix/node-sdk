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
var drizzle_exports = {};
__export(drizzle_exports, {
  LynkTraceDrizzleLogger: () => LynkTraceDrizzleLogger,
  createDrizzleInstrumentation: () => createDrizzleInstrumentation
});
module.exports = __toCommonJS(drizzle_exports);
var import_api = require("@opentelemetry/api");
var import_safe_wrapper = require("./safe-wrapper.js");
class LynkTraceDrizzleLogger {
  logQuery(query, params) {
    try {
      const activeSpan = import_api.trace.getActiveSpan();
      if (activeSpan) {
        activeSpan.setAttribute("db.orm", "drizzle");
        activeSpan.setAttribute("db.statement", (0, import_safe_wrapper.sanitizeQueryStatement)(query, 2048));
        if (params && params.length > 0) {
          activeSpan.setAttribute("db.drizzle.param_count", params.length);
        }
      }
    } catch {
    }
  }
}
function createDrizzleInstrumentation(enabled, _options, _captureConfig) {
  if (!enabled) return null;
  const logger = new LynkTraceDrizzleLogger();
  let active = true;
  return {
    enable: () => {
      active = true;
    },
    disable: () => {
      active = false;
    },
    teardown: () => {
      active = false;
    },
    logger
  };
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  LynkTraceDrizzleLogger,
  createDrizzleInstrumentation
});
