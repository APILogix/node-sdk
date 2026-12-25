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
var buffer_budget_exports = {};
__export(buffer_budget_exports, {
  SharedBufferBudget: () => SharedBufferBudget,
  sdkBufferBudget: () => sdkBufferBudget
});
module.exports = __toCommonJS(buffer_budget_exports);
var import_limits = require("../constants/limits.js");
class SharedBufferBudget {
  totalBytes = 0;
  limitBytes;
  reclaimers = /* @__PURE__ */ new Set();
  reclaiming = false;
  constructor(limitBytes = import_limits.DEFAULT_MAX_MEMORY_MB * 1024 * 1024) {
    this.limitBytes = Math.max(1, Math.floor(limitBytes));
  }
  get limit() {
    return this.limitBytes;
  }
  get usedBytes() {
    return this.totalBytes;
  }
  setLimitBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return;
    this.limitBytes = Math.max(1, Math.floor(bytes));
  }
  charge(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return;
    this.totalBytes += bytes;
  }
  release(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return;
    this.totalBytes = Math.max(0, this.totalBytes - bytes);
  }
  register(reclaimer) {
    this.reclaimers.add(reclaimer);
    return () => {
      this.reclaimers.delete(reclaimer);
    };
  }
  /**
   * Ensure `neededBytes` fits under `limitBytes`, evicting from registered
   * reclaimers whose priority rank is <= `maxEvictPriority` in ascending order.
   * Returns true if space is available afterwards.
   */
  ensureSpace(neededBytes, maxEvictPriority) {
    if (this.totalBytes + neededBytes <= this.limitBytes) return true;
    if (this.reclaiming || maxEvictPriority < 0) return false;
    this.reclaiming = true;
    try {
      const candidates = [];
      for (const reclaimer of this.reclaimers) {
        if (reclaimer.priority <= maxEvictPriority) candidates.push(reclaimer);
      }
      candidates.sort((a, b) => a.priority - b.priority);
      for (const candidate of candidates) {
        const deficit = this.totalBytes + neededBytes - this.limitBytes;
        if (deficit <= 0) return true;
        candidate.reclaim(deficit);
      }
      return this.totalBytes + neededBytes <= this.limitBytes;
    } finally {
      this.reclaiming = false;
    }
  }
  reset() {
    this.totalBytes = 0;
    this.reclaimers.clear();
  }
}
const sdkBufferBudget = new SharedBufferBudget();
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  SharedBufferBudget,
  sdkBufferBudget
});
