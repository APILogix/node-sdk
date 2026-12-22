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
var pino_exports = {};
__export(pino_exports, {
  LynkTracePinoStream: () => LynkTracePinoStream,
  createPinoHooks: () => createPinoHooks,
  createPinoStream: () => createPinoStream,
  pinoTraceMixin: () => pinoTraceMixin
});
module.exports = __toCommonJS(pino_exports);
var import_node_stream = require("node:stream");
var import_node_util = require("node:util");
var import_captureLog = require("../capture/captureLog.js");
var import_context = require("../core/context.js");
const PINO_LEVEL_MAP = Object.freeze({
  10: "trace",
  20: "debug",
  30: "info",
  40: "warning",
  50: "error",
  60: "fatal"
});
function pinoTraceMixin() {
  const traceId = (0, import_context.getTraceId)();
  const spanId = (0, import_context.getSpanId)();
  const result = {};
  if (traceId) {
    result["trace_id"] = traceId;
  }
  if (spanId) {
    result["span_id"] = spanId;
  }
  return result;
}
function minimumLevel(options) {
  const level = options.level?.toLowerCase();
  return { trace: 10, debug: 20, info: 30, warn: 40, warning: 40, error: 50, fatal: 60 }[level ?? "trace"] ?? 10;
}
function createPinoHooks(options = {}) {
  const minimum = minimumLevel(options);
  return {
    logMethod(args, method, level) {
      try {
        if (level >= minimum) {
          const structured = args[0] != null && typeof args[0] === "object";
          const data = structured ? args[0] : void 0;
          const messageArgs = structured ? args.slice(1) : args;
          const message = messageArgs.length ? (0, import_node_util.format)(...messageArgs) : data instanceof Error ? data.message : String(data?.msg ?? data?.message ?? "");
          const severity = PINO_LEVEL_MAP[level] ?? (level >= 50 ? "error" : level >= 40 ? "warning" : "info");
          if (structured) (0, import_captureLog.captureLog)(severity, message, data);
          else (0, import_captureLog.captureLog)(severity, message);
        }
      } catch {
      }
      return method.apply(this, args);
    }
  };
}
class LynkTracePinoStream extends import_node_stream.Writable {
  minimum;
  constructor(options = {}) {
    super({ objectMode: true });
    this.minimum = minimumLevel(options);
  }
  _write(chunk, _encoding, callback) {
    try {
      let record = null;
      if (typeof chunk === "string") {
        const trimmed = chunk.trim();
        if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
          record = JSON.parse(trimmed);
        }
      } else if (Buffer.isBuffer(chunk)) {
        const str = chunk.toString("utf-8").trim();
        if (str.startsWith("{") && str.endsWith("}")) {
          record = JSON.parse(str);
        }
      } else if (typeof chunk === "object" && chunk !== null) {
        record = chunk;
      }
      if (record && typeof record === "object") {
        const rawLevel = record.level;
        if (typeof rawLevel === "number" && rawLevel < this.minimum) {
          callback();
          return;
        }
        let levelStr = "info";
        if (typeof rawLevel === "number") {
          levelStr = PINO_LEVEL_MAP[rawLevel] || (rawLevel >= 50 ? "error" : rawLevel >= 40 ? "warning" : "info");
        } else if (typeof rawLevel === "string") {
          levelStr = rawLevel.toLowerCase() === "warn" ? "warning" : rawLevel.toLowerCase();
        }
        const message = String(record.msg || record.message || "");
        const { level: _l, msg: _m, message: _msg, time: _t, pid: _p, hostname: _h, ...meta } = record;
        if (Object.keys(meta).length > 0) {
          (0, import_captureLog.captureLog)(levelStr, message, meta);
        } else {
          (0, import_captureLog.captureLog)(levelStr, message);
        }
      }
    } catch {
    }
    callback();
  }
}
function createPinoStream(options) {
  return new LynkTracePinoStream(options);
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  LynkTracePinoStream,
  createPinoHooks,
  createPinoStream,
  pinoTraceMixin
});
