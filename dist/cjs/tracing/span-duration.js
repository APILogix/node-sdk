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
var span_duration_exports = {};
__export(span_duration_exports, {
  SpanDurationTracker: () => SpanDurationTracker,
  computeExclusiveDuration: () => computeExclusiveDuration,
  spanDurationTracker: () => spanDurationTracker
});
module.exports = __toCommonJS(span_duration_exports);
var import_runtime_modules = require("../core/runtime-modules.js");
var import_logger = require("../utils/logger.js");
let lastAnomalyLogTimeMs = 0;
const ANOMALY_LOG_THROTTLE_MS = 1e3;
function computeExclusiveDuration(parentStartMs, parentEndMs, childIntervals, spanName) {
  const inclusiveDuration = Math.max(0, parentEndMs - parentStartMs);
  if (childIntervals.length === 0) {
    return { inclusiveDuration, exclusiveDuration: inclusiveDuration, childDuration: 0 };
  }
  const validIntervals = [];
  const JITTER_TOLERANCE_MS = 20;
  for (const child of childIntervals) {
    if (child.startTime < parentStartMs - JITTER_TOLERANCE_MS || child.endTime > parentEndMs + JITTER_TOLERANCE_MS) {
      const now = Date.now();
      if (now - lastAnomalyLogTimeMs >= ANOMALY_LOG_THROTTLE_MS) {
        lastAnomalyLogTimeMs = now;
        (0, import_logger.getLogger)().warn("Span timing anomaly: child interval exceeds parent boundaries", {
          spanName,
          parentStartMs,
          parentEndMs,
          childStartTime: child.startTime,
          childEndTime: child.endTime
        });
      }
    }
    const clampedStart = Math.max(parentStartMs, child.startTime);
    const clampedEnd = Math.min(parentEndMs, child.endTime);
    if (clampedStart < clampedEnd) {
      if (childIntervals.length === 1) {
        const childDuration2 = clampedEnd - clampedStart;
        return { inclusiveDuration, exclusiveDuration: Math.max(0, inclusiveDuration - childDuration2), childDuration: childDuration2 };
      }
      validIntervals.push({ start: clampedStart, end: clampedEnd });
    }
  }
  if (validIntervals.length === 0) {
    return { inclusiveDuration, exclusiveDuration: inclusiveDuration, childDuration: 0 };
  }
  validIntervals.sort((a, b) => a.start - b.start || a.end - b.end);
  const merged = [validIntervals[0]];
  for (let i = 1; i < validIntervals.length; i++) {
    const current = validIntervals[i];
    const last = merged[merged.length - 1];
    if (current.start <= last.end) {
      last.end = Math.max(last.end, current.end);
    } else {
      merged.push({ start: current.start, end: current.end });
    }
  }
  let childDuration = 0;
  for (const interval of merged) {
    childDuration += interval.end - interval.start;
  }
  const exclusiveDuration = Math.max(0, inclusiveDuration - childDuration);
  return { inclusiveDuration, exclusiveDuration, childDuration };
}
class SpanDurationTracker {
  /**
   * Max number of traces to track concurrently. Beyond this, oldest
   * traces are evicted to prevent unbounded memory growth.
   */
  static MAX_TRACES = 1e4;
  static MAX_INTERVALS = 1e5;
  static MAX_PER_TRACE = 1e4;
  intervalCount = 0;
  /**
   * Max age (ms) of a trace entry before it's eligible for eviction.
   * Prevents stale entries from accumulating if a root span is never
   * exported (e.g., dropped by cost governor).
   */
  static MAX_AGE_MS = 5 * 60 * 1e3;
  // 5 minutes
  /** Map<traceId, Map<parentSpanId, SpanInterval[]>> */
  traces = /* @__PURE__ */ new Map();
  /**
   * Record a child span's interval under its parent.
   * Called during span export for every span that has a parentSpanId.
   */
  recordChildInterval(traceId, parentSpanId, startTime, endTime) {
    let traceEntry = this.traces.get(traceId);
    if (this.intervalCount >= SpanDurationTracker.MAX_INTERVALS) {
      this.evictStaleTraces();
      if (this.intervalCount >= SpanDurationTracker.MAX_INTERVALS) return;
      traceEntry = this.traces.get(traceId);
    }
    if (!traceEntry) {
      if (this.traces.size >= SpanDurationTracker.MAX_TRACES) {
        this.evictStaleTraces();
      }
      traceEntry = { count: 0, children: /* @__PURE__ */ new Map(), createdAt: Date.now() };
      this.traces.set(traceId, traceEntry);
    }
    if (traceEntry.count >= SpanDurationTracker.MAX_PER_TRACE) return;
    let intervals = traceEntry.children.get(parentSpanId);
    if (!intervals) {
      intervals = [];
      traceEntry.children.set(parentSpanId, intervals);
    }
    const exists = intervals.some(
      (i) => Math.abs(i.startTime - startTime) < 1e-3 && Math.abs(i.endTime - endTime) < 1e-3
    );
    if (!exists) {
      intervals.push({ startTime, endTime });
      traceEntry.count++;
      this.intervalCount++;
    }
  }
  /**
   * Get buffered child intervals for a specific span.
   * Returns an empty array if no children have been recorded.
   */
  getChildIntervals(traceId, spanId) {
    const traceEntry = this.traces.get(traceId);
    if (!traceEntry) return [];
    return traceEntry.children.get(spanId) ?? [];
  }
  /**
   * Remove all data for a trace. Call after the root span is exported
   * to free memory.
   */
  cleanupTrace(traceId) {
    this.intervalCount -= this.traces.get(traceId)?.count ?? 0;
    this.traces.delete(traceId);
  }
  /**
   * Evict traces older than MAX_AGE_MS or the oldest entries if still
   * at capacity.
   */
  evictStaleTraces() {
    const now = Date.now();
    for (const [id, entry] of this.traces) {
      if (now - entry.createdAt <= SpanDurationTracker.MAX_AGE_MS && this.traces.size < SpanDurationTracker.MAX_TRACES && this.intervalCount < SpanDurationTracker.MAX_INTERVALS) break;
      this.cleanupTrace(id);
    }
  }
  /** Reset all state — for testing or reinit. @internal */
  reset() {
    this.intervalCount = 0;
    this.traces.clear();
  }
}
const spanDurationTracker = new SpanDurationTracker();
import_runtime_modules.runtimeModules.spanDuration = { reset: () => spanDurationTracker.reset() };
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  SpanDurationTracker,
  computeExclusiveDuration,
  spanDurationTracker
});
