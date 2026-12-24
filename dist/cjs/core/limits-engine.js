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
var limits_engine_exports = {};
__export(limits_engine_exports, {
  LimitsEngine: () => LimitsEngine
});
module.exports = __toCommonJS(limits_engine_exports);
var import_logger = require("../utils/logger.js");
class LimitsEngine {
  static instance = null;
  config;
  destroyed = false;
  constructor(config) {
    this.config = { ...config };
  }
  static initialize(config) {
    if (LimitsEngine.instance) {
      LimitsEngine.instance.destroy();
    }
    LimitsEngine.instance = new LimitsEngine(config);
    return LimitsEngine.instance;
  }
  static getInstance() {
    return LimitsEngine.instance;
  }
  // ─── Attribute Limiting ───────────────────────────────────────────────────
  fitsSpanAttributes(count, longest) {
    return count <= this.config.maxSpanAttributes && longest <= this.config.maxAttributeLength;
  }
  /**
   * Enforce attribute limits on an event. Returns a new event (never mutates).
   */
  enforceAttributeLimits(event) {
    if (!("attributes" in event || "context" in event || "tags" in event)) return event;
    const clone = { ...event };
    if ("attributes" in clone && typeof clone["attributes"] === "object" && clone["attributes"] !== null) {
      clone["attributes"] = this.trimAttributes(
        clone["attributes"],
        this.config.maxSpanAttributes,
        this.config.maxAttributeLength
      );
    }
    if ("context" in clone && typeof clone["context"] === "object" && clone["context"] !== null) {
      clone["context"] = this.trimAttributes(
        clone["context"],
        this.config.maxSpanAttributes,
        this.config.maxAttributeLength
      );
    }
    if ("tags" in clone && typeof clone["tags"] === "object" && clone["tags"] !== null) {
      clone["tags"] = this.trimAttributes(
        clone["tags"],
        this.config.maxSpanAttributes,
        this.config.maxAttributeLength
      );
    }
    return clone;
  }
  // ─── Payload Size Check ───────────────────────────────────────────────────
  /** Returns true if the payload is within the configured size limit. */
  checkPayloadSize(serializedBytes) {
    if (serializedBytes > this.config.maxPayloadSize) {
      (0, import_logger.getLogger)().warn(
        "[LimitsEngine] Payload size exceeds configured limit"
      );
      return false;
    }
    return true;
  }
  /** Maximum spans allowed in a single trace. */
  getMaxSpansPerTrace() {
    return this.config.maxSpansPerTrace;
  }
  // ─── Config Change ────────────────────────────────────────────────────────
  handleConfigChange(_diff, newConfig) {
    if (this.destroyed) return;
    this.config = { ...newConfig.limits };
    (0, import_logger.getLogger)().info("[LimitsEngine] Limits updated");
  }
  getConfig() {
    return { ...this.config };
  }
  // ─── Private ──────────────────────────────────────────────────────────────
  trimAttributes(attrs, maxCount, maxLength) {
    let count = 0;
    let changed = false;
    for (const key in attrs) {
      if (!Object.prototype.hasOwnProperty.call(attrs, key)) continue;
      if (++count > maxCount || this.needsTruncation(attrs[key], maxLength)) {
        changed = true;
        break;
      }
    }
    if (!changed) return attrs;
    count = 0;
    const result = /* @__PURE__ */ Object.create(null);
    let omitted = false;
    for (const key in attrs) {
      if (!Object.prototype.hasOwnProperty.call(attrs, key)) continue;
      if (count >= maxCount) {
        omitted = true;
        break;
      }
      const value = attrs[key];
      const truncated = this.truncateValue(value, maxLength);
      result[key] = truncated;
      count++;
    }
    if (omitted) (0, import_logger.getLogger)().warn("[LimitsEngine] Trimmed attributes beyond the configured limit");
    return result;
  }
  needsTruncation(value, maxLength) {
    return typeof value === "string" && value.length > maxLength;
  }
  truncateValue(value, maxLength) {
    if (typeof value === "string" && value.length > maxLength) {
      return value.slice(0, maxLength) + "\u2026";
    }
    return value;
  }
  destroy() {
    this.destroyed = true;
    LimitsEngine.instance = null;
  }
  static reset() {
    if (LimitsEngine.instance) {
      LimitsEngine.instance.destroy();
    }
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  LimitsEngine
});
