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
var logger_exports = {};
__export(logger_exports, {
  NonBlockingStreamWriter: () => NonBlockingStreamWriter,
  consoleLogger: () => consoleLogger,
  getLogFormat: () => getLogFormat,
  getLogLevel: () => getLogLevel,
  getLogPrefix: () => getLogPrefix,
  getLogger: () => getLogger,
  getLoggerWriterStats: () => getLoggerWriterStats,
  isDebugMode: () => isDebugMode,
  jsonLogger: () => jsonLogger,
  redact: () => redact,
  setDebugMode: () => setDebugMode,
  setLogFormat: () => setLogFormat,
  setLogLevel: () => setLogLevel,
  setLogPrefix: () => setLogPrefix,
  setLogger: () => setLogger,
  stderrDrainer: () => stderrDrainer,
  stdoutDrainer: () => stdoutDrainer,
  warnRateLimited: () => warnRateLimited
});
module.exports = __toCommonJS(logger_exports);
var import_errors = require("../core/errors.js");
var import_node_fs = require("node:fs");
var import_severity = require("../types/severity.js");
var import_api = require("@opentelemetry/api");
let debugMode = false;
let logPrefix = "Lynktrace";
let minimumLogLevel = resolveEnvLogLevel() ?? import_severity.Severity.Info;
function resolveEnvLogLevel() {
  if (typeof process === "undefined" || !process.env) return void 0;
  const raw = process.env["LYNKTRACE_LOG_LEVEL"]?.trim().toLowerCase();
  if (!raw) return void 0;
  if (raw === "debug" || raw === "trace") return import_severity.Severity.Debug;
  if (raw === "info") return import_severity.Severity.Info;
  if (raw === "warn" || raw === "warning") return import_severity.Severity.Warning;
  if (raw === "error") return import_severity.Severity.Error;
  if (raw === "fatal") return import_severity.Severity.Fatal;
  return void 0;
}
const warningLastLoggedAt = /* @__PURE__ */ new Map();
const MAX_WARNING_KEYS = 256;
function warnRateLimited(key, message, windowMs = 6e4) {
  const now = Date.now();
  const last = warningLastLoggedAt.get(key);
  if (last !== void 0 && now - last < windowMs) return;
  if (warningLastLoggedAt.size >= MAX_WARNING_KEYS) {
    const oldest = warningLastLoggedAt.keys().next().value;
    if (oldest !== void 0) warningLastLoggedAt.delete(oldest);
  }
  warningLastLoggedAt.set(key, now);
  getLogger().warn(message);
}
function setDebugMode(enabled) {
  debugMode = enabled;
  minimumLogLevel = enabled ? import_severity.Severity.Debug : resolveEnvLogLevel() ?? import_severity.Severity.Info;
}
function isDebugMode() {
  return debugMode;
}
function setLogLevel(level) {
  minimumLogLevel = level;
}
function getLogLevel() {
  return minimumLogLevel;
}
function setLogPrefix(prefix) {
  logPrefix = prefix;
}
function getLogPrefix() {
  return logPrefix;
}
class NonBlockingStreamWriter {
  getStream;
  maxBufferSize;
  buffer = [];
  isDraining = false;
  droppedCount = 0;
  observedStreams = /* @__PURE__ */ new WeakSet();
  pendingDrain;
  constructor(getStream, maxBufferSize = 256) {
    this.getStream = getStream;
    this.maxBufferSize = maxBufferSize;
  }
  ensureErrorListener(stream) {
    if (!stream || typeof stream.on !== "function") return;
    if (this.observedStreams.has(stream)) return;
    this.observedStreams.add(stream);
    try {
      const onUnavailable = () => {
        if (this.pendingDrain && this.pendingDrain.stream !== stream) return;
        if (!this.pendingDrain && this.getStream() !== stream) return;
        if (this.pendingDrain?.stream === stream) {
          stream.removeListener("drain", this.pendingDrain.listener);
          this.pendingDrain = void 0;
        }
        this.droppedCount += this.buffer.length;
        this.buffer.length = 0;
        this.isDraining = false;
      };
      stream.on("error", onUnavailable);
      stream.on("close", onUnavailable);
    } catch {
    }
  }
  write(line, isCritical = false) {
    const formatted = line.endsWith("\n") ? line : line + "\n";
    const stream = this.getStream();
    this.ensureErrorListener(stream);
    if (this.pendingDrain && this.pendingDrain.stream !== stream) {
      this.pendingDrain.stream.removeListener("drain", this.pendingDrain.listener);
      this.pendingDrain = void 0;
      this.isDraining = false;
      this.drainChunk();
    }
    if (!this.isDraining && this.buffer.length === 0) {
      try {
        const canContinue = stream.write(formatted);
        if (canContinue === false) {
          this.startDraining(stream);
        }
        return;
      } catch {
        return;
      }
    }
    if (this.buffer.length < this.maxBufferSize) {
      this.buffer.push(formatted);
    } else if (isCritical) {
      this.buffer.shift();
      this.buffer.push(formatted);
      this.droppedCount++;
    } else {
      this.droppedCount++;
    }
  }
  startDraining(stream) {
    if (this.isDraining) return;
    this.isDraining = true;
    const onDrain = () => {
      this.pendingDrain = void 0;
      this.drainChunk();
    };
    try {
      if (typeof stream.once === "function") {
        this.pendingDrain = { stream, listener: onDrain };
        stream.once("drain", onDrain);
      } else {
        setImmediate(onDrain);
      }
    } catch {
      this.isDraining = false;
    }
  }
  drainChunk() {
    const stream = this.getStream();
    try {
      while (this.buffer.length > 0) {
        const item = this.buffer.shift();
        const canContinue = stream.write(item);
        if (canContinue === false) {
          if (typeof stream.once === "function") {
            const listener = () => {
              this.pendingDrain = void 0;
              this.drainChunk();
            };
            this.pendingDrain = { stream, listener };
            stream.once("drain", listener);
          } else {
            setImmediate(() => this.drainChunk());
          }
          return;
        }
      }
    } catch {
      this.buffer.length = 0;
    } finally {
      if (this.buffer.length === 0) {
        this.isDraining = false;
      }
    }
  }
  flushSync() {
    const stream = this.getStream();
    if (this.pendingDrain) this.pendingDrain.stream.removeListener("drain", this.pendingDrain.listener);
    this.pendingDrain = void 0;
    while (this.buffer.length > 0) {
      const item = this.buffer.shift();
      try {
        const fd = stream.fd;
        if (typeof fd === "number") {
          const bytes = Buffer.from(item);
          let offset = 0;
          while (offset < bytes.length) {
            const written = (0, import_node_fs.writeSync)(fd, bytes, offset, bytes.length - offset);
            if (written <= 0) break;
            offset += written;
          }
        } else stream.write(item);
      } catch {
      }
    }
    this.isDraining = false;
  }
  getDroppedCount() {
    return this.droppedCount;
  }
  getBufferSize() {
    return this.buffer.length;
  }
  reset() {
    if (this.pendingDrain) this.pendingDrain.stream.removeListener("drain", this.pendingDrain.listener);
    this.pendingDrain = void 0;
    this.buffer = [];
    this.isDraining = false;
    this.droppedCount = 0;
  }
}
const stdoutDrainer = new NonBlockingStreamWriter(() => process.stdout, 256);
const stderrDrainer = new NonBlockingStreamWriter(() => process.stderr, 256);
function writeStdout(line, isCritical = false) {
  stdoutDrainer.write(line, isCritical);
}
function writeStderr(line, isCritical = true) {
  stderrDrainer.write(line, isCritical);
}
function getLoggerWriterStats() {
  return {
    stdoutDrops: stdoutDrainer.getDroppedCount(),
    stderrDrops: stderrDrainer.getDroppedCount()
  };
}
const SENSITIVE_KEY_PATTERN = /api[-_]?key|api[-_]?secret|authorization|cookie|token|password|secret|credential/i;
function redact(value, depth = 0, seen = /* @__PURE__ */ new WeakSet()) {
  if (depth > 6) return "[max depth]";
  if (typeof value === "string") return redactString(value);
  if (!value || typeof value !== "object") return value;
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    return `[Buffer:${value.byteLength}b]`;
  }
  if (value instanceof Date) return value.toISOString();
  if (value instanceof RegExp) return value.toString();
  if (seen.has(value)) return "[Circular]";
  seen.add(value);
  if (Array.isArray(value)) {
    const maxItems = Math.min(value.length, 30);
    const out = new Array(maxItems);
    for (let i = 0; i < maxItems; i++) {
      out[i] = redact(value[i], depth + 1, seen);
    }
    if (value.length > maxItems) out.push(`...(+${value.length - maxItems} items)`);
    seen.delete(value);
    return out;
  }
  if (value instanceof Error) {
    const errObj = value instanceof import_errors.SDKError ? {
      name: value.name,
      message: redactString(value.message),
      code: value.code,
      context: redact(value.context, depth + 1, seen),
      stack: value.stack
    } : {
      name: value.name,
      message: redactString(value.message),
      stack: value.stack
    };
    seen.delete(value);
    return errObj;
  }
  const redacted = {};
  const keys = Object.keys(value);
  const limit = Math.min(keys.length, 30);
  for (let i = 0; i < limit; i++) {
    const key = keys[i];
    const nestedValue = value[key];
    redacted[key] = SENSITIVE_KEY_PATTERN.test(key) ? "[REDACTED]" : redact(nestedValue, depth + 1, seen);
  }
  if (keys.length > limit) {
    redacted["__truncatedKeys"] = keys.length - limit;
  }
  seen.delete(value);
  return redacted;
}
function redactString(value) {
  return value.replace(/authorization=Bearer\s+([^&\s]+)/gi, "authorization=Bearer [REDACTED]").replace(/(api[-_]?key|token|authorization|password|secret)=([^&\s]+)/gi, "$1=[REDACTED]").replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/g, "Bearer [REDACTED]");
}
const MAX_LOG_CONTEXT_BYTES = 16 * 1024;
function formatContext(context) {
  if (!context || Object.keys(context).length === 0) return "";
  try {
    const safe = redact(context);
    const serialized = JSON.stringify(safe);
    if (serialized.length > MAX_LOG_CONTEXT_BYTES) {
      const truncated = serialized.slice(0, MAX_LOG_CONTEXT_BYTES);
      return ` ${truncated}...[truncated:${serialized.length}b]`;
    }
    return " " + serialized;
  } catch {
    return " [unserializable context]";
  }
}
function stripPrefix(message) {
  if (message.startsWith(`[${logPrefix}]`)) {
    return message.slice(logPrefix.length + 2).trim();
  }
  return message.replace(/^\[(Lynktrace|LynkTrace|Pulse|Telemetry|APM|SDK)\]\s*/i, "").trim();
}
const consoleLogger = {
  trace(message, context) {
    if (!(0, import_severity.doesSeverityMeetThreshold)(import_severity.Severity.Debug, minimumLogLevel)) return;
    writeStdout(`[${logPrefix}] TRACE: ${stripPrefix(message)}${formatContext(context)}`, false);
  },
  debug(message, context) {
    if (!(0, import_severity.doesSeverityMeetThreshold)(import_severity.Severity.Debug, minimumLogLevel)) return;
    writeStdout(`[${logPrefix}] DEBUG: ${stripPrefix(message)}${formatContext(context)}`, false);
  },
  info(message, context) {
    if (!(0, import_severity.doesSeverityMeetThreshold)(import_severity.Severity.Info, minimumLogLevel)) return;
    writeStdout(`[${logPrefix}] INFO: ${stripPrefix(message)}${formatContext(context)}`, false);
  },
  warn(message, context) {
    if (!(0, import_severity.doesSeverityMeetThreshold)(import_severity.Severity.Warning, minimumLogLevel)) return;
    writeStderr(`[${logPrefix}] WARN: ${stripPrefix(message)}${formatContext(context)}`, true);
  },
  error(message, context) {
    if (!(0, import_severity.doesSeverityMeetThreshold)(import_severity.Severity.Error, minimumLogLevel)) return;
    writeStderr(`[${logPrefix}] ERROR: ${stripPrefix(message)}${formatContext(context)}`, true);
  },
  fatal(message, context) {
    if (!(0, import_severity.doesSeverityMeetThreshold)(import_severity.Severity.Fatal, minimumLogLevel)) return;
    writeStderr(`[${logPrefix}] FATAL: ${stripPrefix(message)}${formatContext(context)}`, true);
  }
};
function getActiveTraceContext() {
  try {
    const activeSpan = import_api.trace.getActiveSpan();
    if (activeSpan) {
      const ctx = activeSpan.spanContext();
      return { traceId: ctx.traceId, spanId: ctx.spanId };
    }
  } catch {
  }
  return {};
}
const SEVERITY_NUMBER_MAP = Object.freeze({
  trace: 1,
  debug: 5,
  info: 9,
  warn: 13,
  warning: 13,
  error: 17,
  fatal: 21
});
const jsonLogger = {
  trace(message, context) {
    if (!(0, import_severity.doesSeverityMeetThreshold)(import_severity.Severity.Debug, minimumLogLevel)) return;
    emitJsonLog("trace", message, context);
  },
  debug(message, context) {
    if (!(0, import_severity.doesSeverityMeetThreshold)(import_severity.Severity.Debug, minimumLogLevel)) return;
    emitJsonLog("debug", message, context);
  },
  info(message, context) {
    if (!(0, import_severity.doesSeverityMeetThreshold)(import_severity.Severity.Info, minimumLogLevel)) return;
    emitJsonLog("info", message, context);
  },
  warn(message, context) {
    if (!(0, import_severity.doesSeverityMeetThreshold)(import_severity.Severity.Warning, minimumLogLevel)) return;
    emitJsonLog("warn", message, context);
  },
  error(message, context) {
    if (!(0, import_severity.doesSeverityMeetThreshold)(import_severity.Severity.Error, minimumLogLevel)) return;
    emitJsonLog("error", message, context);
  },
  fatal(message, context) {
    if (!(0, import_severity.doesSeverityMeetThreshold)(import_severity.Severity.Fatal, minimumLogLevel)) return;
    emitJsonLog("fatal", message, context);
  }
};
function emitJsonLog(level, message, context) {
  const trace = getActiveTraceContext();
  const now = /* @__PURE__ */ new Date();
  const entry = {
    timestamp: now.toISOString(),
    timestamp_ms: now.getTime(),
    level,
    severity_number: SEVERITY_NUMBER_MAP[level] ?? 9,
    logger: logPrefix,
    message: stripPrefix(message)
  };
  if (trace.traceId) {
    entry["trace.id"] = trace.traceId;
    entry["trace_id"] = trace.traceId;
  }
  if (trace.spanId) {
    entry["span.id"] = trace.spanId;
    entry["span_id"] = trace.spanId;
  }
  if (context && Object.keys(context).length > 0) {
    try {
      const safe = redact(context);
      const serialized = JSON.stringify(safe);
      if (serialized.length > MAX_LOG_CONTEXT_BYTES) {
        entry["context"] = "[truncated]";
        entry["contextSize"] = serialized.length;
      } else {
        entry["context"] = safe;
      }
    } catch {
      entry["context"] = "[unserializable]";
    }
  }
  const isCritical = level === "error" || level === "fatal" || level === "warn";
  const writer = isCritical ? writeStderr : writeStdout;
  try {
    writer(JSON.stringify(entry), isCritical);
  } catch {
    writer(`{"timestamp":"${entry["timestamp"]}","level":"${level}","message":"${message}","error":"log_serialization_failed"}`, isCritical);
  }
}
let currentLogFormat = "text";
function setLogFormat(format) {
  currentLogFormat = format;
  activeLogger = format === "json" ? jsonLogger : consoleLogger;
}
function getLogFormat() {
  return currentLogFormat;
}
let activeLogger = consoleLogger;
function setLogger(logger) {
  activeLogger = logger ?? (currentLogFormat === "json" ? jsonLogger : consoleLogger);
}
function getLogger() {
  return activeLogger;
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  NonBlockingStreamWriter,
  consoleLogger,
  getLogFormat,
  getLogLevel,
  getLogPrefix,
  getLogger,
  getLoggerWriterStats,
  isDebugMode,
  jsonLogger,
  redact,
  setDebugMode,
  setLogFormat,
  setLogLevel,
  setLogPrefix,
  setLogger,
  stderrDrainer,
  stdoutDrainer,
  warnRateLimited
});
