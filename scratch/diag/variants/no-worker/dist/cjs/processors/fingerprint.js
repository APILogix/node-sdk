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
var fingerprint_exports = {};
__export(fingerprint_exports, {
  generateFingerprint: () => generateFingerprint,
  resetFingerprintCache: () => resetFingerprintCache
});
module.exports = __toCommonJS(fingerprint_exports);
var import_hash = require("../utils/hash.js");
const FINGERPRINT_CACHE_SIZE = 1e3;
const FINGERPRINT_CACHE_TTL_MS = 6e4;
const fingerprintCache = /* @__PURE__ */ new Map();
function getCachedFingerprint(key) {
  const entry = fingerprintCache.get(key);
  if (!entry) return void 0;
  if (Date.now() > entry.expiresAt) {
    fingerprintCache.delete(key);
    return void 0;
  }
  fingerprintCache.delete(key);
  fingerprintCache.set(key, entry);
  return entry.value;
}
function setCachedFingerprint(key, value) {
  if (fingerprintCache.size >= FINGERPRINT_CACHE_SIZE) {
    const oldest = fingerprintCache.keys().next().value;
    if (oldest !== void 0) {
      fingerprintCache.delete(oldest);
    }
  }
  fingerprintCache.set(key, { value, expiresAt: Date.now() + FINGERPRINT_CACHE_TTL_MS });
}
function generateFingerprint(error, stackFrames, customFingerprint) {
  if (customFingerprint) {
    const cached2 = getCachedFingerprint(customFingerprint);
    if (cached2) return cached2;
    const value2 = (0, import_hash.sha256)(customFingerprint);
    setCachedFingerprint(customFingerprint, value2);
    return value2;
  }
  const parts = [error.name];
  const inAppFrames = stackFrames.filter((f) => f.inApp);
  if (inAppFrames.length > 0) {
    for (const frame of inAppFrames) {
      const normalizedFile = normalizeForFingerprint(frame.filename);
      parts.push(`${frame.function}@${normalizedFile}`);
    }
  } else {
    for (const frame of stackFrames.slice(0, 5)) {
      const normalizedFile = normalizeForFingerprint(frame.filename);
      parts.push(`${frame.function}@${normalizedFile}`);
    }
  }
  parts.push(normalizeErrorMessage(error.message));
  const key = parts.join("|");
  const cached = getCachedFingerprint(key);
  if (cached) return cached;
  const value = (0, import_hash.sha256)(key);
  setCachedFingerprint(key, value);
  return value;
}
function normalizeForFingerprint(filename) {
  if (!filename) return "<unknown>";
  return filename.replace(/[?#].*$/, "").replace(/:\d+:\d+$/, "").replace(/\\/g, "/");
}
function resetFingerprintCache() {
  fingerprintCache.clear();
}
function normalizeErrorMessage(message) {
  if (!message || typeof message !== "string") return "";
  return message.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "<UUID>").replace(/\b[0-9a-f]{40}\b/gi, "<H>").replace(/\b[0-9a-f]{64}\b/gi, "<H>").replace(/\b\d+\b/g, "<N>").replace(/"[^"]*"/g, "<S>").replace(/'[^']*'/g, "<S>");
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  generateFingerprint,
  resetFingerprintCache
});
