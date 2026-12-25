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
var remote_config_client_exports = {};
__export(remote_config_client_exports, {
  BACKEND_BASE_URL: () => import_defaults.BACKEND_BASE_URL,
  RemoteConfigClient: () => RemoteConfigClient
});
module.exports = __toCommonJS(remote_config_client_exports);
var import_otel_suppress = require("../utils/otel-suppress.js");
var import_defaults = require("../constants/defaults.js");
var import_errors = require("./errors.js");
var import_api_key = require("./api-key.js");
var import_hash = require("../utils/hash.js");
var import_logger = require("../utils/logger.js");
var import_retry_classifier = require("./retry-classifier.js");
var import_proxy = require("../utils/proxy.js");
var import_node_http_client = require("../transport/node-http-client.js");
var import_failover = require("../transport/failover.js");
const NATIVE_FETCH = globalThis.fetch;
const CONTROL_PLANE_TIMEOUT_MS = 5e3;
const INIT_TIMEOUT_MS = 1e4;
const DEFAULT_INIT_RETRIES = 2;
const MAX_INIT_RETRIES = 3;
const INIT_RETRY_BASE_DELAY_MS = 150;
const INIT_RETRY_MAX_DELAY_MS = 1e3;
const CONTROL_PLANE_PATH_PREFIX = "";
class RemoteConfigClient {
  apiKey;
  baseUrl;
  secondary;
  timeoutMs;
  initTimeoutMs;
  initRetries;
  hasCustomFetch;
  fetchImpl;
  constructor(options) {
    (0, import_api_key.validateApiKey)(options.apiKey);
    this.apiKey = options.apiKey;
    const rawBaseUrl = options.baseUrl ?? (0, import_defaults.resolveApiBaseUrl)();
    if (typeof rawBaseUrl === "string" && rawBaseUrl.trim().length === 0) {
      this.baseUrl = "";
      (0, import_defaults.logMissingIngestOriginOnce)((msg) => (0, import_logger.getLogger)().error(msg));
    } else {
      this.baseUrl = normalizeBaseUrl(rawBaseUrl);
    }
    const alternate = process.env.LYNKTRACE_FALLBACK_ENDPOINT?.trim().replace(/\/+$/, "");
    if (alternate && (0, import_failover.validFallback)(this.baseUrl, alternate)) this.secondary = alternate;
    this.timeoutMs = options.timeoutMs ?? CONTROL_PLANE_TIMEOUT_MS;
    this.initTimeoutMs = options.initTimeoutMs ?? options.timeoutMs ?? INIT_TIMEOUT_MS;
    this.initRetries = Math.floor(Math.min(MAX_INIT_RETRIES, Math.max(0, options.initRetries ?? DEFAULT_INIT_RETRIES)));
    this.hasCustomFetch = options.fetchImpl !== void 0;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
  }
  /** Perform the one and only startup request. */
  async initialize(signal) {
    const payload = await this.postInitWithRetry(signal);
    const normalized = normalizeInitResponse(payload);
    if (!normalized) {
      throw new import_errors.SDKError(
        "Init response is missing project, environment, release, or complete configuration",
        "INVALID_INIT_RESPONSE"
      );
    }
    const sdk = normalized.config.sdk;
    if (!isRecord(sdk)) {
      throw new import_errors.SDKError(
        "Init response is missing config.sdk",
        "INVALID_INIT_RESPONSE"
      );
    }
    if (isRecord(payload)) {
      if (payload["projectId"] !== void 0 && payload["projectId"] !== sdk["projectId"]) {
        throw new import_errors.SDKError(
          "Init response identity does not match config.sdk",
          "INVALID_INIT_RESPONSE"
        );
      }
      if (payload["environment"] !== void 0 && payload["environment"] !== sdk["environment"]) {
        throw new import_errors.SDKError(
          "Init response identity does not match config.sdk",
          "INVALID_INIT_RESPONSE"
        );
      }
      if (payload["release"] !== void 0 && payload["release"] !== sdk["release"]) {
        throw new import_errors.SDKError(
          "Init response identity does not match config.sdk",
          "INVALID_INIT_RESPONSE"
        );
      }
    }
    (0, import_logger.getLogger)().debug("[RemoteConfigClient] Init response accepted", {
      endpoint: "/v1/init",
      success: normalized.success,
      projectId: normalized.projectId,
      organizationId: normalized.organizationId,
      environmentId: normalized.environmentId,
      environment: normalized.environment,
      release: normalized.release,
      configRevision: normalized.configRevision,
      configHash: normalized.configHash
    });
    return normalized;
  }
  /** Download a complete replacement snapshot after a telemetry change signal or TTL expiry. */
  async fetchLatest(currentRevision, currentHash) {
    const extraHeaders = {};
    if (currentHash) {
      extraHeaders["If-None-Match"] = currentHash;
      extraHeaders["X-Config-Hash"] = currentHash;
    }
    if (typeof currentRevision === "number" && Number.isFinite(currentRevision)) {
      extraHeaders["X-Config-Revision"] = String(currentRevision);
    }
    const payload = await this.post("/v1/sdk-config", void 0, extraHeaders);
    if (isRecord(payload) && payload["same"] === true) return payload;
    if (isRecord(payload) && "config" in payload) return payload["config"];
    return payload;
  }
  /**
   * Retries only transient startup failures. The configured init timeout is a
   * deadline for the entire sequence, not a timeout per attempt, so enabling
   * reliability never turns a 1.5s startup budget into a multi-second stall.
   */
  async postInitWithRetry(signal) {
    const startedAt = Date.now();
    let lastError;
    for (let attempt = 0; attempt <= this.initRetries; attempt++) {
      if (signal?.aborted) break;
      const elapsedMs = Date.now() - startedAt;
      const remainingMs = this.initTimeoutMs - elapsedMs;
      if (remainingMs <= 0) break;
      const attemptsRemaining = this.initRetries - attempt + 1;
      const attemptTimeoutMs = attemptsRemaining === 1 ? remainingMs : Math.min(remainingMs, Math.max(50, Math.floor(remainingMs * 0.6)));
      try {
        return await this.post("/v1/init", attemptTimeoutMs, void 0, signal);
      } catch (error) {
        lastError = error;
        const decision = (0, import_retry_classifier.classifyError)(error);
        if (signal?.aborted || attempt === this.initRetries || !decision.retryable || decision.slowBackoff) throw error;
        const afterAttemptMs = this.initTimeoutMs - (Date.now() - startedAt);
        if (afterAttemptMs <= 1) break;
        const retryAfterMs2 = retryAfterFrom(error);
        if (retryAfterMs2 !== void 0 && retryAfterMs2 >= afterAttemptMs) throw error;
        const baseExponential = Math.min(
          INIT_RETRY_MAX_DELAY_MS,
          INIT_RETRY_BASE_DELAY_MS * 2 ** attempt
        );
        const jitterMultiplier = 0.5 + Math.random();
        const jitteredDelay = Math.round(baseExponential * jitterMultiplier);
        const delayMs = retryAfterMs2 ?? Math.min(
          jitteredDelay,
          Math.max(1, Math.floor(afterAttemptMs / 2))
        );
        (0, import_logger.getLogger)().debug("[RemoteConfigClient] Retrying transient init failure", {
          endpoint: "/v1/init",
          attempt: attempt + 1,
          retryInMs: delayMs,
          remainingMs: afterAttemptMs,
          errorCode: error instanceof import_errors.SDKError ? error.code : void 0
        });
        await delay(delayMs, signal);
      }
    }
    if (lastError) throw lastError;
    throw new import_errors.SDKError("Control-plane request timed out", "NETWORK_ERROR", {
      reason: "timeout",
      timeoutMs: this.initTimeoutMs
    });
  }
  async post(path, timeoutOverrideMs, extraHeaders, signal) {
    const controller = new AbortController();
    const timeoutMs = timeoutOverrideMs ?? (path === "/v1/init" ? this.initTimeoutMs : this.timeoutMs);
    if (!this.baseUrl) {
      (0, import_defaults.logMissingIngestOriginOnce)((msg) => (0, import_logger.getLogger)().error(msg));
      throw new import_errors.SDKError("no ingest origin configured; transport disabled", "INVALID_URL", {
        reason: "missing_ingest_origin"
      });
    }
    const url = `${this.baseUrl}${CONTROL_PLANE_PATH_PREFIX}${path}`;
    const requestBody = JSON.stringify({});
    const timestamp = String(Date.now());
    const requestPath = new URL(url).pathname;
    const bodyHash = (0, import_hash.sha256)(requestBody);
    const signature = (0, import_hash.hmacSha256)(
      this.apiKey,
      `${timestamp}:POST:${requestPath}:${bodyHash}`
    );
    let timer;
    let onAbort;
    const deadline = new Promise((_resolve, reject) => {
      const rejectTimeout = () => {
        reject(new import_errors.SDKError("Control-plane request timed out", "NETWORK_ERROR", { reason: "timeout", timeoutMs }));
        controller.abort();
      };
      if (signal?.aborted) {
        rejectTimeout();
        return;
      }
      if (signal) {
        onAbort = () => {
          if (timer) clearTimeout(timer);
          rejectTimeout();
        };
        signal.addEventListener("abort", onAbort, { once: true });
      }
      timer = setTimeout(rejectTimeout, timeoutMs);
    });
    try {
      const startedAt = Date.now();
      (0, import_logger.getLogger)().debug("[RemoteConfigClient] Control-plane request started", {
        endpoint: `${CONTROL_PLANE_PATH_PREFIX}${path}`,
        url,
        method: "POST"
      });
      const currentGlobalFetch = globalThis.fetch;
      const useNodeHttp = !this.hasCustomFetch && currentGlobalFetch === NATIVE_FETCH;
      const sendImpl = useNodeHttp ? (input, reqInit) => {
        const target = String(input);
        if ((0, import_proxy.hasProxyForTarget)(target)) {
          const dispatcher2 = (0, import_proxy.getProxyDispatcher)(target);
          return currentGlobalFetch(input, { ...reqInit, ...dispatcher2 ? { dispatcher: dispatcher2 } : {} });
        }
        return (0, import_node_http_client.nodeHttpFetch)(target, reqInit);
      } : this.hasCustomFetch ? this.fetchImpl : currentGlobalFetch;
      const dispatcher = !useNodeHttp ? (0, import_proxy.getProxyDispatcher)(url) : void 0;
      const response = await Promise.race([deadline, (0, import_otel_suppress.withTracingSuppressed)(() => {
        const request = {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...useNodeHttp ? {} : { "Connection": "keep-alive" },
            "x-lynktrace-internal": "1",
            "x-pulse-internal": "1",
            "X-API-Key": this.apiKey,
            "x-pulse-timestamp": timestamp,
            "x-pulse-signature": signature,
            ...extraHeaders ?? {}
          },
          body: requestBody,
          signal: controller.signal,
          redirect: "manual",
          ...dispatcher ? { dispatcher } : {}
        };
        return this.secondary ? (0, import_failover.sendWithFallback)(sendImpl, url, this.secondary + CONTROL_PLANE_PATH_PREFIX + path, request, controller.signal, timeoutMs) : sendImpl(url, request);
      })]);
      if (response.status === 304) {
        return { same: true };
      }
      const text = await Promise.race([deadline, response.text()]);
      const latencyMs = Date.now() - startedAt;
      (0, import_logger.getLogger)().debug("[RemoteConfigClient] Control-plane response received", {
        endpoint: `${CONTROL_PLANE_PATH_PREFIX}${path}`,
        statusCode: response.status,
        ok: response.ok,
        latencyMs,
        responseBytes: Buffer.byteLength(text),
        contentType: response.headers.get("content-type") ?? void 0
      });
      if (!response.ok) {
        const retryAfter = retryAfterMs(response.headers.get("retry-after"));
        throw new import_errors.SDKError("Control-plane request failed", "HTTP_ERROR", {
          statusCode: response.status,
          status: response.status,
          bodySnippet: text.slice(0, 200),
          ...retryAfter !== void 0 ? { retryAfterMs: retryAfter } : {}
        });
      }
      let payload = null;
      if (text) {
        try {
          payload = JSON.parse(text);
        } catch (error) {
          throw new import_errors.SDKError("Control-plane response was not valid JSON", "INVALID_JSON", {
            statusCode: response.status
          }, error);
        }
      }
      if (path === "/v1/init") {
        (0, import_logger.getLogger)().debug("[RemoteConfigClient] Init route response served", summarizeInitRoutePayload(payload));
      }
      return payload;
    } catch (error) {
      if (error instanceof import_errors.SDKError) throw error;
      const normalized = (0, import_errors.toError)(error);
      throw new import_errors.SDKError("Control-plane request failed", "NETWORK_ERROR", {
        reason: normalized.name === "AbortError" ? "timeout" : normalized.message
      }, normalized);
    } finally {
      if (timer) clearTimeout(timer);
      if (signal && onAbort) signal.removeEventListener("abort", onAbort);
    }
  }
}
function summarizeInitRoutePayload(payload) {
  const summary = {
    endpoint: "/v1/init",
    responseType: payload === null ? "null" : Array.isArray(payload) ? "array" : typeof payload
  };
  if (!isRecord(payload)) return summary;
  const config = isRecord(payload["config"]) ? payload["config"] : void 0;
  const sdk = config && isRecord(config["sdk"]) ? config["sdk"] : void 0;
  const meta = config && isRecord(config["meta"]) ? config["meta"] : void 0;
  return {
    ...summary,
    success: payload["success"],
    projectId: payload["projectId"] ?? sdk?.["projectId"],
    organizationId: payload["organizationId"],
    environmentId: payload["environmentId"],
    environment: payload["environment"] ?? sdk?.["environment"],
    release: payload["release"] ?? sdk?.["release"],
    configRevision: payload["configRevision"],
    configHash: payload["configHash"] ?? meta?.["configHash"],
    configSections: config ? Object.keys(config).filter((k) => k !== "profiling").sort() : void 0
  };
}
function normalizeBaseUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      throw new Error("unsupported protocol");
    }
    if (url.username || url.password || url.search || url.hash) {
      throw new Error("base URL cannot contain credentials, search, or hash");
    }
    const cleanPath = url.pathname.replace(/\/+$/, "");
    return `${url.origin}${cleanPath}`;
  } catch (error) {
    throw new import_errors.SDKError("baseUrl must be a valid HTTP(S) URL", "INVALID_URL", { baseUrl: value }, error);
  }
}
function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function retryAfterFrom(error) {
  if (!(error instanceof import_errors.SDKError)) return void 0;
  const value = error.context["retryAfterMs"];
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : void 0;
}
function retryAfterMs(value) {
  if (!value) return void 0;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds * 1e3);
  const timestamp = Date.parse(value);
  if (!Number.isNaN(timestamp)) return Math.max(0, timestamp - Date.now());
  return void 0;
}
function delay(ms, signal) {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
function normalizeInitResponse(payload) {
  if (!isRecord(payload)) return null;
  const config = extractInitConfig(payload);
  if (!isRecord(config) || !isRecord(config["sdk"])) return null;
  const sdk = config["sdk"];
  const meta = isRecord(config["meta"]) ? config["meta"] : null;
  const hasAnyRootIdentity = payload["projectId"] !== void 0 || payload["environment"] !== void 0 || payload["release"] !== void 0;
  let projectId;
  let environment;
  let release;
  if (hasAnyRootIdentity) {
    projectId = isNonEmptyString(payload["projectId"]) ? payload["projectId"] : null;
    environment = isNonEmptyString(payload["environment"]) ? payload["environment"] : null;
    release = isNonEmptyString(payload["release"]) ? payload["release"] : null;
  } else {
    projectId = isNonEmptyString(sdk["projectId"]) ? sdk["projectId"] : null;
    environment = isNonEmptyString(sdk["environment"]) ? sdk["environment"] : null;
    release = isNonEmptyString(sdk["release"]) ? sdk["release"] : null;
  }
  if (!projectId || !environment || !release) return null;
  const organizationId = firstNonEmptyString(payload["organizationId"], sdk["organizationId"]);
  const environmentId = firstNonEmptyString(payload["environmentId"], sdk["environmentId"]);
  const rawRevision = payload["configRevision"] ?? sdk["configRevision"] ?? sdk["configversion"] ?? sdk["configVersion"] ?? (meta ? meta["configRevision"] : void 0);
  const configRevision = typeof rawRevision === "number" && Number.isFinite(rawRevision) || rawRevision === null ? rawRevision : typeof rawRevision === "string" && !isNaN(Number(rawRevision)) ? Number(rawRevision) : void 0;
  const configHash = firstNonEmptyString(payload["configHash"], meta?.["configHash"]);
  return {
    success: payload["success"] === void 0 ? true : payload["success"] === true,
    projectId,
    ...organizationId ? { organizationId } : {},
    ...environmentId ? { environmentId } : {},
    environment,
    release,
    ...isRecord(payload["project"]) ? { project: payload["project"] } : {},
    ...configRevision !== void 0 ? { configRevision } : {},
    ...configHash ? { configHash } : {},
    config
  };
}
function extractInitConfig(payload) {
  if (isRecord(payload["config"])) return payload["config"];
  if (isRecord(payload["body"])) return payload["body"];
  if (isRecord(payload["data"])) return payload["data"];
  if (isRecord(payload["sdk"])) return payload;
  return null;
}
function firstNonEmptyString(...values) {
  for (const value of values) {
    if (isNonEmptyString(value)) return value;
  }
  return null;
}
function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  BACKEND_BASE_URL,
  RemoteConfigClient
});
