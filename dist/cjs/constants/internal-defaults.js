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
var internal_defaults_exports = {};
__export(internal_defaults_exports, {
  ERROR_DEFAULTS: () => ERROR_DEFAULTS,
  LOGGING_DEFAULTS: () => LOGGING_DEFAULTS,
  PROFILING_DEFAULTS: () => PROFILING_DEFAULTS,
  TRACING_DEFAULTS: () => TRACING_DEFAULTS
});
module.exports = __toCommonJS(internal_defaults_exports);
const ERROR_DEFAULTS = Object.freeze({
  captureUnhandledRejections: true,
  captureUncaughtExceptions: true,
  captureConsoleErrors: true,
  /** Node-side `Error.stackTraceLimit` — frames beyond this are dropped. */
  stackTraceLimit: 50,
  /** Whether to read source files and attach surrounding lines to stack frames. */
  attachSourceContext: false,
  grouping: Object.freeze({
    enabled: true,
    normalizePaths: true
  })
});
const LOGGING_DEFAULTS = Object.freeze({
  enabled: true,
  captureConsole: true,
  /** Log levels to forward to telemetry. Anything outside this list is ignored. */
  levels: ["debug", "info", "warning", "warn", "error", "fatal"],
  /** Truncate log messages above this many bytes. */
  maxLogSize: 32 * 1024
});
const PROFILING_DEFAULTS = Object.freeze({
  cpu: true,
  heap: true,
  /** Hard upper bound on a single profile duration. */
  maxDurationMs: 3e4,
  /** Continuous wall-clock profiling defaults */
  continuous: false,
  continuousIntervalMs: 6e4,
  continuousSampleRateHz: 99,
  sampleIntervalMicroseconds: 10100,
  coolingIntervalMs: 0
});
const TRACING_DEFAULTS = Object.freeze({
  /**
   * Hard upper bound on spans within a single trace. Independent of
   * `LimitsConfig.maxSpansPerTrace`, which is a tenant-level cap; this
   * is the SDK-level safety stop.
   */
  maxSpansPerTrace: 5e3,
  /** Per-span attribute count cap (mirrors `LimitsConfig.maxSpanAttributes`). */
  maxSpanAttributes: 200,
  /** Maximum wall-clock duration of a single trace before it is force-finished. */
  maxTraceDurationMs: 5 * 60 * 1e3,
  /** W3C TraceContext / Baggage propagation toggles — all on by default. */
  propagation: Object.freeze({
    w3c: true,
    baggage: true,
    b3: false
  })
});
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  ERROR_DEFAULTS,
  LOGGING_DEFAULTS,
  PROFILING_DEFAULTS,
  TRACING_DEFAULTS
});
