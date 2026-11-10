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
var config_validator_exports = {};
__export(config_validator_exports, {
  assertRemoteConfig: () => assertRemoteConfig,
  deepFreeze: () => deepFreeze,
  isNormalizedRemoteConfig: () => isNormalizedRemoteConfig,
  isRemoteConfigResponse: () => isRemoteConfigResponse,
  normalizeRemoteConfig: () => normalizeRemoteConfig,
  validateOrFallback: () => validateOrFallback,
  validateRemoteConfig: () => validateRemoteConfig
});
module.exports = __toCommonJS(config_validator_exports);
var import_node_crypto = require("node:crypto");
var import_config = require("../types/config.js");
var import_limits = require("../constants/limits.js");
var import_defaults = require("../constants/defaults.js");
const FEATURE_KEYS = [
  "tracing",
  "requestCapture",
  "errors",
  "metrics",
  "logging",
  "profiling",
  "crons",
  "runtimeMetrics",
  "eventLoopMonitoring",
  "gcMonitoring"
];
const SAMPLING_KEYS = [
  "traces",
  "requests",
  "spans",
  "errors",
  "messages",
  "profiles",
  "metrics",
  "logs",
  "events",
  "crons"
];
const KILLSWITCH_KEYS = [
  "disableSDK",
  "disableTracing",
  "disableMetrics",
  "disableTransport",
  "disableProfiling",
  "disableErrors",
  "disableLogs"
];
const ENTITLEMENT_KEYS = [
  "customSpans",
  "customMetrics",
  "profiling",
  "logging",
  "crons",
  "requestCapture",
  "tracing",
  "errors",
  "metrics"
];
const REQUIRED_ROUTES = [
  "traces",
  "requests",
  "spans",
  "errors",
  "metrics",
  "logs",
  "profiles",
  "events",
  "crons"
];
function validateRemoteConfig(payload) {
  const errors = [];
  if (!isRecord(payload)) return invalid("payload is not a JSON object");
  const config = payload;
  if (config["schemaVersion"] !== void 0) {
    validateInteger(config, "schemaVersion", errors, 1, import_config.REMOTE_CONFIG_SCHEMA_VERSION);
    if (typeof config["schemaVersion"] === "number" && config["schemaVersion"] > import_config.REMOTE_CONFIG_SCHEMA_VERSION) {
      errors.push(`schemaVersion ${config["schemaVersion"]} is newer than client-supported ${import_config.REMOTE_CONFIG_SCHEMA_VERSION}; package upgrade required`);
    }
  }
  validateIdentity(config["sdk"], errors);
  validateBooleanSection(config["features"], "features", FEATURE_KEYS, errors);
  validateSampling(config["sampling"], errors);
  validateInstrumentation(config["instrumentation"], errors);
  validatePrivacy(config["privacy"], errors);
  validateLimits(config["limits"], errors);
  validateBooleanSection(config["killswitches"], "killswitches", KILLSWITCH_KEYS, errors);
  validateTransport(config["transport"], errors);
  validateMeta(config["meta"], errors);
  validateBooleanSection(config["entitlements"], "entitlements", ENTITLEMENT_KEYS, errors);
  if (config["offlineQueue"] !== void 0) validateOfflineQueue(config["offlineQueue"], errors);
  if (config["profiling"] !== void 0) validateProfiling(config["profiling"], errors);
  if (config["errors"] !== void 0) validateErrors(config["errors"], errors);
  if (config["tracing"] !== void 0) validateTracing(config["tracing"], errors);
  if (config["metrics"] !== void 0) validateMetrics(config["metrics"], errors);
  if (config["logs"] !== void 0) validateLogs(config["logs"], errors);
  if (config["crons"] !== void 0) validateCrons(config["crons"], errors);
  if (config["runtime"] !== void 0) validateRuntime(config["runtime"], errors);
  validateCrossSectionInvariants(config, errors);
  return { valid: errors.length === 0, errors };
}
function assertRemoteConfig(payload) {
  const result = validateRemoteConfig(payload);
  if (!result.valid) {
    throw new Error(
      `Remote config validation failed: ${result.errors.slice(0, 8).join("; ")}` + (result.errors.length > 8 ? ` (+${result.errors.length - 8} more)` : "")
    );
  }
}
function isRemoteConfigResponse(value) {
  return validateRemoteConfig(value).valid;
}
function isNormalizedRemoteConfig(value) {
  return validateRemoteConfig(value).valid;
}
function deepFreeze(value, visited = /* @__PURE__ */ new WeakSet()) {
  if (value && typeof value === "object") {
    if (visited.has(value) || Object.isFrozen(value)) {
      return value;
    }
    visited.add(value);
    for (const nested of Object.values(value)) {
      if (nested && typeof nested === "object") {
        deepFreeze(nested, visited);
      }
    }
    Object.freeze(value);
  }
  return value;
}
function normalizeRemoteConfig(payload, fallback = import_defaults.DEFAULT_REMOTE_CONFIG) {
  const result = validateRemoteConfig(payload);
  if (!result.valid || !isRecord(payload)) {
    return deepFreeze(structuredClone(fallback));
  }
  const clone = structuredClone(payload);
  const hashSource = structuredClone(clone);
  if (isRecord(hashSource["meta"])) {
    const metaObj = { ...hashSource["meta"] };
    delete metaObj["configHash"];
    hashSource["meta"] = metaObj;
  }
  const hash = (0, import_node_crypto.createHash)("sha256").update(stableStringify(hashSource)).digest("hex");
  const canonicalHash = `sha256:${hash}`;
  const rawRev = clone.meta.configRevision ?? clone.sdk.configRevision ?? clone.sdk.configversion ?? clone.sdk.configVersion;
  const configRevision = typeof rawRev === "number" && Number.isFinite(rawRev) || rawRev === null ? rawRev : typeof rawRev === "string" && !isNaN(Number(rawRev)) ? Number(rawRev) : void 0;
  const normalized = {
    ...clone,
    schemaVersion: clone.schemaVersion ?? import_config.REMOTE_CONFIG_SCHEMA_VERSION,
    sdk: {
      ...clone.sdk,
      service: clone.sdk.service ?? clone.sdk.projectId,
      ...configRevision !== void 0 ? { configRevision } : {}
    },
    meta: {
      ...clone.meta,
      configHash: clone.meta.configHash ?? canonicalHash,
      ...configRevision !== void 0 ? { configRevision } : {}
    }
  };
  return deepFreeze(normalized);
}
function validateOrFallback(payload, fallback = import_defaults.DEFAULT_REMOTE_CONFIG) {
  const result = validateRemoteConfig(payload);
  if (!result.valid) {
    return {
      config: deepFreeze(structuredClone(fallback)),
      valid: false,
      errors: result.errors,
      usedFallback: true
    };
  }
  return {
    config: normalizeRemoteConfig(payload, fallback),
    valid: true,
    errors: [],
    usedFallback: false
  };
}
function validateIdentity(value, errors) {
  if (!isConfigSection(value, "sdk", errors)) return;
  validateNonEmptyString(value, "projectId", "sdk.projectId", errors);
  validateOptionalNonEmptyString(value, "service", "sdk.service", errors);
  validateNonEmptyString(value, "environment", "sdk.environment", errors);
  validateNonEmptyString(value, "release", "sdk.release", errors);
  const rev = value["configRevision"] ?? value["configversion"] ?? value["configVersion"];
  if (rev !== void 0 && rev !== null) {
    if (typeof rev !== "number" || !Number.isInteger(rev) || rev < 0) {
      errors.push("sdk.configRevision must be a non-negative integer or null");
    }
  }
}
function validateSampling(value, errors) {
  if (!isConfigSection(value, "sampling", errors)) return;
  for (const key of SAMPLING_KEYS) validateProbability(value, key, `sampling.${key}`, errors);
  const routes = value["routes"];
  if (!isRecord(routes)) {
    errors.push("sampling.routes is missing or not an object");
    return;
  }
  for (const [prefix, rates] of Object.entries(routes)) {
    if (!prefix || prefix.trim().length === 0) {
      errors.push("sampling.routes contains an empty route prefix");
    }
    if (!isRecord(rates)) {
      errors.push(`sampling.routes.${prefix} is not an object`);
      continue;
    }
    for (const [key, rate] of Object.entries(rates)) {
      if (!SAMPLING_KEYS.includes(key)) {
        errors.push(`sampling.routes.${prefix}.${key} is not a supported sampling family`);
      } else if (!isProbability(rate)) {
        errors.push(`sampling.routes.${prefix}.${key} is not a number in [0, 1]`);
      }
    }
  }
}
function validateInstrumentation(value, errors) {
  if (typeof value === "boolean") {
    return;
  }
  if (!isConfigSection(value, "instrumentation", errors)) return;
  if (value["enabled"] !== void 0) validateBoolean(value, "enabled", "instrumentation.enabled", errors);
  if (value["disabled"] !== void 0) {
    if (!Array.isArray(value["disabled"]) || !value["disabled"].every((item) => typeof item === "string")) {
      errors.push("instrumentation.disabled must be an array of strings");
    }
  }
  for (const key of ["http", "https", "fetch", "axios", "mongodb", "eventEmitterPatch"]) {
    if (value[key] !== void 0) validateBoolean(value, key, `instrumentation.${key}`, errors);
  }
  if (value["redis"] !== void 0) {
    isBooleanOrObject(value, "redis", ["enabled"], errors);
    if (isRecord(value["redis"]) && value["redis"]["keyPolicy"] !== void 0) {
      const kp = String(value["redis"]["keyPolicy"]);
      if (!["command-only", "sanitized-key", "full", "hash"].includes(kp)) {
        errors.push("instrumentation.redis.keyPolicy is invalid");
      }
    }
  }
  if (value["express"] !== void 0) isBooleanOrObject(value, "express", ["enabled"], errors);
  if (value["fastify"] !== void 0) isBooleanOrObject(value, "fastify", ["enabled", "captureHooks", "captureValidationErrors"], errors);
  if (value["graphql"] !== void 0) isBooleanOrObject(value, "graphql", ["enabled", "captureResolvers"], errors);
  if (value["prisma"] !== void 0) isBooleanOrObject(value, "prisma", ["enabled", "captureQueries", "captureParams"], errors);
  if (value["pg"] !== void 0) isBooleanOrObject(value, "pg", ["enabled", "captureQueries", "captureParams"], errors);
  if (value["mysql2"] !== void 0) isBooleanOrObject(value, "mysql2", ["enabled", "captureQueries"], errors);
  if (value["bullmq"] !== void 0) {
    isBooleanOrObject(value, "bullmq", ["enabled"], errors, [
      "emitCreateSpansForBulk",
      "emitCreateSpansForFlow",
      "requireParentSpanForPublish"
    ]);
  }
  if (value["dynamodb"] !== void 0) isBooleanOrObject(value, "dynamodb", ["enabled"], errors, ["captureQueries", "captureParams"]);
  if (value["cassandra"] !== void 0) isBooleanOrObject(value, "cassandra", ["enabled"], errors, ["captureQueries", "captureParams"]);
  if (value["elasticsearch"] !== void 0) isBooleanOrObject(value, "elasticsearch", ["enabled"], errors, ["captureQueries"]);
  if (value["mssql"] !== void 0) isBooleanOrObject(value, "mssql", ["enabled"], errors, ["captureQueries", "captureParams"]);
  if (value["sqlite"] !== void 0) isBooleanOrObject(value, "sqlite", ["enabled"], errors, ["captureQueries", "captureParams"]);
  if (value["typeorm"] !== void 0) isBooleanOrObject(value, "typeorm", ["enabled"], errors, ["captureQueries", "captureParams"]);
  if (value["drizzle"] !== void 0) isBooleanOrObject(value, "drizzle", ["enabled"], errors, ["captureQueries", "captureParams"]);
  for (const ormKey of ["mikroorm", "sequelize", "knex"]) {
    if (value[ormKey] !== void 0) validateBoolean(value, ormKey, `instrumentation.${ormKey}`, errors);
  }
  if (value["kafkajs"] !== void 0) isBooleanOrObject(value, "kafkajs", ["enabled"], errors, ["emitConsumerBatchSpans", "captureMessageKey"]);
  if (value["amqplib"] !== void 0) isBooleanOrObject(value, "amqplib", ["enabled"], errors, ["captureMessageData"]);
  for (const msgKey of ["sqs", "sns", "pubsub"]) {
    if (value[msgKey] !== void 0) validateBoolean(value, msgKey, `instrumentation.${msgKey}`, errors);
  }
  for (const rpcKey of ["grpc", "nestjs"]) {
    if (value[rpcKey] !== void 0) validateBoolean(value, rpcKey, `instrumentation.${rpcKey}`, errors);
  }
  if (value["dns"] !== void 0) isBooleanOrObject(value, "dns", ["enabled"], errors);
}
function validatePrivacy(value, errors) {
  if (!isConfigSection(value, "privacy", errors)) return;
  const capture = value["capture"];
  if (isConfigSection(capture, "privacy.capture", errors)) {
    for (const key of ["headers", "body", "response", "query", "cookies"]) {
      validateBoolean(capture, key, `privacy.capture.${key}`, errors);
    }
  }
  const scrubbing = value["scrubbing"];
  if (isConfigSection(scrubbing, "privacy.scrubbing", errors)) {
    validateBoolean(scrubbing, "enabled", "privacy.scrubbing.enabled", errors);
    validateStringArray(scrubbing, "headers", "privacy.scrubbing.headers", errors);
    validateStringArray(scrubbing, "fields", "privacy.scrubbing.fields", errors);
    if (scrubbing["maxDepth"] !== void 0) {
      validateInteger(scrubbing, "maxDepth", errors, import_limits.SAFETY_CEILINGS.minScrubbingMaxDepth, import_limits.SAFETY_CEILINGS.scrubbingMaxDepth, "privacy.scrubbing");
    }
  }
  const pii = value["piiDetection"];
  if (isConfigSection(pii, "privacy.piiDetection", errors)) {
    for (const key of ["enabled", "maskEmails", "maskPhones", "maskIPs"]) {
      validateBoolean(pii, key, `privacy.piiDetection.${key}`, errors);
    }
    if ("maskCreditCards" in pii) validateBoolean(pii, "maskCreditCards", "privacy.piiDetection.maskCreditCards", errors);
    if ("maskSSNs" in pii) validateBoolean(pii, "maskSSNs", "privacy.piiDetection.maskSSNs", errors);
  }
}
function validateLimits(value, errors) {
  if (!isConfigSection(value, "limits", errors)) return;
  validateInteger(value, "maxSpansPerTrace", errors, import_limits.SAFETY_CEILINGS.minSpansPerTrace, import_limits.SAFETY_CEILINGS.maxSpansPerTrace, "limits");
  validateInteger(value, "maxSpanAttributes", errors, import_limits.SAFETY_CEILINGS.minSpanAttributes, import_limits.SAFETY_CEILINGS.maxSpanAttributes, "limits");
  validateInteger(value, "maxAttributeLength", errors, import_limits.SAFETY_CEILINGS.minAttributeLength, import_limits.SAFETY_CEILINGS.maxAttributeLength, "limits");
  validateInteger(value, "maxPayloadSize", errors, import_limits.SAFETY_CEILINGS.minPayloadSize, import_limits.SAFETY_CEILINGS.maxPayloadSize, "limits");
  validateInteger(value, "maxQueueSize", errors, import_limits.SAFETY_CEILINGS.minQueueSize, import_limits.SAFETY_CEILINGS.maxQueueSize, "limits");
  validateMemoryLimit(value, "maxMemoryMb", errors);
  if ("maxCpuOverheadPercent" in value) {
    errors.push("limits.maxCpuOverheadPercent is no longer supported because the client cannot enforce it");
  }
  const tenant = value["tenantGovernance"];
  if (isConfigSection(tenant, "limits.tenantGovernance", errors)) {
    validateBoolean(tenant, "enabled", "limits.tenantGovernance.enabled", errors);
    validateInteger(tenant, "maxTenantsTracked", errors, import_limits.SAFETY_CEILINGS.minTenantsTracked, import_limits.SAFETY_CEILINGS.maxTenantsTracked, "limits.tenantGovernance");
    validateInteger(tenant, "quotaPerWindow", errors, import_limits.SAFETY_CEILINGS.minQuotaPerWindow, import_limits.SAFETY_CEILINGS.quotaPerWindow, "limits.tenantGovernance");
    validateInteger(tenant, "windowDurationMs", errors, import_limits.SAFETY_CEILINGS.minWindowDurationMs, import_limits.SAFETY_CEILINGS.windowDurationMs, "limits.tenantGovernance");
    validateInteger(tenant, "criticalReserve", errors, import_limits.SAFETY_CEILINGS.minCriticalReserve, import_limits.SAFETY_CEILINGS.criticalReserve, "limits.tenantGovernance");
  }
  const persistence = value["persistenceGovernance"];
  if (isConfigSection(persistence, "limits.persistenceGovernance", errors)) {
    validateInteger(persistence, "maxPersistPerMinute", errors, import_limits.SAFETY_CEILINGS.minPersistPerMinute, import_limits.SAFETY_CEILINGS.maxPersistPerMinute, "limits.persistenceGovernance");
    validateBoolean(persistence, "adaptive", "limits.persistenceGovernance.adaptive", errors);
    validateInteger(
      persistence,
      "budgetExceededLogIntervalMs",
      errors,
      import_limits.SAFETY_CEILINGS.minBudgetExceededLogIntervalMs,
      import_limits.SAFETY_CEILINGS.maxBudgetExceededLogIntervalMs,
      "limits.persistenceGovernance"
    );
  }
}
function validateTransport(value, errors) {
  if (!isConfigSection(value, "transport", errors)) return;
  const retry = value["retry"];
  if (isConfigSection(retry, "transport.retry", errors)) {
    validateBoolean(retry, "enabled", "transport.retry.enabled", errors);
    validateInteger(retry, "maxRetries", errors, import_limits.SAFETY_CEILINGS.minRetryMaxRetries, import_limits.SAFETY_CEILINGS.retryMaxRetries, "transport.retry");
    if (!["exponential", "linear", "fixed"].includes(String(retry["backoff"]))) {
      errors.push("transport.retry.backoff is invalid");
    }
    validateInteger(retry, "baseDelayMs", errors, import_limits.SAFETY_CEILINGS.minRetryBaseDelayMs, import_limits.SAFETY_CEILINGS.retryBaseDelayMs, "transport.retry");
  }
  const queue = value["queue"];
  if (isConfigSection(queue, "transport.queue", errors)) {
    if (queue["overflowStrategy"] !== "drop_oldest" && queue["overflowStrategy"] !== "drop_newest") {
      errors.push("transport.queue.overflowStrategy is invalid");
    }
    validateInteger(queue, "maxSize", errors, import_limits.SAFETY_CEILINGS.minQueueSize, import_limits.SAFETY_CEILINGS.maxQueueSize, "transport.queue");
    validateInteger(queue, "criticalReserve", errors, 0, import_limits.SAFETY_CEILINGS.maxQueueSize, "transport.queue");
    if (Number.isInteger(queue["maxSize"]) && Number.isInteger(queue["criticalReserve"]) && queue["criticalReserve"] > queue["maxSize"]) {
      errors.push("transport.queue.criticalReserve cannot exceed transport.queue.maxSize");
    }
  }
  validateBoolean(value, "keepAlive", "transport.keepAlive", errors);
  if (value["workerOffloadThresholdBytes"] !== void 0) {
    validateInteger(
      value,
      "workerOffloadThresholdBytes",
      errors,
      import_limits.SAFETY_CEILINGS.minWorkerOffloadThresholdBytes,
      import_limits.SAFETY_CEILINGS.workerOffloadThresholdBytes,
      "transport"
    );
  }
  const connections = value["connections"];
  if (isConfigSection(connections, "transport.connections", errors)) {
    validateInteger(connections, "maxTotalConnections", errors, import_limits.SAFETY_CEILINGS.minTotalConnections, import_limits.SAFETY_CEILINGS.maxTotalConnections, "transport.connections");
    validateInteger(connections, "acquireTimeoutMs", errors, import_limits.SAFETY_CEILINGS.minAcquireTimeoutMs, import_limits.SAFETY_CEILINGS.acquireTimeoutMs, "transport.connections");
    if (connections["maxConnectionsPerRoute"] !== void 0) {
      const perRoute = connections["maxConnectionsPerRoute"];
      if (!isRecord(perRoute)) {
        errors.push("transport.connections.maxConnectionsPerRoute is not an object");
      } else {
        for (const [route, count] of Object.entries(perRoute)) {
          if (!REQUIRED_ROUTES.includes(route)) {
            errors.push(`transport.connections.maxConnectionsPerRoute.${route} is not a supported route`);
          } else if (!Number.isInteger(count) || count < import_limits.SAFETY_CEILINGS.minConnectionsPerRoute || count > import_limits.SAFETY_CEILINGS.maxConnectionsPerRoute) {
            errors.push(`transport.connections.maxConnectionsPerRoute.${route} is invalid`);
          }
        }
      }
    }
  }
  const routes = value["routes"];
  if (!isRecord(routes)) {
    errors.push("transport.routes is missing or not an object");
    return;
  }
  for (const name of REQUIRED_ROUTES) {
    const route = routes[name];
    if (!isRecord(route)) {
      errors.push(`transport.routes.${name} is missing or not an object`);
      continue;
    }
    if (typeof route["url"] !== "string" || !isAllowedTransportUrl(route["url"])) {
      errors.push(`transport.routes.${name}.url is missing or not an allowed HTTP(S) URL`);
    }
    validateInteger(route, "batchSize", errors, import_limits.SAFETY_CEILINGS.minBatchSize, import_limits.SAFETY_CEILINGS.batchSize, `transport.routes.${name}`);
    validateInteger(route, "flushIntervalMs", errors, import_limits.SAFETY_CEILINGS.minFlushIntervalMs, import_limits.SAFETY_CEILINGS.flushIntervalMs, `transport.routes.${name}`);
    validateInteger(route, "timeoutMs", errors, import_limits.SAFETY_CEILINGS.minTimeoutMs, import_limits.SAFETY_CEILINGS.timeoutMs, `transport.routes.${name}`);
    if (route["compression"] !== void 0 && route["compression"] !== "gzip" && route["compression"] !== "none") {
      errors.push(`transport.routes.${name}.compression is invalid`);
    }
    if (!["critical", "high", "normal", "low"].includes(String(route["priority"]))) {
      errors.push(`transport.routes.${name}.priority is invalid`);
    }
  }
}
function validateOfflineQueue(value, errors) {
  if (!isConfigSection(value, "offlineQueue", errors)) return;
  validateBoolean(value, "enabled", "offlineQueue.enabled", errors);
  validateInteger(value, "maxFileSizeBytes", errors, import_limits.SAFETY_CEILINGS.offlineQueueMinFileSizeBytes, import_limits.SAFETY_CEILINGS.offlineQueueMaxFileSizeBytes, "offlineQueue");
  validateInteger(value, "maxEvents", errors, import_limits.SAFETY_CEILINGS.offlineQueueMinEvents, import_limits.SAFETY_CEILINGS.offlineQueueMaxEvents, "offlineQueue");
  validateInteger(value, "eventTtlMs", errors, import_limits.SAFETY_CEILINGS.offlineQueueMinEventTtlMs, import_limits.SAFETY_CEILINGS.offlineQueueEventTtlMs, "offlineQueue");
  validateInteger(value, "ioTimeoutMs", errors, import_limits.SAFETY_CEILINGS.offlineQueueMinIoTimeoutMs, import_limits.SAFETY_CEILINGS.offlineQueueIoTimeoutMs, "offlineQueue");
  if (value["flushDebounceMs"] !== void 0) {
    validateInteger(value, "flushDebounceMs", errors, 0, 6e4, "offlineQueue");
  }
}
function validateProfiling(value, errors) {
  if (!isConfigSection(value, "profiling", errors)) return;
  validateBoolean(value, "enabled", "profiling.enabled", errors);
  validateBoolean(value, "cpu", "profiling.cpu", errors);
  validateBoolean(value, "heap", "profiling.heap", errors);
  validateProbability(value, "sampleRate", "profiling.sampleRate", errors);
  validateInteger(value, "maxDurationMs", errors, import_limits.SAFETY_CEILINGS.minProfileDurationMs, import_limits.SAFETY_CEILINGS.profileMaxDurationMs, "profiling");
  if (value["sampleIntervalMicroseconds"] !== void 0) {
    validateInteger(value, "sampleIntervalMicroseconds", errors, 1, 1e6, "profiling");
  }
}
function validateErrors(value, errors) {
  if (!isConfigSection(value, "errors", errors)) return;
  validateBoolean(value, "captureUnhandledRejections", "errors.captureUnhandledRejections", errors);
  validateBoolean(value, "captureUncaughtExceptions", "errors.captureUncaughtExceptions", errors);
  validateBoolean(value, "captureConsoleErrors", "errors.captureConsoleErrors", errors);
  validateInteger(value, "stackTraceLimit", errors, import_limits.SAFETY_CEILINGS.minStackTraceLimit, import_limits.SAFETY_CEILINGS.stackTraceLimit, "errors");
  validateBoolean(value, "attachSourceContext", "errors.attachSourceContext", errors);
  if (value["contextLines"] !== void 0) {
    validateInteger(value, "contextLines", errors, import_limits.SAFETY_CEILINGS.minContextLines, import_limits.SAFETY_CEILINGS.contextLines, "errors");
  }
  if (value["maxCachedFiles"] !== void 0) {
    validateInteger(value, "maxCachedFiles", errors, import_limits.SAFETY_CEILINGS.minCachedFiles, import_limits.SAFETY_CEILINGS.maxCachedFiles, "errors");
  }
  const grouping = value["grouping"];
  if (isConfigSection(grouping, "errors.grouping", errors)) {
    validateBoolean(grouping, "enabled", "errors.grouping.enabled", errors);
    validateBoolean(grouping, "normalizePaths", "errors.grouping.normalizePaths", errors);
  }
}
function validateTracing(value, errors) {
  if (!isConfigSection(value, "tracing", errors)) return;
  validateInteger(value, "maxSpansPerTrace", errors, import_limits.SAFETY_CEILINGS.minSpansPerTrace, import_limits.SAFETY_CEILINGS.maxSpansPerTrace, "tracing");
  validateInteger(value, "maxSpanAttributes", errors, import_limits.SAFETY_CEILINGS.minSpanAttributes, import_limits.SAFETY_CEILINGS.maxSpanAttributes, "tracing");
  validateInteger(value, "maxTraceDurationMs", errors, import_limits.SAFETY_CEILINGS.minTraceDurationMs, import_limits.SAFETY_CEILINGS.maxTraceDurationMs, "tracing");
  if (value["slowQueryThresholdMs"] !== void 0) {
    validateInteger(value, "slowQueryThresholdMs", errors, import_limits.SAFETY_CEILINGS.minSlowQueryThresholdMs, import_limits.SAFETY_CEILINGS.slowQueryThresholdMs, "tracing");
  }
  const propagation = value["propagation"];
  if (isConfigSection(propagation, "tracing.propagation", errors)) {
    validateBoolean(propagation, "w3c", "tracing.propagation.w3c", errors);
    validateBoolean(propagation, "baggage", "tracing.propagation.baggage", errors);
    validateBoolean(propagation, "b3", "tracing.propagation.b3", errors);
  }
}
function validateMetrics(value, errors) {
  if (!isConfigSection(value, "metrics", errors)) return;
  validateBoolean(value, "runtimeMetrics", "metrics.runtimeMetrics", errors);
  validateBoolean(value, "eventLoopMonitoring", "metrics.eventLoopMonitoring", errors);
  validateBoolean(value, "gcMonitoring", "metrics.gcMonitoring", errors);
  validateInteger(value, "pushIntervalMs", errors, 1e3, 5 * 60 * 1e3, "metrics");
  validateInteger(value, "cardinalityLimit", errors, 10, 1e5, "metrics");
  if (value["maxDimensionsPerMetric"] !== void 0) {
    validateInteger(value, "maxDimensionsPerMetric", errors, import_limits.SAFETY_CEILINGS.minDimensionsPerMetric, import_limits.SAFETY_CEILINGS.maxDimensionsPerMetric, "metrics");
  }
  if (value["maxSeriesPerMetric"] !== void 0) {
    validateInteger(value, "maxSeriesPerMetric", errors, import_limits.SAFETY_CEILINGS.minSeriesPerMetric, import_limits.SAFETY_CEILINGS.maxSeriesPerMetric, "metrics");
  }
  if (value["eventLoopResolutionMs"] !== void 0) {
    validateInteger(value, "eventLoopResolutionMs", errors, import_limits.SAFETY_CEILINGS.minEventLoopResolutionMs, import_limits.SAFETY_CEILINGS.eventLoopResolutionMs, "metrics");
  }
}
function validateLogs(value, errors) {
  if (!isConfigSection(value, "logs", errors)) return;
  validateBoolean(value, "enabled", "logs.enabled", errors);
  validateBoolean(value, "captureConsole", "logs.captureConsole", errors);
  validateStringArray(value, "levels", "logs.levels", errors);
  validateInteger(value, "maxLogSize", errors, import_limits.SAFETY_CEILINGS.minLogSize, import_limits.SAFETY_CEILINGS.maxLogSize, "logs");
}
function validateCrons(value, errors) {
  if (!isConfigSection(value, "crons", errors)) return;
  validateBoolean(value, "enabled", "crons.enabled", errors);
  validateInteger(value, "checkInMarginMs", errors, 1e3, 60 * 60 * 1e3, "crons");
  validateInteger(value, "timeoutMs", errors, 1e3, 24 * 60 * 60 * 1e3, "crons");
}
function validateCrossSectionInvariants(config, errors) {
  const limits = config["limits"];
  const transport = config["transport"];
  if (!isRecord(limits) || !isRecord(transport) || !isRecord(transport["queue"])) return;
  const maxQueueSize = limits["maxQueueSize"];
  const routeQueueSize = transport["queue"]["maxSize"];
  if (Number.isInteger(maxQueueSize) && Number.isInteger(routeQueueSize) && routeQueueSize > maxQueueSize) {
    errors.push("transport.queue.maxSize cannot exceed limits.maxQueueSize");
  }
}
function validateMeta(value, errors) {
  if (!isConfigSection(value, "meta", errors)) return;
  validateNonEmptyString(value, "generatedAt", "meta.generatedAt", errors);
  if (typeof value["generatedAt"] === "string" && Number.isNaN(Date.parse(value["generatedAt"]))) {
    errors.push("meta.generatedAt is not a valid date");
  }
  validateNonEmptyString(value, "generatedBy", "meta.generatedBy", errors);
  validateOptionalNonEmptyString(value, "configHash", "meta.configHash", errors);
  if ("configRevision" in value) {
    const rev = value["configRevision"];
    if (rev !== void 0 && rev !== null && (typeof rev !== "number" || !Number.isInteger(rev))) {
      errors.push("meta.configRevision must be an integer or null");
    }
  }
}
function validateRuntime(value, errors) {
  if (!isConfigSection(value, "runtime", errors)) return;
  const runtime = value;
  if (runtime["configTtlSeconds"] !== void 0) {
    const ttl = runtime["configTtlSeconds"];
    if (typeof ttl !== "number" || !Number.isFinite(ttl) || ttl < 0) {
      errors.push("runtime.configTtlSeconds must be a non-negative finite number");
    }
  }
  if (runtime["staleWhileRevalidate"] !== void 0) {
    if (typeof runtime["staleWhileRevalidate"] !== "boolean") {
      errors.push("runtime.staleWhileRevalidate must be a boolean");
    }
  }
}
function validateBooleanSection(value, name, keys, errors) {
  if (!isConfigSection(value, name, errors)) return;
  for (const key of keys) validateBoolean(value, key, `${name}.${key}`, errors);
}
function isBooleanOrObject(value, key, requiredBooleanKeys, errors, optionalBooleanKeys = []) {
  const candidate = value[key];
  if (typeof candidate === "boolean") return;
  if (!isRecord(candidate)) {
    errors.push(`instrumentation.${key} is not a boolean or object`);
    return;
  }
  for (const nested of requiredBooleanKeys) validateBoolean(candidate, nested, `instrumentation.${key}.${nested}`, errors);
  for (const nested of optionalBooleanKeys) {
    if (candidate[nested] !== void 0) validateBoolean(candidate, nested, `instrumentation.${key}.${nested}`, errors);
  }
}
function isConfigSection(value, name, errors) {
  if (!isRecord(value)) {
    errors.push(`${name} is missing or not an object`);
    return false;
  }
  return true;
}
function validateBoolean(value, key, path, errors) {
  if (typeof value[key] !== "boolean") errors.push(`${path} is missing or not a boolean`);
}
function validateProbability(value, key, path, errors) {
  if (!isProbability(value[key])) errors.push(`${path} is not a number in [0, 1]`);
}
function validateInteger(value, key, errors, min, max, prefix = "") {
  const candidate = value[key];
  const path = prefix ? `${prefix}.${key}` : key;
  if (typeof candidate !== "number" || !Number.isInteger(candidate) || candidate < min || candidate > max) {
    errors.push(`${path} is missing or outside [${min}, ${max}]`);
  }
}
function validateMemoryLimit(value, key, errors) {
  const candidate = value[key];
  if (candidate === "auto") return;
  if (typeof candidate !== "number" || !Number.isFinite(candidate) || candidate < import_limits.SAFETY_CEILINGS.minMemoryMb || candidate > import_limits.SAFETY_CEILINGS.maxMemoryMb) {
    errors.push(`limits.${key} must be "auto" or a number in [${import_limits.SAFETY_CEILINGS.minMemoryMb}, ${import_limits.SAFETY_CEILINGS.maxMemoryMb}]`);
  }
}
function validateNonEmptyString(value, key, path, errors) {
  if (typeof value[key] !== "string" || value[key].trim().length === 0) errors.push(`${path} is missing or empty`);
}
function validateOptionalNonEmptyString(value, key, path, errors) {
  if (value[key] !== void 0 && (typeof value[key] !== "string" || value[key].trim().length === 0)) {
    errors.push(`${path} is empty or not a string`);
  }
}
function validateStringArray(value, key, path, errors) {
  const candidate = value[key];
  if (!Array.isArray(candidate) || candidate.some((item) => typeof item !== "string" || item.length === 0)) {
    errors.push(`${path} is missing or not an array of non-empty strings`);
  }
}
function isAllowedTransportUrl(value) {
  try {
    const url = new URL(value);
    if (url.username || url.password || url.hash) return false;
    if (url.protocol === "https:") return true;
    return url.protocol === "http:" && ["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname);
  } catch {
    return false;
  }
}
function isProbability(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
}
function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function invalid(message) {
  return { valid: false, errors: [message] };
}
function stableStringify(obj) {
  if (obj === null || typeof obj !== "object") {
    return JSON.stringify(obj);
  }
  if (Array.isArray(obj)) {
    return `[${obj.map(stableStringify).join(",")}]`;
  }
  const record = obj;
  const sortedKeys = Object.keys(record).sort();
  const entries = sortedKeys.map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`);
  return `{${entries.join(",")}}`;
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  assertRemoteConfig,
  deepFreeze,
  isNormalizedRemoteConfig,
  isRemoteConfigResponse,
  normalizeRemoteConfig,
  validateOrFallback,
  validateRemoteConfig
});
