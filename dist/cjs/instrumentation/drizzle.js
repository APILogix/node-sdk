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
  active = true;
  captureQueries;
  captureParams;
  constructor(options) {
    this.captureQueries = options?.captureQueries ?? true;
    this.captureParams = options?.captureParams ?? false;
  }
  enable() {
    this.active = true;
  }
  disable() {
    this.active = false;
  }
  logQuery(query, params) {
    if (!this.active) return;
    try {
      const tracer = import_api.trace.getTracer("lynktrace-drizzle");
      const span = tracer.startSpan("drizzle.query", {
        kind: import_api.SpanKind.CLIENT
      });
      span.setAttribute("db.system", "rdbms");
      span.setAttribute("db.orm", "drizzle");
      if (this.captureQueries) {
        span.setAttribute("db.statement", (0, import_safe_wrapper.sanitizeQueryStatement)(query, 2048));
      }
      if (params && params.length > 0) {
        span.setAttribute("db.drizzle.param_count", params.length);
        if (this.captureParams) {
          try {
            span.setAttribute("db.drizzle.params", JSON.stringify(params).slice(0, 1024));
          } catch {
          }
        }
      }
      span.setStatus({ code: import_api.SpanStatusCode.OK });
      span.end();
    } catch {
    }
  }
}
function createDrizzleInstrumentation(enabled, options, captureConfig) {
  if (!enabled) return null;
  const logger = new LynkTraceDrizzleLogger({
    captureQueries: options?.captureQueries ?? captureConfig?.body ?? false,
    captureParams: (options?.captureParams ?? false) && (captureConfig?.body ?? true)
  });
  if (options?.enabled === false) logger.disable();
  return {
    enable: () => logger.enable(),
    disable: () => logger.disable(),
    teardown: () => logger.disable(),
    logger
  };
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  LynkTraceDrizzleLogger,
  createDrizzleInstrumentation
});
