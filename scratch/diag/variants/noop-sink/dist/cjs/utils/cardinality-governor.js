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
var cardinality_governor_exports = {};
__export(cardinality_governor_exports, {
  CardinalityGovernor: () => CardinalityGovernor,
  cardinalityGovernor: () => cardinalityGovernor
});
module.exports = __toCommonJS(cardinality_governor_exports);
var import_logger = require("./logger.js");
const DEFAULT_BLOCKED_ATTRIBUTES = [
  "userId",
  "user_id",
  "user.id",
  "requestId",
  "request_id",
  "request.id",
  "traceId",
  "trace_id",
  "trace.id",
  "spanId",
  "span_id",
  "span.id",
  "sessionId",
  "session_id",
  "session.id",
  "correlationId",
  "correlation_id",
  "transactionId",
  "transaction_id",
  "ip",
  "ip_address",
  "email",
  "username"
];
const UUID_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const NUMERIC_SEGMENT = /^[0-9]+$/;
const HEX_LONG = /^[0-9a-f]{9,}$/i;
const MONGO_ID = /^[0-9a-f]{24}$/i;
const PREFIXED_ID_SEGMENT = /^[a-z]{2,8}_[a-zA-Z0-9]{6,}$/;
const ULID_OR_TOKEN_SEGMENT = /^(?=[a-zA-Z0-9_-]{16,}$)(?=.*[0-9])(?=.*[a-zA-Z])[a-zA-Z0-9_-]+$/;
class CardinalityGovernor {
  maxDimensionsPerMetric;
  maxSeriesPerMetric;
  maxTotalSeries;
  blockedAttributes;
  enableRouteNormalization;
  // Track unique series per instrument: Map<instrumentName, Map<serializedLabels, lastSeenEpochMs>>
  seriesTracker = /* @__PURE__ */ new Map();
  totalSeries = 0;
  blockedAttributeCount = 0;
  droppedSeriesCount = 0;
  // Periodic eviction timer — resets tracked series every hour so that
  // the cardinality budget can recover after transient spikes. Without
  // this, once maxTotalSeries or maxSeriesPerMetric is hit, new metric
  // series are permanently dropped until the process restarts.
  evictionTimer = null;
  static EVICTION_INTERVAL_MS = 36e5;
  // 1 hour
  constructor(options = {}) {
    this.maxDimensionsPerMetric = options.maxDimensionsPerMetric ?? 10;
    this.maxSeriesPerMetric = options.maxSeriesPerMetric ?? 1e3;
    this.maxTotalSeries = options.maxTotalSeries ?? 5e3;
    this.blockedAttributes = /* @__PURE__ */ new Set([
      ...DEFAULT_BLOCKED_ATTRIBUTES,
      ...options.blockedAttributes ?? []
    ]);
    this.enableRouteNormalization = options.enableRouteNormalization ?? true;
  }
  configure(options) {
    if (options.maxDimensionsPerMetric !== void 0) {
      this.maxDimensionsPerMetric = options.maxDimensionsPerMetric;
    }
    if (options.maxSeriesPerMetric !== void 0) {
      this.maxSeriesPerMetric = options.maxSeriesPerMetric;
    }
    if (options.maxTotalSeries !== void 0) {
      this.maxTotalSeries = options.maxTotalSeries;
    }
  }
  /**
   * Sanitize metric attributes — removes blocked keys, normalizes routes,
   * enforces dimension limits.
   *
   * Returns a cleaned copy of the attributes. Never mutates the input.
   */
  sanitizeAttributes(metricName, attributes) {
    const result = {};
    let dimensionCount = 0;
    const sortedEntries = Object.entries(attributes).sort(([a], [b]) => a.localeCompare(b));
    for (const [key, value] of sortedEntries) {
      if (this.blockedAttributes.has(key)) {
        this.blockedAttributeCount++;
        continue;
      }
      if (dimensionCount >= this.maxDimensionsPerMetric) {
        (0, import_logger.getLogger)().debug("Cardinality governor: dimension limit reached", {
          metric: metricName,
          droppedKey: key,
          maxDimensions: this.maxDimensionsPerMetric
        });
        break;
      }
      let sanitizedValue = typeof value === "string" ? value : String(value ?? "");
      if (this.enableRouteNormalization && isRouteAttribute(key)) {
        sanitizedValue = this.normalizeRoute(sanitizedValue);
      }
      if (sanitizedValue.length > 256) {
        sanitizedValue = sanitizedValue.slice(0, 256);
      }
      result[key] = sanitizedValue;
      dimensionCount++;
    }
    return result;
  }
  /**
   * Check if recording a new series for this metric is allowed.
   * Returns false if cardinality limits would be exceeded.
   */
  canRecordSeries(metricName, attributeKey) {
    const now = Date.now();
    let instrumentSeries = this.seriesTracker.get(metricName);
    if (instrumentSeries && instrumentSeries.has(attributeKey)) {
      instrumentSeries.delete(attributeKey);
      instrumentSeries.set(attributeKey, now);
      return true;
    }
    if (this.totalSeries >= this.maxTotalSeries) {
      this.droppedSeriesCount++;
      return false;
    }
    if (!instrumentSeries) {
      instrumentSeries = /* @__PURE__ */ new Map();
      this.seriesTracker.set(metricName, instrumentSeries);
    }
    if (instrumentSeries.size >= this.maxSeriesPerMetric) {
      this.droppedSeriesCount++;
      (0, import_logger.getLogger)().warn("Cardinality governor: series limit reached for metric", {
        metric: metricName,
        seriesCount: instrumentSeries.size,
        maxSeries: this.maxSeriesPerMetric
      });
      return false;
    }
    instrumentSeries.set(attributeKey, now);
    this.totalSeries++;
    return true;
  }
  /**
   * Normalize a URL path to remove dynamic segments.
   *
   * Examples:
   *   /users/123 → /users/:id
   *   /api/v1/orders/abc-def-123 → /api/v1/orders/:id
   *   /items?page=2&sort=name → /items
   */
  normalizeRoute(path) {
    if (typeof path !== "string") path = String(path ?? "");
    const queryIndex = path.indexOf("?");
    let cleanPath = queryIndex >= 0 ? path.slice(0, queryIndex) : path;
    const hashIndex = cleanPath.indexOf("#");
    if (hashIndex >= 0) {
      cleanPath = cleanPath.slice(0, hashIndex);
    }
    cleanPath = cleanPath.replace(UUID_PATTERN, ":id");
    const segments = cleanPath.split("/");
    const normalized = segments.map((segment) => {
      if (!segment) return segment;
      if (segment === ":id") return segment;
      if (NUMERIC_SEGMENT.test(segment)) return ":id";
      if (MONGO_ID.test(segment)) return ":id";
      if (HEX_LONG.test(segment)) return ":id";
      if (PREFIXED_ID_SEGMENT.test(segment)) return ":id";
      if (ULID_OR_TOKEN_SEGMENT.test(segment)) return ":id";
      return segment;
    });
    return normalized.join("/");
  }
  getStats() {
    return {
      totalSeries: this.totalSeries,
      blockedAttributeCount: this.blockedAttributeCount,
      droppedSeriesCount: this.droppedSeriesCount,
      instrumentCount: this.seriesTracker.size
    };
  }
  reset() {
    this.seriesTracker.clear();
    this.totalSeries = 0;
    this.blockedAttributeCount = 0;
    this.droppedSeriesCount = 0;
  }
  /**
   * Start the periodic eviction timer if not currently running.
   * Safe to call multiple times.
   */
  start() {
    if (!this.evictionTimer) {
      this.evictionTimer = setInterval(() => this.evictStaleSeries(), CardinalityGovernor.EVICTION_INTERVAL_MS);
      this.evictionTimer.unref();
    }
  }
  /**
   * Stop the eviction timer. Call during SDK shutdown to prevent
   * the timer from holding the process alive.
   */
  shutdown() {
    if (this.evictionTimer) {
      clearInterval(this.evictionTimer);
      this.evictionTimer = null;
    }
  }
  /**
   * Periodic eviction — evicts only series that have been idle for longer
   * than EVICTION_INTERVAL_MS (1 hour), preserving active core metric series.
   * Because Map preserves insertion/refresh order (oldest first), this runs
   * in O(1) for active entries and fast breaks as soon as a non-stale entry is hit.
   */
  evictStaleSeries() {
    if (this.seriesTracker.size === 0) return;
    const now = Date.now();
    const staleCutoff = now - CardinalityGovernor.EVICTION_INTERVAL_MS;
    let evictedSeries = 0;
    let evictedInstruments = 0;
    for (const [metricName, instrumentSeries] of this.seriesTracker.entries()) {
      for (const [seriesKey, lastSeen] of instrumentSeries.entries()) {
        if (lastSeen <= staleCutoff) {
          instrumentSeries.delete(seriesKey);
          this.totalSeries = Math.max(0, this.totalSeries - 1);
          evictedSeries++;
        } else {
          break;
        }
      }
      if (instrumentSeries.size === 0) {
        this.seriesTracker.delete(metricName);
        evictedInstruments++;
      }
    }
    if (evictedSeries > 0) {
      (0, import_logger.getLogger)().debug("Cardinality governor: evicted stale series", {
        evictedInstruments,
        evictedSeries,
        remainingSeries: this.totalSeries
      });
    }
  }
}
function isRouteAttribute(key) {
  const routeKeys = [
    "http.route",
    "http.target",
    "http.url",
    "url.path",
    "route",
    "path",
    "endpoint"
  ];
  return routeKeys.includes(key);
}
const cardinalityGovernor = new CardinalityGovernor();
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  CardinalityGovernor,
  cardinalityGovernor
});
