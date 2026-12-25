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
var logging_subsystem_exports = {};
__export(logging_subsystem_exports, {
  LogRateLimiter: () => LogRateLimiter,
  LoggingSubsystem: () => LoggingSubsystem
});
module.exports = __toCommonJS(logging_subsystem_exports);
var import_internal_defaults = require("../constants/internal-defaults.js");
var import_logger = require("../utils/logger.js");
var import_context = require("../core/context.js");
var import_security_scrubber = require("../processors/security-scrubber.js");
var import_entitlement_gate = require("../core/entitlement-gate.js");
var import_sdk_console = require("../utils/sdk-console.js");
var import_severity = require("../types/severity.js");
const WRAPPER_MARKER = /* @__PURE__ */ Symbol.for("lynktrace.logging-subsystem.wrapper");
const WRAPPER_MARKER_LEGACY = /* @__PURE__ */ Symbol.for("pulse-sdk.logging-subsystem.wrapper");
const SEVERITY_NUMBER_MAP = Object.freeze({
  trace: 1,
  debug: 5,
  info: 9,
  warn: 13,
  warning: 13,
  error: 17,
  fatal: 21
});
class LogRateLimiter {
  tokens;
  capacity;
  refillRatePerMs;
  lastRefill;
  constructor(capacity = 1e3, refillPerSecond = 500) {
    this.capacity = capacity;
    this.tokens = capacity;
    this.refillRatePerMs = refillPerSecond / 1e3;
    this.lastRefill = Date.now();
  }
  tryConsume(count = 1) {
    const now = Date.now();
    const elapsed = now - this.lastRefill;
    if (elapsed > 0) {
      this.tokens = Math.min(this.capacity, this.tokens + elapsed * this.refillRatePerMs);
      this.lastRefill = now;
    }
    if (this.tokens >= count) {
      this.tokens -= count;
      return true;
    }
    return false;
  }
  reset() {
    this.tokens = this.capacity;
    this.lastRefill = Date.now();
  }
}
class LoggingSubsystem {
  static instance = null;
  static captureReentry = false;
  config;
  emitter;
  metadata;
  originals = /* @__PURE__ */ new Map();
  wrappers = /* @__PURE__ */ new Map();
  intercepted = false;
  destroyed = false;
  rateLimiter = new LogRateLimiter(1e3, 500);
  rateLimitDrops = 0;
  constructor(config, emitter, metadata) {
    this.config = resolveLoggingConfig(config);
    this.emitter = emitter;
    this.metadata = metadata;
  }
  static initialize(config, emitter, metadata) {
    LoggingSubsystem.instance?.destroy();
    LoggingSubsystem.instance = new LoggingSubsystem(config, emitter, metadata);
    return LoggingSubsystem.instance;
  }
  static getInstance() {
    return LoggingSubsystem.instance;
  }
  updateMetadata(metadata) {
    this.metadata = metadata;
  }
  start() {
    if (this.intercepted || this.destroyed || !this.config.enabled) return;
    if (this.config.captureConsole) this.installInterceptors();
    (0, import_logger.getLogger)().debug("[LoggingSubsystem] Started");
  }
  stop() {
    this.removeInterceptors();
    (0, import_logger.getLogger)().debug("[LoggingSubsystem] Stopped");
  }
  captureLog(level, message, args, loggerSource = "custom", attributes) {
    if (this.destroyed || !this.config.enabled || !import_entitlement_gate.EntitlementGate.isAllowed("logging") || !this.isLevelAllowed(level)) return;
    if (!this.rateLimiter.tryConsume(1)) {
      this.rateLimitDrops++;
      return;
    }
    const truncatedMsg = this.truncateMessage(message);
    const normalizedLevel = level.toLowerCase();
    try {
      const bLevel = normalizedLevel === "warn" || normalizedLevel === "warning" ? import_severity.Severity.Warning : normalizedLevel === "error" || normalizedLevel === "fatal" ? import_severity.Severity.Error : normalizedLevel === "debug" || normalizedLevel === "trace" ? import_severity.Severity.Debug : import_severity.Severity.Info;
      (0, import_context.addBreadcrumb)({
        category: loggerSource || "log",
        message: truncatedMsg,
        level: bLevel,
        ...attributes && Object.keys(attributes).length > 0 ? { data: attributes } : {}
      });
    } catch {
    }
    const severityNumber = SEVERITY_NUMBER_MAP[normalizedLevel] ?? 9;
    const event = {
      type: "log",
      level: normalizedLevel,
      message: truncatedMsg,
      timestamp: Date.now(),
      requestId: (0, import_context.getRequestContext)()?.requestId,
      traceId: (0, import_context.getTraceId)(),
      spanId: (0, import_context.getSpanId)(),
      metadata: this.metadata,
      logger: loggerSource,
      severityNumber,
      ...args?.length ? { args: this.scrubLogArgs(args.slice(0, 10)) } : {},
      ...attributes ? { attributes } : {}
    };
    this.emitter(event);
  }
  /** Apply a validated complete snapshot selected by ConfigManager. */
  handleConfigChange(config) {
    if (this.destroyed) return;
    const previous = this.config;
    const current = resolveLoggingConfig(config);
    const wasIntercepting = previous.enabled && previous.captureConsole;
    const shouldIntercept = current.enabled && current.captureConsole;
    this.config = current;
    if (!wasIntercepting && shouldIntercept) this.installInterceptors();
    else if (wasIntercepting && !shouldIntercept) this.removeInterceptors();
  }
  getRateLimitDrops() {
    return this.rateLimitDrops;
  }
  resetRateLimiter() {
    this.rateLimiter.reset();
    this.rateLimitDrops = 0;
  }
  scrubLogArgs(args) {
    const scrubber = import_security_scrubber.SecurityScrubber.getInstance();
    if (!scrubber) return args;
    return args.map((arg) => scrubber.scrubValue(arg));
  }
  isLevelAllowed(level) {
    const norm = level.toLowerCase();
    return this.config.levels.includes(norm) || norm === "warning" && this.config.levels.includes("warn");
  }
  truncateMessage(message) {
    if (!message || message.length <= this.config.maxLogSize) return message || "";
    return `${message.slice(0, this.config.maxLogSize)}\u2026 [truncated]`;
  }
  installInterceptors() {
    if (this.intercepted || this.destroyed || !this.config.enabled) return;
    const levels = ["log", "info", "warn", "error", "debug"];
    const consoleMethods = console;
    const logger = (0, import_logger.getLogger)();
    for (const level of levels) {
      const current = consoleMethods[level];
      if (typeof current !== "function") continue;
      if (isMarkedWrapper(current)) {
        logger.warn(
          `[LoggingSubsystem] console.${level} is already wrapped by LynkTrace telemetry; skipping install`
        );
        continue;
      }
      const original = current;
      this.originals.set(level, original);
      const wrapper = (...args) => {
        if (LoggingSubsystem.captureReentry) {
          return original.apply(console, args);
        }
        LoggingSubsystem.captureReentry = true;
        try {
          original.apply(console, args);
          if (args.some(import_sdk_console.isSdkConsoleBypass)) return;
          const mappedLevel = level === "log" ? "info" : level === "warn" ? "warning" : level;
          if (this.isLevelAllowed(mappedLevel) && !this.destroyed && this.config.enabled) {
            const shallowArgs = args.length > 0 ? args.slice(0, 10) : void 0;
            let message;
            if (args.length === 0) {
              message = "";
            } else if (typeof args[0] === "string") {
              message = args[0];
              if (args.length > 1) {
                message += " " + fastFormatArgs(args.slice(1, 4));
              }
            } else {
              message = fastFormatArgs(args.slice(0, 3));
            }
            this.captureLog(mappedLevel, message, shallowArgs, "console");
          }
        } catch {
        } finally {
          LoggingSubsystem.captureReentry = false;
        }
      };
      wrapper[WRAPPER_MARKER] = true;
      wrapper[WRAPPER_MARKER_LEGACY] = true;
      this.wrappers.set(level, wrapper);
      consoleMethods[level] = wrapper;
    }
    this.intercepted = true;
  }
  removeInterceptors() {
    if (!this.intercepted) return;
    const consoleMethods = console;
    for (const [level, original] of this.originals) {
      if (consoleMethods[level] === this.wrappers.get(level)) consoleMethods[level] = original;
    }
    this.originals.clear();
    this.wrappers.clear();
    this.intercepted = false;
  }
  destroy() {
    this.stop();
    this.destroyed = true;
    if (LoggingSubsystem.instance === this) LoggingSubsystem.instance = null;
  }
  static reset() {
    LoggingSubsystem.instance?.destroy();
  }
}
function resolveLoggingConfig(config) {
  const remoteLogs = config.logs;
  return {
    enabled: remoteLogs?.enabled ?? config.features.logging,
    captureConsole: remoteLogs?.captureConsole ?? import_internal_defaults.LOGGING_DEFAULTS.captureConsole,
    levels: remoteLogs?.levels ?? import_internal_defaults.LOGGING_DEFAULTS.levels,
    maxLogSize: remoteLogs?.maxLogSize ?? import_internal_defaults.LOGGING_DEFAULTS.maxLogSize
  };
}
function isMarkedWrapper(fn) {
  return fn[WRAPPER_MARKER] === true || fn[WRAPPER_MARKER_LEGACY] === true;
}
function fastFormatArgs(args) {
  const parts = [];
  for (let i = 0; i < args.length; i++) {
    const val = args[i];
    if (typeof val === "string") {
      parts.push(val);
    } else if (typeof val === "number" || typeof val === "boolean" || val === null || val === void 0) {
      parts.push(String(val));
    } else if (val instanceof Error) {
      parts.push(`${val.name}: ${val.message}`);
    } else if (typeof val === "object") {
      try {
        const str = JSON.stringify(val);
        parts.push(str.length > 512 ? str.slice(0, 512) + "..." : str);
      } catch {
        parts.push("[Object]");
      }
    } else {
      parts.push(String(val));
    }
  }
  return parts.join(" ");
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  LogRateLimiter,
  LoggingSubsystem
});
