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
var retry_classifier_exports = {};
__export(retry_classifier_exports, {
  classifyError: () => classifyError,
  isPermanentError: () => isPermanentError,
  isRetryableError: () => isRetryableError,
  isSlowBackoffError: () => isSlowBackoffError
});
module.exports = __toCommonJS(retry_classifier_exports);
var import_errors = require("./errors.js");
function classifyError(error) {
  if (!error) {
    return { retryable: false, permanent: true, reason: "unknown_null_error" };
  }
  if (error instanceof import_errors.SDKError) {
    if (error.code === "NETWORK_ERROR") {
      return { retryable: true, permanent: false, reason: "network_error" };
    }
    if (error.code === "INVALID_JSON") {
      const status = error.context["statusCode"];
      if (typeof status === "number" && (status >= 500 || status === 408 || status === 425 || status === 429)) {
        return { retryable: true, permanent: false, reason: `http_${status}_transient_invalid_json` };
      }
      return { retryable: true, permanent: false, slowBackoff: true, reason: "invalid_json" };
    }
    if (error.code === "INVALID_INIT_RESPONSE" || error.code === "INVALID_REMOTE_CONFIG") {
      return { retryable: true, permanent: false, slowBackoff: true, reason: error.code.toLowerCase() };
    }
    if (error.code === "INVALID_INIT_OPTIONS" || error.code === "INVALID_API_KEY" || error.code === "SDK_API_KEY_MISSING" || error.code === "SDK_ALREADY_INITIALIZED" || error.code === "INVALID_URL") {
      return { retryable: false, permanent: true, reason: error.code.toLowerCase() };
    }
    if (error.code === "HTTP_ERROR") {
      const status = error.context["statusCode"];
      const retryAfterMs = typeof error.context["retryAfterMs"] === "number" ? error.context["retryAfterMs"] : void 0;
      if (typeof status === "number") {
        if (status === 401 || status === 403) {
          return { retryable: false, permanent: true, reason: `http_${status}_auth_forbidden`, retryAfterMs };
        }
        if (status === 404) {
          return { retryable: true, permanent: false, slowBackoff: true, reason: "http_404_not_found", retryAfterMs };
        }
        if (status === 400) {
          return { retryable: false, permanent: true, reason: "http_400_bad_request", retryAfterMs };
        }
        if (status === 408 || status === 425 || status === 429 || status >= 500) {
          return { retryable: true, permanent: false, reason: `http_${status}`, retryAfterMs };
        }
        if (status >= 400 && status < 500) {
          return { retryable: false, permanent: true, reason: `http_${status}_client_error`, retryAfterMs };
        }
      }
    }
  }
  if (error instanceof TypeError && /fetch|network|getaddrinfo|econnrefused/i.test(error.message)) {
    return { retryable: true, permanent: false, reason: "fetch_network_error" };
  }
  const message = error instanceof Error ? error.message : String(error);
  if (/econnrefused|etimedout|enotfound|abort/i.test(message)) {
    return { retryable: true, permanent: false, reason: "transient_system_error" };
  }
  return { retryable: false, permanent: true, reason: "unclassified_error" };
}
function isRetryableError(error) {
  return classifyError(error).retryable;
}
function isPermanentError(error) {
  return classifyError(error).permanent;
}
function isSlowBackoffError(error) {
  return classifyError(error).slowBackoff === true;
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  classifyError,
  isPermanentError,
  isRetryableError,
  isSlowBackoffError
});
