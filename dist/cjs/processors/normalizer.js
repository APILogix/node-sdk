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
var normalizer_exports = {};
__export(normalizer_exports, {
  normalizeContextRecord: () => normalizeContextRecord,
  normalizeContextValue: () => normalizeContextValue,
  normalizeEvent: () => normalizeEvent,
  snapshotEvent: () => snapshotEvent
});
module.exports = __toCommonJS(normalizer_exports);
var import_uuid = require("../utils/uuid.js");
var import_time = require("../utils/time.js");
const MAX_STRING_LENGTH = 8192;
const MAX_MESSAGE_LENGTH = 2048;
const MAX_OBJECT_DEPTH = 5;
const MAX_ARRAY_LENGTH = 100;
const MAX_OBJECT_KEYS = 100;
const MAX_EVENT_FIELDS = 200;
const MAX_OBJECT_NODES = 2e3;
const MAX_TOTAL_STRING_CHARS = 512 * 1024;
const MAX_SNAPSHOT_OBJECT_NODES = 1e3;
const MAX_SNAPSHOT_STRING_CHARS = 128 * 1024;
const TYPE_NORMALIZED_FIELDS = {
  error: /* @__PURE__ */ new Set(["message", "name", "context"]),
  request: /* @__PURE__ */ new Set(["url", "method", "headers", "query", "body"]),
  message: /* @__PURE__ */ new Set(["message", "context"]),
  metric: /* @__PURE__ */ new Set(["metricName", "tags"]),
  span: /* @__PURE__ */ new Set(["name", "attributes", "events", "links"]),
  log: /* @__PURE__ */ new Set(["message", "args", "attributes"]),
  profile: /* @__PURE__ */ new Set(["profile", "activeTraceIds"]),
  trace: /* @__PURE__ */ new Set(["rootSpan"]),
  cron_checkin: /* @__PURE__ */ new Set(["monitorSlug"])
};
function createBudget(remainingNodes = MAX_OBJECT_NODES, remainingStringChars = MAX_TOTAL_STRING_CHARS) {
  return {
    remainingNodes,
    remainingStringChars
  };
}
function normalizeEvent(event, metadata) {
  const budget = createBudget();
  const existingTimestamp = event.timestamp;
  const base = {
    ...copyBoundedEventFields(event, budget),
    eventId: event.eventId ? truncateString(event.eventId, 256, budget) : (0, import_uuid.generateId)(),
    timestamp: typeof existingTimestamp === "number" && existingTimestamp > 0 ? existingTimestamp : (0, import_time.epochMs)(),
    // SDK-controlled identity is authoritative. User processors may enrich
    // events, but cannot forge package or SDK versions on the wire.
    metadata
  };
  switch (base.type) {
    case "error":
      return {
        ...base,
        message: truncateString(base.message, MAX_MESSAGE_LENGTH, budget),
        name: truncateString(base.name, 256, budget),
        context: truncateObject(base.context, MAX_OBJECT_DEPTH, 0, /* @__PURE__ */ new WeakSet(), budget)
      };
    case "request":
      return {
        ...base,
        url: truncateString(base.url, MAX_STRING_LENGTH, budget),
        method: truncateString(base.method, 256, budget).toUpperCase(),
        headers: base.headers ? truncateObject(base.headers, MAX_OBJECT_DEPTH, 0, /* @__PURE__ */ new WeakSet(), budget) : void 0,
        query: base.query ? truncateObject(base.query, MAX_OBJECT_DEPTH, 0, /* @__PURE__ */ new WeakSet(), budget) : void 0,
        body: base.body ? truncateObject(base.body, MAX_OBJECT_DEPTH, 0, /* @__PURE__ */ new WeakSet(), budget) : void 0
      };
    case "message":
      return {
        ...base,
        message: truncateString(base.message, MAX_MESSAGE_LENGTH, budget),
        context: base.context ? truncateObject(base.context, MAX_OBJECT_DEPTH, 0, /* @__PURE__ */ new WeakSet(), budget) : void 0
      };
    case "metric":
      return {
        ...base,
        metricName: truncateString(base.metricName, 256, budget),
        tags: base.tags ? truncateObject(base.tags, MAX_OBJECT_DEPTH, 0, /* @__PURE__ */ new WeakSet(), budget) : void 0
      };
    case "span":
      return {
        ...base,
        name: truncateString(base.name, 256, budget),
        attributes: base.attributes ? truncateObject(base.attributes, MAX_OBJECT_DEPTH, 0, /* @__PURE__ */ new WeakSet(), budget) : void 0,
        events: base.events ? base.events.slice(0, MAX_ARRAY_LENGTH).map((e) => ({
          ...e,
          name: truncateString(e.name, 256, budget),
          attributes: e.attributes ? truncateObject(e.attributes, MAX_OBJECT_DEPTH, 0, /* @__PURE__ */ new WeakSet(), budget) : void 0
        })) : void 0,
        links: base.links ? base.links.slice(0, MAX_ARRAY_LENGTH).map((link) => ({
          ...link,
          traceId: truncateString(link.traceId, 256, budget),
          spanId: truncateString(link.spanId, 256, budget)
        })) : void 0
      };
    case "log":
      return {
        ...base,
        message: truncateString(base.message, MAX_MESSAGE_LENGTH, budget),
        level: typeof base.level === "string" ? base.level.toLowerCase() : "info",
        args: Array.isArray(base.args) ? base.args.slice(0, 10).map((arg) => truncateObject(arg, MAX_OBJECT_DEPTH, 0, /* @__PURE__ */ new WeakSet(), budget)) : void 0,
        attributes: base.attributes ? truncateObject(base.attributes, MAX_OBJECT_DEPTH, 0, /* @__PURE__ */ new WeakSet(), budget) : void 0
      };
    case "profile":
      return {
        ...base,
        profile: truncateObject(base.profile, MAX_OBJECT_DEPTH, 0, /* @__PURE__ */ new WeakSet(), budget),
        activeTraceIds: base.activeTraceIds ? base.activeTraceIds.slice(0, MAX_ARRAY_LENGTH).map((id) => truncateString(id, 256, budget)) : void 0
      };
    case "trace":
      return {
        ...base,
        rootSpan: truncateObject(base.rootSpan, MAX_OBJECT_DEPTH, 0, /* @__PURE__ */ new WeakSet(), budget)
      };
    case "cron_checkin":
      return {
        ...base,
        monitorSlug: truncateString(base.monitorSlug, 256, budget)
      };
    default:
      return base;
  }
}
function truncateString(value, maxLength, budget) {
  const allowedLength = budget ? Math.min(maxLength, budget.remainingStringChars) : maxLength;
  if (typeof value !== "string") {
    if (value === void 0 || value === null) return "";
    const result2 = String(value).slice(0, allowedLength);
    if (budget) budget.remainingStringChars -= result2.length;
    return result2;
  }
  const truncated = value.length > allowedLength;
  const result = truncated ? value.slice(0, Math.max(0, allowedLength - 14)) + "...[truncated]" : value;
  if (budget) budget.remainingStringChars -= Math.min(value.length, allowedLength);
  return result;
}
function truncateObject(value, maxDepth, currentDepth = 0, seen = /* @__PURE__ */ new WeakSet(), budget = createBudget()) {
  if (budget.remainingNodes <= 0) return "[truncated]";
  budget.remainingNodes--;
  if (currentDepth >= maxDepth) return "[max depth]";
  if (typeof value === "string") {
    return truncateString(value, MAX_STRING_LENGTH, budget);
  }
  if (typeof value === "function" || typeof value === "symbol") {
    return "[Unserializable]";
  }
  if (typeof value !== "object" || value === null) {
    return value;
  }
  if (seen.has(value)) {
    return "[circular]";
  }
  seen.add(value);
  if (Array.isArray(value)) {
    const truncated = value.slice(0, MAX_ARRAY_LENGTH).map(
      (item) => truncateObject(item, maxDepth, currentDepth + 1, seen, budget)
    );
    if (value.length > MAX_ARRAY_LENGTH) {
      truncated.push(`[...${value.length - MAX_ARRAY_LENGTH} more items]`);
    }
    return truncated;
  }
  const result = /* @__PURE__ */ Object.create(null);
  let count = 0;
  let omitted = false;
  for (const key in value) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) continue;
    if (count >= MAX_OBJECT_KEYS || budget.remainingNodes <= 0) {
      omitted = true;
      break;
    }
    count++;
    if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
    const nested = value[key];
    result[key] = truncateObject(nested, maxDepth, currentDepth + 1, seen, budget);
  }
  if (omitted) result["__truncated"] = "[truncated]";
  return result;
}
function normalizeContextValue(value, maxTotalStringChars = MAX_TOTAL_STRING_CHARS, maxNodes = MAX_OBJECT_NODES) {
  return truncateObject(value, MAX_OBJECT_DEPTH, 0, /* @__PURE__ */ new WeakSet(), createBudget(maxNodes, maxTotalStringChars));
}
function normalizeContextRecord(value, maxKeys = MAX_OBJECT_KEYS, maxTotalStringChars = MAX_TOTAL_STRING_CHARS, maxNodes = MAX_OBJECT_NODES) {
  const result = /* @__PURE__ */ Object.create(null);
  const budget = createBudget(maxNodes, maxTotalStringChars);
  let count = 0;
  let omitted = false;
  for (const key in value) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) continue;
    if (count >= maxKeys || budget.remainingNodes <= 0) {
      omitted = true;
      break;
    }
    count++;
    if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
    result[key] = truncateObject(value[key], MAX_OBJECT_DEPTH, 0, /* @__PURE__ */ new WeakSet(), budget);
  }
  if (omitted) result["__truncated"] = "[truncated]";
  return result;
}
function snapshotEvent(event) {
  return copyBoundedEventFields(
    event,
    createBudget(MAX_SNAPSHOT_OBJECT_NODES, MAX_SNAPSHOT_STRING_CHARS),
    true
  );
}
function copyBoundedEventFields(event, budget, snapshotAllValues = false) {
  const result = /* @__PURE__ */ Object.create(null);
  if (Object.prototype.hasOwnProperty.call(event, "type")) {
    const eventType = event["type"];
    result["type"] = typeof eventType === "string" ? eventType.slice(0, 256) : "message";
  }
  let count = 0;
  let omitted = false;
  for (const key in event) {
    if (!Object.prototype.hasOwnProperty.call(event, key) || key === "type") continue;
    if (count >= MAX_EVENT_FIELDS) {
      omitted = true;
      break;
    }
    count++;
    if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
    const value = event[key];
    const normalizedFields = TYPE_NORMALIZED_FIELDS[event.type];
    if (!snapshotAllValues && (key === "eventId" || key === "timestamp" || key === "metadata" || normalizedFields?.has(key))) {
      result[key] = value;
    } else {
      result[key] = truncateObject(value, MAX_OBJECT_DEPTH, 0, /* @__PURE__ */ new WeakSet(), budget);
    }
  }
  if (omitted) result["__truncated"] = "[truncated]";
  return result;
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  normalizeContextRecord,
  normalizeContextValue,
  normalizeEvent,
  snapshotEvent
});
