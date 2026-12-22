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
var winston_exports = {};
__export(winston_exports, {
  LynkTraceWinstonTransport: () => LynkTraceWinstonTransport,
  createWinstonTransport: () => createWinstonTransport
});
module.exports = __toCommonJS(winston_exports);
var import_node_stream = require("node:stream");
var import_captureLog = require("../capture/captureLog.js");
var import_context = require("../core/context.js");
class LynkTraceWinstonTransport extends import_node_stream.Writable {
  name = "lynktrace";
  level;
  silent;
  constructor(options = {}) {
    super({ objectMode: true });
    this.level = options.level ?? "info";
    this.silent = options.silent ?? false;
  }
  log(info, next) {
    if (this.silent) {
      if (typeof next === "function") next();
      return;
    }
    try {
      const traceId = (0, import_context.getTraceId)();
      const spanId = (0, import_context.getSpanId)();
      if (traceId && info && typeof info === "object") {
        if (!info.traceId && !info["trace.id"] && !info.trace_id) {
          info.traceId = traceId;
        }
      }
      if (spanId && info && typeof info === "object") {
        if (!info.spanId && !info["span.id"] && !info.span_id) {
          info.spanId = spanId;
        }
      }
      if (info && typeof info === "object") {
        const level = String(info.level || "info");
        const message = String(info.message || "");
        const { level: _l, message: _m, ...meta } = info;
        if (Object.keys(meta).length > 0) {
          (0, import_captureLog.captureLog)(level, message, meta);
        } else {
          (0, import_captureLog.captureLog)(level, message);
        }
      } else if (typeof info === "string") {
        (0, import_captureLog.captureLog)("info", info);
      }
    } catch {
    }
    if (typeof next === "function") next();
  }
  _write(chunk, _encoding, callback) {
    this.log(chunk, callback);
  }
}
function createWinstonTransport(options) {
  return new LynkTraceWinstonTransport(options);
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  LynkTraceWinstonTransport,
  createWinstonTransport
});
