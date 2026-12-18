"use strict";
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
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
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);
var redis_exports = {};
__export(redis_exports, {
  OTelIORedisInstrumentation: () => import_instrumentation_ioredis.IORedisInstrumentation,
  OTelRedisInstrumentation: () => import_instrumentation_redis.RedisInstrumentation,
  createIORedisInstrumentation: () => createIORedisInstrumentation,
  createRedisInstrumentation: () => createRedisInstrumentation,
  createRedisStatementSerializer: () => createRedisStatementSerializer,
  default: () => redis_default,
  isSensitiveRedisKey: () => isSensitiveRedisKey
});
module.exports = __toCommonJS(redis_exports);
var import_node_crypto = __toESM(require("node:crypto"), 1);
var import_instrumentation_redis = require("@opentelemetry/instrumentation-redis");
var import_instrumentation_ioredis = require("@opentelemetry/instrumentation-ioredis");
const SENSITIVE_KEY_PATTERNS = [
  /auth/i,
  /passw/i,
  /secret/i,
  /token/i,
  /(?:^|[_:.-])(?:api[-_]?key|private[-_]?key|secret[-_]?key|access[-_]?key)(?:$|[_:.-])/i,
  /jwt/i,
  /bearer/i,
  /session/i,
  /cred/i
];
const READ_COMMANDS = /* @__PURE__ */ new Set([
  "GET",
  "MGET",
  "HGET",
  "HMGET",
  "HGETALL",
  "HEXISTS",
  "HLEN",
  "HKEYS",
  "EXISTS",
  "TTL",
  "PTTL",
  "TYPE",
  "STRLEN",
  "LLEN",
  "LRANGE",
  "LINDEX",
  "SCARD",
  "SMEMBERS",
  "SISMEMBER",
  "ZCARD",
  "ZRANGE",
  "ZRANGEBYSCORE",
  "ZSCORE",
  "ZRANK",
  "PFCOUNT",
  "XREAD",
  "XRANGE",
  "GEOPOS",
  "GETRANGE"
]);
function isSensitiveRedisKey(key) {
  const boundedKey = typeof key === "string" ? key.slice(0, 256) : String(key ?? "").slice(0, 256);
  return SENSITIVE_KEY_PATTERNS.some((pat) => pat.test(boundedKey));
}
function safeRedisStr(val) {
  if (val == null) return "";
  if (typeof val === "string") return val;
  try {
    return String(val);
  } catch {
    return "[Unserializable]";
  }
}
function createRedisStatementSerializer(keyPolicy = "sanitized-key", captureBody = true) {
  return (cmdName, cmdArgs) => {
    const safeCmd = safeRedisStr(cmdName);
    const upperCmd = safeCmd.toUpperCase();
    if (upperCmd === "AUTH") {
      return "AUTH [REDACTED]";
    }
    if (upperCmd.startsWith("CONFIG SET") || upperCmd === "CONFIG" && safeRedisStr(cmdArgs?.[0]).toUpperCase() === "SET") {
      return "CONFIG SET [REDACTED]";
    }
    if (keyPolicy === "command-only" || !captureBody) {
      return safeCmd;
    }
    if (!Array.isArray(cmdArgs) || cmdArgs.length === 0) {
      return safeCmd;
    }
    const rawKey = safeRedisStr(cmdArgs[0]).slice(0, 256);
    let formattedKey = rawKey;
    if (keyPolicy === "hash") {
      const hash = import_node_crypto.default.createHash("sha256").update(rawKey).digest("hex").substring(0, 12);
      formattedKey = `hash:${hash}`;
    } else if (keyPolicy === "sanitized-key") {
      if (isSensitiveRedisKey(rawKey)) {
        formattedKey = "[REDACTED_KEY]";
      }
    } else if (keyPolicy === "full") {
      if (isSensitiveRedisKey(rawKey)) {
        formattedKey = "[REDACTED_KEY]";
      }
    }
    if (READ_COMMANDS.has(upperCmd)) {
      return `${cmdName} ${formattedKey}`;
    }
    return `${cmdName} ${formattedKey} [REDACTED]`;
  };
}
function createRedisInstrumentation(enabled, mergedOptions, captureConfig) {
  if (!enabled) {
    return null;
  }
  const captureBody = captureConfig?.body ?? false;
  const keyPolicy = mergedOptions?.keyPolicy ?? "sanitized-key";
  const instrumentationOptions = {
    enabled: true,
    ...mergedOptions?.requireParentSpan !== void 0 ? { requireParentSpan: mergedOptions.requireParentSpan } : {},
    dbStatementSerializer: mergedOptions?.dbStatementSerializer ?? createRedisStatementSerializer(keyPolicy, captureBody)
  };
  if (mergedOptions?.addResponseHook) {
    instrumentationOptions.responseHook = mergedOptions.addResponseHook;
  }
  return new import_instrumentation_redis.RedisInstrumentation(instrumentationOptions);
}
function createIORedisInstrumentation(enabled, mergedOptions, captureConfig) {
  if (!enabled) {
    return null;
  }
  const captureBody = captureConfig?.body ?? false;
  const keyPolicy = mergedOptions?.keyPolicy ?? "sanitized-key";
  return new import_instrumentation_ioredis.IORedisInstrumentation({
    ...mergedOptions?.requireParentSpan !== void 0 ? { requireParentSpan: mergedOptions.requireParentSpan } : {},
    dbStatementSerializer: mergedOptions?.dbStatementSerializer ?? createRedisStatementSerializer(keyPolicy, captureBody)
  });
}
var redis_default = createRedisInstrumentation;
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  OTelIORedisInstrumentation,
  OTelRedisInstrumentation,
  createIORedisInstrumentation,
  createRedisInstrumentation,
  createRedisStatementSerializer,
  isSensitiveRedisKey
});
