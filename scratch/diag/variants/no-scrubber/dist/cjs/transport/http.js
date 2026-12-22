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
var http_exports = {};
__export(http_exports, {
  postJson: () => postJson
});
module.exports = __toCommonJS(http_exports);
var import_errors = require("../core/errors.js");
var import_logger = require("../utils/logger.js");
var import_compression = require("../utils/compression.js");
var import_uuid = require("../utils/uuid.js");
var import_api = require("@opentelemetry/api");
var import_core = require("@opentelemetry/core");
var import_serialization_pool = require("./serialization-pool.js");
var import_safe_json = require("../utils/safe-json.js");
async function postJson(url, body, headers, timeoutMs, options = {}) {
  const logger = (0, import_logger.getLogger)();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  timeout.unref?.();
  const startedAt = Date.now();
  const requestId = (0, import_uuid.generateId)();
  logger.debug("HTTP request started", {
    method: "POST",
    requestId,
    compression: options.compression ?? "none"
  });
  try {
    let payload;
    let encoding;
    if (Buffer.isBuffer(body) || body instanceof Uint8Array) {
      payload = body;
    } else {
      const pool = import_serialization_pool.SerializationPool.getInstance();
      if (pool && Array.isArray(body)) {
        const res = await pool.serialize(body, options.compression ?? "none");
        payload = new Uint8Array(res.buffer);
        if (res.algorithm !== "none") {
          encoding = (0, import_compression.contentEncoding)(res.algorithm);
        }
      } else {
        const jsonString = (0, import_safe_json.safeJsonStringify)(body);
        payload = jsonString;
        if (options.compression && options.compression !== "none") {
          const jsonBuffer = Buffer.from(jsonString);
          const compressed = await (0, import_compression.compress)(jsonBuffer, options.compression);
          if (compressed.algorithm !== "none") {
            payload = new Uint8Array(compressed.buffer);
            encoding = (0, import_compression.contentEncoding)(compressed.algorithm);
            logger.debug("Payload compressed", {
              algorithm: compressed.algorithm,
              ratio: (compressed.compressedSize / compressed.originalSize).toFixed(2)
            });
          }
        }
      }
    }
    const requestHeaders = {
      "Content-Type": "application/json",
      "X-Request-ID": requestId,
      ...headers,
      ...options.extraHeaders ?? {}
    };
    if (encoding) {
      requestHeaders["Content-Encoding"] = encoding;
    }
    const response = await import_api.context.with(
      (0, import_core.suppressTracing)(import_api.context.active()),
      () => fetch(url, {
        method: "POST",
        headers: {
          ...requestHeaders,
          "x-lynktrace-internal": "1",
          "x-pulse-internal": "1"
        },
        body: payload,
        signal: controller.signal
      })
    );
    const text = await response.text();
    const parsed = text ? tryParseJson(text) : null;
    const durationMs = Date.now() - startedAt;
    logger.debug("HTTP response received", {
      statusCode: response.status,
      durationMs,
      requestId
    });
    if (!response.ok) {
      throw new import_errors.SDKError("HTTP request failed", "HTTP_ERROR", {
        status: response.status,
        statusCode: response.status,
        requestId
      });
    }
    if (text && parsed === void 0) {
      throw new import_errors.SDKError("Invalid JSON response", "INVALID_JSON", {
        status: response.status,
        statusCode: response.status,
        requestId
      });
    }
    if (options.onResponse) {
      try {
        options.onResponse(response.status, parsed);
      } catch (error) {
        logger.debug("HTTP response observer failed", { error });
      }
    }
    return parsed;
  } catch (error) {
    if (error instanceof import_errors.SDKError) {
      logFailure(logger, error, startedAt, requestId, options);
      throw error;
    }
    const normalized = (0, import_errors.toError)(error);
    const sdkError = new import_errors.SDKError("Network request failed", "NETWORK_ERROR", {
      reason: normalized.name === "AbortError" ? "timeout" : normalized.message,
      requestId
    }, normalized);
    logFailure(logger, sdkError, startedAt, requestId, options);
    throw sdkError;
  } finally {
    clearTimeout(timeout);
  }
}
function logFailure(logger, error, startedAt, requestId, options) {
  if (options.logFailures === false) return;
  logger.error("HTTP request failed", {
    error,
    method: "POST",
    statusCode: error.context["statusCode"],
    durationMs: Date.now() - startedAt,
    requestId
  });
}
function tryParseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return void 0;
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  postJson
});
