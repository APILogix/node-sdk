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
var sanitizer_exports = {};
__export(sanitizer_exports, {
  MAX_SCRUB_STRING_LENGTH: () => MAX_SCRUB_STRING_LENGTH,
  apiPayloadScrubber: () => apiPayloadScrubber,
  sanitizeEvent: () => sanitizeEvent,
  sanitizeHeaders: () => sanitizeHeaders
});
module.exports = __toCommonJS(sanitizer_exports);
var import_defaults = require("../constants/defaults.js");
const DEFAULT_SENSITIVE_KEYS_PATTERN = /(?:password|passwd|secret|token|api[-_]?key|api[-_]?secret|authorization|cookie|session[-_]?id|credential|private[-_]?key|access[-_]?token|refresh[-_]?token|x-api-key|x-auth-token)/i;
const DEFAULT_SENSITIVE_HEADERS = ["authorization", "cookie", "set-cookie", "x-api-key", "proxy-authorization"];
const PII_PATTERNS = Object.freeze([
  // ─── Identity / contact PII ─────────────────────────────────────────
  // Start only at the beginning of a local-part run. Retrying at every
  // character of a long non-email string otherwise takes quadratic time.
  { pattern: /(?<![a-zA-Z0-9._%+-])[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, replacement: "[email]" },
  { pattern: /\b(?:\d{4}[-\s]?){3}\d{4}\b/g, replacement: "[card]" },
  { pattern: /\b\d{3}-\d{2}-\d{4}\b/g, replacement: "[ssn]" },
  { pattern: /\b(?:\+1[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}\b/g, replacement: "[phone]" },
  // ─── Auth tokens (most common shapes) ───────────────────────────────
  { pattern: /Bearer\s+[A-Za-z0-9._~+/=-]+/g, replacement: "Bearer [REDACTED]" },
  // JWT: three base64url segments separated by dots, header always eyJ.
  { pattern: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{0,}\b/g, replacement: "[jwt]" },
  // ─── Cloud / vendor credentials ────────────────────────────────────
  { pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, replacement: "[aws-access-key]" },
  { pattern: /\b(aws[_-]?secret[_-]?access[_-]?key|aws[_-]?secret)\b\s*[:=]\s*['"]?[A-Za-z0-9/+=]{40}['"]?/gi, replacement: "$1=[REDACTED]" },
  { pattern: /\bgh[posru]_[A-Za-z0-9]{36,}\b/g, replacement: "[gh-token]" },
  { pattern: /\bxox[bpaers]-[A-Za-z0-9-]{10,}\b/g, replacement: "[slack-token]" },
  { pattern: /\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g, replacement: "[stripe-key]" },
  { pattern: /\bAIza[0-9A-Za-z_-]{35}\b/g, replacement: "[google-api-key]" },
  // ─── Database connection strings ───────────────────────────────────
  { pattern: /\b(?:postgres|postgresql|mysql|mariadb|mongodb(?:\+srv)?|redis|rediss|amqp|amqps|mssql|jdbc:[a-z]+):\/\/[^\s"'<>]+/gi, replacement: "[db-url]" },
  // ─── PEM-encoded keys / certificates ───────────────────────────────
  { pattern: /-----BEGIN [A-Z][A-Z0-9 ]+-----[\s\S]+?-----END [A-Z][A-Z0-9 ]+-----/g, replacement: "[pem]" },
  // ─── Generic key=value redaction (kept last; broadest pattern) ─────
  { pattern: /\b(api[-_]?key|api[-_]?secret|access[-_]?token|refresh[-_]?token|client[-_]?secret|password|secret|token|authorization|x-api-key|x-auth-token)=([^&\s]+)/gi, replacement: "$1=[REDACTED]" }
]);
const REDACTED = "[REDACTED]";
const TRUNCATED = "[TRUNCATED]";
const MAX_SCRUB_STRING_LENGTH = 8 * 1024;
const MAX_SANITIZE_DEPTH = 10;
const MAX_OBJECT_KEYS = 200;
const MAX_SANITIZE_NODES = 2e3;
const MAX_SANITIZE_TOTAL_STRING_CHARS = 512 * 1024;
function createSanitizeBudget() {
  return {
    remainingNodes: MAX_SANITIZE_NODES,
    remainingStringChars: MAX_SANITIZE_TOTAL_STRING_CHARS
  };
}
class ApiPayloadScrubber {
  customHeaders = /* @__PURE__ */ new Set();
  customKeysPattern = null;
  redactRequestBody = false;
  redactResponseBody = false;
  configure(config = {}) {
    const userHeaders = Array.isArray(config.sensitiveHeaders) ? config.sensitiveHeaders : [];
    this.customHeaders = /* @__PURE__ */ new Set([
      ...DEFAULT_SENSITIVE_HEADERS,
      ...userHeaders.map((h) => h.toLowerCase())
    ]);
    const userKeys = Array.isArray(config.sensitiveKeys) ? config.sensitiveKeys : [];
    const allKeys = [.../* @__PURE__ */ new Set([...import_defaults.IMMUTABLE_FLOOR_FIELDS, ...userKeys])];
    if (allKeys.length > 0) {
      const escapedKeys = allKeys.map((k) => k.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&"));
      this.customKeysPattern = new RegExp(`(?:${escapedKeys.join("|")})`, "i");
    }
    this.redactRequestBody = config.redactRequestBody ?? false;
    this.redactResponseBody = config.redactResponseBody ?? false;
  }
  /**
   * Main entry point for the event pipeline.
   * Deep-scrubs PII and explicitly governs API payloads (headers, query, bodies).
   */
  sanitizeEvent(event) {
    if (event.type === "request") {
      this.scrubRequestEvent(event, createSanitizeBudget());
    } else if (event.type === "span") {
      this.scrubSpanEvent(event);
    }
    return this.sanitizeValue(event, 0, createSanitizeBudget());
  }
  scrubRequestEvent(event, budget) {
    if (event.headers) {
      event.headers = this.sanitizeHeaders(event.headers, budget);
    }
    if (this.redactRequestBody) {
      if (event.body) {
        event.body = REDACTED;
      }
      if (event.bodySize !== void 0) {
      }
    }
  }
  scrubSpanEvent(event) {
    if (!event.attributes) return;
    const attrs = event.attributes;
    if (this.redactRequestBody && attrs["http.request.body"]) {
      attrs["http.request.body"] = REDACTED;
    }
    if (this.redactResponseBody && attrs["http.response.body"]) {
      attrs["http.response.body"] = REDACTED;
    }
    let count = 0;
    for (const key in attrs) {
      if (!Object.prototype.hasOwnProperty.call(attrs, key)) continue;
      if (count++ >= MAX_OBJECT_KEYS) break;
      if (key.startsWith("http.request.header.") || key.startsWith("http.response.header.")) {
        const headerName = key.split(".").pop() || "";
        if (this.isSensitiveHeader(headerName)) {
          attrs[key] = REDACTED;
        }
      }
    }
  }
  /**
   * Sanitize HTTP headers explicitly.
   */
  sanitizeHeaders(headers, budget = createSanitizeBudget()) {
    const sanitized = /* @__PURE__ */ Object.create(null);
    let count = 0;
    for (const key in headers) {
      if (!Object.prototype.hasOwnProperty.call(headers, key)) continue;
      if (count >= MAX_OBJECT_KEYS || budget.remainingNodes <= 0) {
        sanitized["__truncated"] = "additional headers omitted";
        break;
      }
      count++;
      budget.remainingNodes--;
      const value = headers[key];
      if (this.isSensitiveHeader(key) || this.isSensitiveKey(key)) {
        sanitized[key] = REDACTED;
      } else if (typeof value === "string") {
        sanitized[key] = this.sanitizeString(value, budget);
      } else {
        sanitized[key] = this.sanitizeObject(value, 0, /* @__PURE__ */ new WeakSet(), budget);
      }
    }
    return sanitized;
  }
  isSensitiveHeader(headerName) {
    const normalized = headerName.toLowerCase();
    return DEFAULT_SENSITIVE_HEADERS.includes(normalized) || this.customHeaders.has(normalized);
  }
  isSensitiveKey(key) {
    if (this.customKeysPattern && this.customKeysPattern.test(key)) return true;
    return DEFAULT_SENSITIVE_KEYS_PATTERN.test(key);
  }
  sanitizeValue(root, depth, budget) {
    const seen = /* @__PURE__ */ new WeakSet();
    return this.sanitizeObject(root, depth, seen, budget);
  }
  sanitizeObject(value, depth, seen, budget) {
    if (budget.remainingNodes <= 0) return TRUNCATED;
    budget.remainingNodes--;
    if (depth >= MAX_SANITIZE_DEPTH) return TRUNCATED;
    if (value === null || value === void 0) return value;
    if (typeof value === "string") return this.sanitizeString(value, budget);
    if (typeof value === "bigint") return value.toString();
    if (typeof value === "function" || typeof value === "symbol") return "[Unserializable]";
    if (typeof value !== "object") return value;
    const obj = value;
    if (obj instanceof Date) return obj.toISOString();
    if (obj instanceof RegExp) return obj.toString();
    if (typeof Buffer !== "undefined" && Buffer.isBuffer(obj)) {
      return `[Binary:${obj.byteLength}b]`;
    }
    if (obj instanceof Uint8Array) {
      return `[Binary:${obj.byteLength}b]`;
    }
    if (seen.has(obj)) return "[Circular]";
    seen.add(obj);
    try {
      if (obj instanceof Map) {
        const result2 = [];
        let count2 = 0;
        for (const [key, nested] of obj) {
          if (count2 >= MAX_OBJECT_KEYS || budget.remainingNodes <= 0) break;
          result2.push([
            this.sanitizeObject(key, depth + 1, seen, budget),
            this.sanitizeObject(nested, depth + 1, seen, budget)
          ]);
          count2++;
        }
        if (obj.size > count2) result2.push(TRUNCATED);
        return result2;
      }
      if (obj instanceof Set) {
        const result2 = [];
        let count2 = 0;
        for (const nested of obj) {
          if (count2 >= MAX_OBJECT_KEYS || budget.remainingNodes <= 0) break;
          result2.push(this.sanitizeObject(nested, depth + 1, seen, budget));
          count2++;
        }
        if (obj.size > count2) result2.push(TRUNCATED);
        return result2;
      }
      if (Array.isArray(value)) {
        const result2 = [];
        const limit = Math.min(value.length, MAX_OBJECT_KEYS);
        for (let i = 0; i < limit; i++) {
          if (budget.remainingNodes <= 0) break;
          result2.push(this.sanitizeObject(value[i], depth + 1, seen, budget));
        }
        if (value.length > result2.length) {
          result2.push(TRUNCATED);
        }
        return result2;
      }
      const result = /* @__PURE__ */ Object.create(null);
      let count = 0;
      let truncated = false;
      for (const key in value) {
        if (!Object.prototype.hasOwnProperty.call(value, key)) continue;
        if (count >= MAX_OBJECT_KEYS || budget.remainingNodes <= 0) {
          truncated = true;
          break;
        }
        count++;
        if (!isSafeKey(key)) continue;
        const nested = value[key];
        if (this.isSensitiveKey(key)) {
          result[key] = REDACTED;
        } else {
          result[key] = this.sanitizeObject(nested, depth + 1, seen, budget);
        }
      }
      if (truncated) result["__truncated"] = "additional keys omitted";
      return result;
    } finally {
      seen.delete(obj);
    }
  }
  sanitizeString(value, budget) {
    const allowedChars = Math.min(MAX_SCRUB_STRING_LENGTH, budget.remainingStringChars);
    const truncated = value.length > allowedChars;
    let sanitized = truncated ? value.slice(0, allowedChars) : value;
    budget.remainingStringChars -= sanitized.length;
    for (const { pattern, replacement } of PII_PATTERNS) {
      if (pattern.source.startsWith("\\beyJ")) {
        sanitized = replaceJwtTokens(sanitized);
      } else {
        sanitized = sanitized.replace(pattern, replacement);
      }
    }
    return truncated ? `${sanitized}\u2026[truncated]` : sanitized;
  }
}
function replaceJwtTokens(value) {
  return value.replace(/[A-Za-z0-9_.-]+/g, (token) => {
    const firstDot = token.indexOf(".");
    const secondDot = firstDot < 0 ? -1 : token.indexOf(".", firstDot + 1);
    if (firstDot < 4 || secondDot < 0 || secondDot === token.length - 1) return token;
    const header = token.slice(0, firstDot);
    const payload = token.slice(firstDot + 1, secondDot);
    const signature = token.slice(secondDot + 1);
    return header.startsWith("eyJ") && header.length >= 11 && payload.startsWith("eyJ") && payload.length >= 11 && signature.length >= 8 && /^[A-Za-z0-9_-]+$/.test(header) && /^[A-Za-z0-9_-]+$/.test(payload) && /^[A-Za-z0-9_-]+$/.test(signature) ? "[jwt]" : token;
  });
}
const apiPayloadScrubber = new ApiPayloadScrubber();
function sanitizeEvent(event) {
  return apiPayloadScrubber.sanitizeEvent(event);
}
function sanitizeHeaders(headers) {
  return apiPayloadScrubber.sanitizeHeaders(headers);
}
function isSafeKey(key) {
  return key !== "__proto__" && key !== "constructor" && key !== "prototype";
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  MAX_SCRUB_STRING_LENGTH,
  apiPayloadScrubber,
  sanitizeEvent,
  sanitizeHeaders
});
