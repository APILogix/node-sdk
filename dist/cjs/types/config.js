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
var config_exports = {};
__export(config_exports, {
  ConfigState: () => ConfigState,
  REMOTE_CONFIG_SCHEMA_VERSION: () => REMOTE_CONFIG_SCHEMA_VERSION,
  isBackoffStrategy: () => isBackoffStrategy,
  isCompressionType: () => isCompressionType,
  isMemoryLimit: () => isMemoryLimit,
  isNormalizedRemoteConfig: () => isNormalizedRemoteConfig,
  isOverflowStrategy: () => isOverflowStrategy,
  isRawRemoteConfig: () => isRawRemoteConfig,
  isRoutePriority: () => isRoutePriority,
  isTransportRouteName: () => isTransportRouteName,
  sdkInitOptionsSchema: () => sdkInitOptionsSchema
});
module.exports = __toCommonJS(config_exports);
var import_zod = require("zod");
const REMOTE_CONFIG_SCHEMA_VERSION = 1;
var ConfigState = /* @__PURE__ */ ((ConfigState2) => {
  ConfigState2["Pending"] = "pending";
  ConfigState2["Live"] = "live";
  ConfigState2["Fallback"] = "fallback";
  ConfigState2["Destroyed"] = "destroyed";
  return ConfigState2;
})(ConfigState || {});
const VALID_ROUTE_NAMES = /* @__PURE__ */ new Set([
  "traces",
  "requests",
  "spans",
  "errors",
  "metrics",
  "logs",
  "profiles",
  "events",
  "crons"
]);
function isNormalizedRemoteConfig(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const c = value;
  return (typeof c["schemaVersion"] === "number" || c["schemaVersion"] === void 0) && (typeof c["schemaVersion"] !== "number" || c["schemaVersion"] >= 1) && c["sdk"] !== null && typeof c["sdk"] === "object" && c["features"] !== null && typeof c["features"] === "object" && c["sampling"] !== null && typeof c["sampling"] === "object" && c["transport"] !== null && typeof c["transport"] === "object" && c["limits"] !== null && typeof c["limits"] === "object" && c["killswitches"] !== null && typeof c["killswitches"] === "object" && c["privacy"] !== null && typeof c["privacy"] === "object" && (typeof c["instrumentation"] === "boolean" || c["instrumentation"] !== null && typeof c["instrumentation"] === "object") && c["entitlements"] !== null && typeof c["entitlements"] === "object" && c["meta"] !== null && typeof c["meta"] === "object";
}
function isRawRemoteConfig(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function isTransportRouteName(name) {
  return VALID_ROUTE_NAMES.has(name);
}
function isCompressionType(comp) {
  return comp === "gzip" || comp === "none";
}
function isRoutePriority(prio) {
  return prio === "critical" || prio === "high" || prio === "normal" || prio === "low";
}
function isOverflowStrategy(strat) {
  return strat === "drop_oldest" || strat === "drop_newest";
}
function isBackoffStrategy(strat) {
  return strat === "exponential" || strat === "linear" || strat === "fixed";
}
function isMemoryLimit(mem) {
  return mem === "auto" || typeof mem === "number" && Number.isFinite(mem) && mem > 0;
}
const sdkInitOptionsSchema = import_zod.z.object({
  apiKey: import_zod.z.string().trim().min(1, "apiKey is required"),
  mode: import_zod.z.enum(["full", "light"]).optional(),
  tailSampling: import_zod.z.boolean().optional(),
  otlpTraces: import_zod.z.object({
    url: import_zod.z.string().url().refine((value) => /^https?:\/\//i.test(value), "OTLP requires HTTP or HTTPS"),
    headers: import_zod.z.record(import_zod.z.string(), import_zod.z.string()).optional()
  }).strict().optional(),
  otlpMetrics: import_zod.z.object({
    url: import_zod.z.string().url().refine((value) => /^https?:\/\//i.test(value), "OTLP requires HTTP or HTTPS"),
    headers: import_zod.z.record(import_zod.z.string(), import_zod.z.string()).optional()
  }).strict().optional(),
  otlpLogs: import_zod.z.object({
    url: import_zod.z.string().url().refine((value) => /^https?:\/\//i.test(value), "OTLP requires HTTP or HTTPS"),
    headers: import_zod.z.record(import_zod.z.string(), import_zod.z.string()).optional()
  }).strict().optional(),
  environment: import_zod.z.string().trim().min(1).max(128).optional(),
  region: import_zod.z.string().trim().min(1).max(128).optional(),
  serverName: import_zod.z.string().trim().min(1).max(255).optional(),
  resourceAttributes: import_zod.z.record(import_zod.z.string().max(128), import_zod.z.union([import_zod.z.string().max(1024), import_zod.z.number().finite(), import_zod.z.boolean()])).refine((value) => Object.keys(value).length <= 64, "At most 64 resource attributes are supported").readonly().optional(),
  resourceDetection: import_zod.z.object({ cloudMetadata: import_zod.z.boolean().optional(), timeoutMs: import_zod.z.number().int().min(1).max(300).optional() }).strict().optional(),
  initTimeoutMs: import_zod.z.number().int().min(100).max(3e4).optional(),
  activateTimeoutMs: import_zod.z.number().finite().optional(),
  nonBlocking: import_zod.z.boolean().optional(),
  initRetries: import_zod.z.number().int().min(0).max(3).optional(),
  propagationTargets: import_zod.z.array(import_zod.z.union([import_zod.z.string(), import_zod.z.instanceof(RegExp)])).readonly().optional(),
  handleSignals: import_zod.z.boolean().optional(),
  applicationName: import_zod.z.string().trim().min(1).optional(),
  applicationVersion: import_zod.z.string().trim().min(1).optional(),
  packageJsonPath: import_zod.z.string().trim().min(1).optional(),
  plugins: import_zod.z.array(import_zod.z.custom()).readonly().optional(),
  eventProcessors: import_zod.z.array(import_zod.z.custom()).readonly().optional(),
  beforeBreadcrumb: import_zod.z.custom((value) => typeof value === "function").optional(),
  beforeSend: import_zod.z.custom(
    (value) => typeof value === "function"
  ).optional(),
  beforeSendTimeoutMs: import_zod.z.number().int().min(1).max(3e4).optional(),
  debug: import_zod.z.boolean().optional(),
  logLevel: import_zod.z.enum(["debug", "info", "warning", "error", "fatal"]).optional(),
  shutdownTimeoutMs: import_zod.z.number().int().min(1e3).max(6e4).optional(),
  exitOnUncaughtException: import_zod.z.boolean().optional(),
  crashTimeoutMs: import_zod.z.number().int().min(100).max(3e4).optional(),
  onFatalError: import_zod.z.custom((value) => typeof value === "function").optional(),
  sourceMaps: import_zod.z.object({
    paths: import_zod.z.array(import_zod.z.string()).readonly().optional(),
    allowRemote: import_zod.z.boolean().optional(),
    embedSourceContent: import_zod.z.boolean().optional()
  }).strict().optional(),
  offlineQueue: import_zod.z.union([
    import_zod.z.boolean(),
    import_zod.z.object({
      enabled: import_zod.z.boolean().optional(),
      directory: import_zod.z.string().trim().min(1).optional(),
      maxFileSizeBytes: import_zod.z.number().int().min(1024).max(100 * 1024 * 1024).optional(),
      maxEvents: import_zod.z.number().int().min(1).max(1e5).optional(),
      eventTtlMs: import_zod.z.number().int().min(6e4).max(7 * 24 * 60 * 60 * 1e3).optional(),
      ioTimeoutMs: import_zod.z.number().int().min(500).max(6e4).optional(),
      flushDebounceMs: import_zod.z.number().int().min(0).max(6e4).optional()
    }).strict()
  ]).optional()
}).strict();
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  ConfigState,
  REMOTE_CONFIG_SCHEMA_VERSION,
  isBackoffStrategy,
  isCompressionType,
  isMemoryLimit,
  isNormalizedRemoteConfig,
  isOverflowStrategy,
  isRawRemoteConfig,
  isRoutePriority,
  isTransportRouteName,
  sdkInitOptionsSchema
});
