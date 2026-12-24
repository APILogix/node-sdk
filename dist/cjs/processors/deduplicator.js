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
var deduplicator_exports = {};
__export(deduplicator_exports, {
  ErrorDeduplicator: () => ErrorDeduplicator,
  TraceDeduplicator: () => TraceDeduplicator,
  errorDeduplicator: () => errorDeduplicator,
  traceDeduplicator: () => traceDeduplicator
});
module.exports = __toCommonJS(deduplicator_exports);
var import_logger = require("../utils/logger.js");
var import_time = require("../utils/time.js");
const DEFAULT_SUPPRESSION_WINDOW_MS = 6e4;
const DEFAULT_MAX_ENTRIES = 5e3;
const CLEANUP_INTERVAL_MS = 3e5;
class LRUCache {
  constructor(capacity) {
    this.capacity = capacity;
  }
  capacity;
  cache = /* @__PURE__ */ new Map();
  // A live cursor avoids rescanning deleted slots on consecutive evictions.
  // Release it on other mutations so a hit-only workload can't pin obsolete
  // backing tables through an idle iterator.
  oldest;
  evict() {
    this.oldest ??= this.cache.keys();
    const key = this.oldest.next();
    if (!key.done) this.cache.delete(key.value);
    if (!this.cache.size) this.oldest = void 0;
  }
  setCapacity(capacity) {
    this.capacity = Math.max(0, capacity);
    while (this.cache.size > this.capacity) this.evict();
    this.oldest = void 0;
  }
  get(key) {
    const val = this.cache.get(key);
    if (val === void 0) return void 0;
    this.delete(key);
    this.cache.set(key, val);
    return val;
  }
  set(key, value) {
    if (this.capacity === 0) return;
    if (this.cache.has(key)) {
      this.delete(key);
    }
    this.setAbsent(key, value);
  }
  /** Insert after a confirmed miss without repeating a Map.has lookup. */
  setAbsent(key, value) {
    if (this.capacity === 0) return;
    if (this.cache.size >= this.capacity) this.evict();
    this.cache.set(key, value);
  }
  has(key) {
    return this.cache.has(key);
  }
  delete(key) {
    this.oldest = void 0;
    return this.cache.delete(key);
  }
  get size() {
    return this.cache.size;
  }
  clear() {
    this.cache.clear();
    this.oldest = void 0;
  }
  entries() {
    return this.cache.entries();
  }
  values() {
    return this.cache.values();
  }
}
class ErrorDeduplicator {
  entries = new LRUCache(DEFAULT_MAX_ENTRIES);
  replaySeen = new LRUCache(1e3);
  maxReplayEntries = 1e3;
  suppressionWindowMs = DEFAULT_SUPPRESSION_WINDOW_MS;
  maxEntries = DEFAULT_MAX_ENTRIES;
  cleanupTimer = null;
  suppressedCount = 0;
  replayDuplicateCount = 0;
  initialized = false;
  configure(options = {}) {
    this.suppressionWindowMs = options.suppressionWindowMs ?? DEFAULT_SUPPRESSION_WINDOW_MS;
    this.maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
    this.entries.setCapacity(this.maxEntries);
  }
  start() {
    if (this.initialized) return;
    this.initialized = true;
    this.cleanupTimer = setInterval(() => this.cleanup(), CLEANUP_INTERVAL_MS);
    this.cleanupTimer.unref();
  }
  stop() {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
    this.initialized = false;
  }
  /**
   * Check if an error fingerprint should be suppressed and track occurrence counts.
   */
  checkDuplicate(fingerprint) {
    const now = (0, import_time.epochMs)();
    const existing = this.entries.get(fingerprint);
    if (!existing) {
      this.entries.setAbsent(fingerprint, { firstSeen: now, lastSeen: now, count: 1 });
      return { isDuplicate: false, occurrenceCount: 1 };
    }
    if (now - existing.firstSeen > this.suppressionWindowMs) {
      const prevCount = existing.count;
      this.entries.set(fingerprint, { firstSeen: now, lastSeen: now, count: 1 });
      return { isDuplicate: false, occurrenceCount: prevCount };
    }
    existing.lastSeen = now;
    existing.count += 1;
    this.suppressedCount += 1;
    return { isDuplicate: true, occurrenceCount: existing.count };
  }
  /**
   * Check if an error fingerprint should be suppressed.
   * Returns true if the error is a duplicate within the suppression window.
   */
  isDuplicate(fingerprint) {
    return this.checkDuplicate(fingerprint).isDuplicate;
  }
  delete(fingerprint) {
    return this.entries.delete(fingerprint);
  }
  /**
   * Get deduplication statistics.
   */
  getStats() {
    let oldest = null;
    let newest = null;
    for (const entry of this.entries.values()) {
      if (oldest === null || entry.firstSeen < oldest) oldest = entry.firstSeen;
      if (newest === null || entry.lastSeen > newest) newest = entry.lastSeen;
    }
    return {
      trackedErrors: this.entries.size,
      suppressedCount: this.suppressedCount,
      replayDuplicateCount: this.replayDuplicateCount,
      cacheSize: this.entries.size,
      cacheCapacity: this.maxEntries,
      oldestEntry: oldest,
      newestEntry: newest
    };
  }
  /**
   * Check if a replayed event is a duplicate.
   * Uses a separate map keyed by replayId to avoid false suppression.
   */
  isReplayDuplicate(fingerprint, replayId) {
    const key = `${fingerprint}:${replayId}`;
    if (this.replaySeen.get(key) !== void 0) {
      this.replayDuplicateCount++;
      return true;
    }
    this.replaySeen.setAbsent(key, (0, import_time.epochMs)());
    return false;
  }
  /**
   * Reset all deduplication state. Also stops the cleanup timer so a
   * subsequent start() can re-arm it cleanly. Idempotent.
   */
  reset() {
    this.stop();
    this.entries.clear();
    this.replaySeen.clear();
    this.suppressedCount = 0;
    this.replayDuplicateCount = 0;
  }
  cleanup() {
    const now = (0, import_time.epochMs)();
    const logger = (0, import_logger.getLogger)();
    let cleaned = 0;
    for (const [fp, entry] of this.entries.entries()) {
      if (now - entry.lastSeen > this.suppressionWindowMs) {
        this.entries.delete(fp);
        cleaned++;
      }
    }
    if (cleaned > 0) {
      logger.debug("Error dedup cleanup", { cleanedEntries: cleaned, remaining: this.entries.size });
    }
  }
}
class TraceDeduplicator {
  entries = new LRUCache(1e4);
  suppressionWindowMs = 6e4;
  configure(options = {}) {
    if (options.suppressionWindowMs !== void 0) this.suppressionWindowMs = options.suppressionWindowMs;
    if (options.maxEntries !== void 0) this.entries.setCapacity(options.maxEntries);
  }
  isDuplicate(traceId) {
    const now = (0, import_time.epochMs)();
    const lastSeen = this.entries.get(traceId);
    if (lastSeen !== void 0 && now - lastSeen < this.suppressionWindowMs) {
      return true;
    }
    if (lastSeen === void 0) this.entries.setAbsent(traceId, now);
    else this.entries.set(traceId, now);
    return false;
  }
  reset() {
    this.entries.clear();
  }
}
const errorDeduplicator = new ErrorDeduplicator();
const traceDeduplicator = new TraceDeduplicator();
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  ErrorDeduplicator,
  TraceDeduplicator,
  errorDeduplicator,
  traceDeduplicator
});
