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
  SPAN_ATTR_COUNT_SHIFT: () => SPAN_ATTR_COUNT_SHIFT,
  SPAN_ATTR_LONGEST_MASK: () => SPAN_ATTR_LONGEST_MASK,
  getNormalizationStats: () => getNormalizationStats,
  getValidatedSpanAttributes: () => getValidatedSpanAttributes,
  isValidatedSpanAttributes: () => isValidatedSpanAttributes,
  normalizeContextRecord: () => normalizeContextRecord,
  normalizeContextValue: () => normalizeContextValue,
  normalizeEvent: () => normalizeEvent,
  normalizeOwnedSpan: () => normalizeOwnedSpan,
  rememberSpanAttributes: () => rememberSpanAttributes,
  snapshotEvent: () => snapshotEvent
});
module.exports = __toCommonJS(normalizer_exports);
var import_uuid = require("../utils/uuid.js");
var import_time = require("../utils/time.js");
var import_span_tree = require("../utils/span-tree.js");
const MAX_STRING_LENGTH = 8192;
const MAX_MESSAGE_LENGTH = 2048;
const MAX_OBJECT_DEPTH = 5;
const MAX_ARRAY_LENGTH = 100;
const MAX_HISTOGRAM_BUCKETS = 512;
const MAX_OBJECT_KEYS = 100;
const MAX_EVENT_FIELDS = 200;
const MAX_OBJECT_NODES = 2e3;
const MAX_TOTAL_STRING_CHARS = 512 * 1024;
const MAX_SNAPSHOT_OBJECT_NODES = 1e3;
const MAX_SNAPSHOT_STRING_CHARS = 128 * 1024;
const SPAN_ATTR_LONGEST_MASK = 1048575;
const SPAN_ATTR_COUNT_SHIFT = 1048576;
const validatedAttributes = /* @__PURE__ */ new WeakMap();
function rememberSpanAttributes(attrs, count, longest) {
  if (count < 0 || longest < 0 || longest > SPAN_ATTR_LONGEST_MASK) return;
  validatedAttributes.set(attrs, count * SPAN_ATTR_COUNT_SHIFT + longest);
}
function getValidatedSpanAttributes(attrs) {
  if (!attrs || typeof attrs !== "object") return void 0;
  return validatedAttributes.get(attrs);
}
function isValidatedSpanAttributes(attrs) {
  return getValidatedSpanAttributes(attrs) !== void 0;
}
const MAX_TRACE_OBJECT_NODES = 25e4;
const MAX_TRACE_STRING_CHARS = 4 * 1024 * 1024;
let normalizationPasses = 0;
let snapshotPasses = 0;
let truncatedTraceNodes = 0;
function getNormalizationStats() {
  return { normalizations: normalizationPasses, snapshots: snapshotPasses, truncatedTraceNodes };
}
const TYPE_NORMALIZED_FIELDS = {
  error: /* @__PURE__ */ new Set(["message", "name", "context"]),
  request: /* @__PURE__ */ new Set(["url", "method", "headers", "query", "body"]),
  message: /* @__PURE__ */ new Set(["message", "context"]),
  metric: /* @__PURE__ */ new Set(["metricName", "tags", "buckets"]),
  span: /* @__PURE__ */ new Set(["name", "attributes", "events", "links"]),
  log: /* @__PURE__ */ new Set(["message", "args", "attributes"]),
  trace: /* @__PURE__ */ new Set(["rootSpan"]),
  cron_checkin: /* @__PURE__ */ new Set(["monitorSlug"])
};
function createBudget(remainingNodes = MAX_OBJECT_NODES, remainingStringChars = MAX_TOTAL_STRING_CHARS) {
  return {
    remainingNodes,
    remainingStringChars,
    remainingKeyChars: Math.max(1024, remainingStringChars)
  };
}
function admitKey(key, budget) {
  if (key.length > 1024 || key.length > budget.remainingKeyChars) return false;
  budget.remainingKeyChars -= key.length;
  return true;
}
function normalizeOwnedSpan(span, metadata) {
  const attrs = span.attributes;
  let chars = 0;
  let count = 0;
  let simple = !!attrs && Object.getPrototypeOf(attrs) === null;
  if (simple) {
    for (const key in attrs) {
      const v = attrs[key];
      if (++count > MAX_OBJECT_KEYS || key.length > 1024 || key === "constructor" || key === "__proto__" || key === "prototype" || typeof v !== "number" && typeof v !== "boolean" && typeof v !== "string" || typeof v === "string" && (v.length > MAX_STRING_LENGTH || (chars += v.length) > MAX_SNAPSHOT_STRING_CHARS)) {
        simple = false;
        break;
      }
    }
  }
  if (!simple) {
    const { resource: _shared, ...rest } = span;
    return normalizeEvent(rest, metadata);
  }
  normalizationPasses++;
  const budget = createBudget();
  const output = { type: "span", timestamp: (0, import_time.epochMs)(), metadata };
  for (const key of Object.keys(span)) {
    if (key === "resource" || key === "metadata" || key === "type" || key === "__lynktraceInternal" || key === "__pulseInternal" || key === "__proto__" || key === "prototype" || key === "constructor") continue;
    if (key === "name") output.name = truncateString(span.name, 256, budget);
    else if (key === "attributes") output.attributes = attrs;
    else if (key === "events" || key === "links") output[key] = [];
    else output[key] = truncateObject(span[key], MAX_OBJECT_DEPTH, 0, void 0, budget);
  }
  return output;
}
function normalizeEvent(event, metadata) {
  normalizationPasses++;
  const budget = event.type === "trace" ? createBudget(MAX_TRACE_OBJECT_NODES, MAX_TRACE_STRING_CHARS) : createBudget();
  const existingTimestamp = event.timestamp;
  const base = copyBoundedEventFields(event, budget);
  base.eventId = event.eventId ? truncateString(event.eventId, 256, budget) : (0, import_uuid.generateId)();
  base.timestamp = typeof existingTimestamp === "number" && existingTimestamp > 0 ? existingTimestamp : (0, import_time.epochMs)();
  base.metadata = metadata;
  switch (base.type) {
    case "error":
      base.message = truncateString(base.message, MAX_MESSAGE_LENGTH, budget);
      base.name = truncateString(base.name, 256, budget);
      base.context = truncateObject(base.context, MAX_OBJECT_DEPTH, 0, void 0, budget);
      return base;
    case "request":
      base.url = truncateString(base.url, MAX_STRING_LENGTH, budget);
      base.method = truncateString(base.method, 256, budget).toUpperCase();
      base.headers = base.headers ? truncateObject(base.headers, MAX_OBJECT_DEPTH, 0, void 0, budget) : void 0;
      base.query = base.query ? truncateObject(base.query, MAX_OBJECT_DEPTH, 0, void 0, budget) : void 0;
      base.body = base.body ? truncateObject(base.body, MAX_OBJECT_DEPTH, 0, void 0, budget) : void 0;
      return base;
    case "message":
      base.message = truncateString(base.message, MAX_MESSAGE_LENGTH, budget);
      base.context = base.context ? truncateObject(base.context, MAX_OBJECT_DEPTH, 0, void 0, budget) : void 0;
      return base;
    case "metric":
      base.metricName = truncateString(base.metricName, 256, budget);
      base.tags = base.tags ? truncateObject(base.tags, MAX_OBJECT_DEPTH, 0, void 0, budget) : void 0;
      if (base.buckets !== void 0) {
        base.buckets = normalizeMetricBuckets(base.buckets);
      }
      return base;
    case "span": {
      base.name = truncateString(base.name, 256, budget);
      base.attributes = base.attributes ? truncateObject(base.attributes, MAX_OBJECT_DEPTH, 0, void 0, budget) : void 0;
      const events = base.events;
      if (events) {
        const len = Math.min(events.length, MAX_ARRAY_LENGTH);
        const out = new Array(len);
        for (let i = 0; i < len; i++) {
          const e = events[i];
          out[i] = {
            ...e,
            name: truncateString(e.name, 256, budget),
            attributes: e.attributes ? truncateObject(e.attributes, MAX_OBJECT_DEPTH, 0, void 0, budget) : void 0
          };
        }
        base.events = out;
      } else {
        base.events = void 0;
      }
      const links = base.links;
      if (links) {
        const len = Math.min(links.length, MAX_ARRAY_LENGTH);
        const out = new Array(len);
        for (let i = 0; i < len; i++) {
          const link = links[i];
          out[i] = {
            ...link,
            traceId: truncateString(link.traceId, 256, budget),
            spanId: truncateString(link.spanId, 256, budget)
          };
        }
        base.links = out;
      } else {
        base.links = void 0;
      }
      return base;
    }
    case "log": {
      base.message = truncateString(base.message, MAX_MESSAGE_LENGTH, budget);
      base.level = typeof base.level === "string" ? base.level.toLowerCase() : "info";
      if (Array.isArray(base.args)) {
        const len = Math.min(base.args.length, 10);
        const out = new Array(len);
        for (let i = 0; i < len; i++) out[i] = truncateObject(base.args[i], MAX_OBJECT_DEPTH, 0, void 0, budget);
        base.args = out;
      } else {
        base.args = void 0;
      }
      base.attributes = base.attributes ? truncateObject(base.attributes, MAX_OBJECT_DEPTH, 0, void 0, budget) : void 0;
      return base;
    }
    case "trace":
      base.rootSpan = normalizeSpanNode(base.rootSpan, void 0, budget);
      return base;
    case "cron_checkin":
      base.monitorSlug = truncateString(base.monitorSlug, 256, budget);
      if (typeof base.monitorName === "string") {
        base.monitorName = truncateString(base.monitorName, 256, budget);
      }
      return base;
    default:
      return base;
  }
}
function normalizeSpanNode(span, seen, budget) {
  return (0, import_span_tree.mapSpanTree)(span, (node) => {
    if (budget.remainingNodes <= 0) {
      truncatedTraceNodes++;
      return { name: truncateString(node.name, 256, budget) };
    }
    budget.remainingNodes--;
    const result = {};
    let count = 0;
    let omitted = false;
    const record = node;
    for (const key in record) {
      if (key === "children" || !Object.prototype.hasOwnProperty.call(record, key)) continue;
      if (count >= MAX_OBJECT_KEYS || budget.remainingNodes <= 0) {
        omitted = true;
        break;
      }
      count++;
      if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
      if (!admitKey(key, budget)) {
        omitted = true;
        continue;
      }
      try {
        const nested = record[key];
        if (nested === null || nested === void 0 || typeof nested === "number" || typeof nested === "boolean") {
          result[key] = nested;
        } else if (key === "attributes" && isValidatedSpanAttributes(nested)) {
          result[key] = nested;
        } else if (typeof nested === "object") {
          seen ??= /* @__PURE__ */ new WeakSet();
          result[key] = truncateObject(nested, MAX_OBJECT_DEPTH, 1, seen, budget);
        } else {
          result[key] = truncateObject(nested, MAX_OBJECT_DEPTH, 1, void 0, budget);
        }
      } catch {
        result[key] = "[Unserializable]";
      }
    }
    if (omitted) result["__truncated"] = "[truncated]";
    result.name = truncateString(node.name, 256, budget);
    return result;
  });
}
function truncateString(value, maxLength, budget) {
  const allowedLength = budget ? Math.min(maxLength, budget.remainingStringChars) : maxLength;
  if (typeof value !== "string") {
    if (value === void 0 || value === null) return "";
    const str = String(value);
    let sliceLen = Math.min(str.length, allowedLength);
    if (sliceLen > 0 && sliceLen < str.length) {
      const code = str.charCodeAt(sliceLen - 1);
      if (code >= 55296 && code <= 56319) {
        sliceLen -= 1;
      }
    }
    const result2 = str.slice(0, sliceLen);
    if (budget) budget.remainingStringChars -= result2.length;
    return result2;
  }
  if (value.length <= allowedLength) {
    if (budget) budget.remainingStringChars -= value.length;
    return value;
  }
  const suffix = "...[truncated]";
  let targetLen = Math.max(0, allowedLength - suffix.length);
  if (targetLen > 0 && targetLen < value.length) {
    const code = value.charCodeAt(targetLen - 1);
    if (code >= 55296 && code <= 56319) {
      targetLen -= 1;
    }
  }
  const result = value.slice(0, targetLen) + suffix.slice(0, allowedLength);
  if (budget) budget.remainingStringChars -= Math.min(value.length, allowedLength);
  return result;
}
function truncateObject(value, maxDepth, currentDepth = 0, seen = void 0, budget = createBudget()) {
  if (budget.remainingNodes <= 0) return "[truncated]";
  budget.remainingNodes--;
  if (currentDepth >= maxDepth) return "[max depth]";
  if (typeof value === "string") {
    return truncateString(value, MAX_STRING_LENGTH, budget);
  }
  if (typeof value === "bigint") {
    return truncateString(value.toString(), MAX_STRING_LENGTH, budget);
  }
  if (typeof value === "function" || typeof value === "symbol") {
    return "[Unserializable]";
  }
  if (typeof value !== "object" || value === null) {
    return value;
  }
  if (seen?.has(value)) {
    return "[circular]";
  }
  seen?.add(value);
  try {
    if (Array.isArray(value)) {
      const len = value.length;
      const limit = len > MAX_ARRAY_LENGTH ? MAX_ARRAY_LENGTH : len;
      const truncated = new Array(len > MAX_ARRAY_LENGTH ? limit + 1 : limit);
      for (let i = 0; i < limit; i++) {
        const item = value[i];
        if (item !== null && typeof item === "object" && !seen) {
          seen = /* @__PURE__ */ new WeakSet();
          seen.add(value);
        }
        truncated[i] = truncateObject(item, maxDepth, currentDepth + 1, seen, budget);
      }
      if (len > MAX_ARRAY_LENGTH) {
        truncated[limit] = `[...${len - MAX_ARRAY_LENGTH} more items]`;
      }
      return truncated;
    }
    const result = {};
    if (ArrayBuffer.isView(value) && "length" in value && Number(value.length) > MAX_OBJECT_KEYS) {
      const view = value;
      for (let i = 0; i < MAX_OBJECT_KEYS && budget.remainingNodes > 0; i++) {
        if (!admitKey(String(i), budget)) break;
        const item = view[i];
        if (item !== null && typeof item === "object" && !seen) {
          seen = /* @__PURE__ */ new WeakSet();
          seen.add(value);
        }
        result[i] = truncateObject(item, maxDepth, currentDepth + 1, seen, budget);
      }
      result["__truncated"] = "[truncated]";
      return result;
    }
    let count = 0;
    let omitted = false;
    const record = value;
    const isNullProto = Object.getPrototypeOf(record) === null;
    for (const key in record) {
      if (!isNullProto && !Object.prototype.hasOwnProperty.call(record, key)) continue;
      if (count >= MAX_OBJECT_KEYS || budget.remainingNodes <= 0) {
        omitted = true;
        break;
      }
      count++;
      if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
      if (!admitKey(key, budget)) {
        omitted = true;
        continue;
      }
      try {
        const nested = record[key];
        if (typeof nested === "string") {
          if (budget.remainingNodes <= 0) result[key] = "[truncated]";
          else if (currentDepth + 1 >= maxDepth) {
            budget.remainingNodes--;
            result[key] = "[max depth]";
          } else {
            budget.remainingNodes--;
            result[key] = truncateString(nested, MAX_STRING_LENGTH, budget);
          }
        } else if (nested === null || typeof nested !== "object") {
          if (typeof nested === "bigint" || typeof nested === "function" || typeof nested === "symbol") {
            result[key] = truncateObject(nested, maxDepth, currentDepth + 1, seen, budget);
          } else if (budget.remainingNodes <= 0) {
            result[key] = "[truncated]";
          } else {
            budget.remainingNodes--;
            result[key] = currentDepth + 1 >= maxDepth ? "[max depth]" : nested;
          }
        } else {
          if (!seen) {
            seen = /* @__PURE__ */ new WeakSet();
            seen.add(value);
          }
          result[key] = truncateObject(nested, maxDepth, currentDepth + 1, seen, budget);
        }
      } catch {
        result[key] = "[Unserializable]";
      }
    }
    if (omitted) result["__truncated"] = "[truncated]";
    return result;
  } finally {
    seen?.delete(value);
  }
}
function normalizeFiniteNumberArray(raw) {
  if (!Array.isArray(raw)) return void 0;
  const limit = Math.min(raw.length, MAX_HISTOGRAM_BUCKETS);
  const out = new Array();
  for (let i = 0; i < limit; i++) {
    const v = raw[i];
    if (typeof v === "number" && Number.isFinite(v)) out.push(v);
  }
  return out;
}
function normalizeMetricBuckets(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return void 0;
  const src = raw;
  const out = {};
  for (const key of ["scale", "offset", "zeroCount", "negativeOffset", "zeroThreshold"]) {
    const v = src[key];
    if (typeof v === "number" && Number.isFinite(v)) out[key] = v;
  }
  for (const key of ["positiveCounts", "negativeCounts", "boundaries"]) {
    const arr = normalizeFiniteNumberArray(src[key]);
    if (arr !== void 0) out[key] = arr;
  }
  return Object.keys(out).length > 0 ? out : void 0;
}
function normalizeContextValue(value, maxTotalStringChars = MAX_TOTAL_STRING_CHARS, maxNodes = MAX_OBJECT_NODES) {
  return truncateObject(value, MAX_OBJECT_DEPTH, 0, void 0, createBudget(maxNodes, maxTotalStringChars));
}
function normalizeContextRecord(value, maxKeys = MAX_OBJECT_KEYS, maxTotalStringChars = MAX_TOTAL_STRING_CHARS, maxNodes = MAX_OBJECT_NODES) {
  const result = /* @__PURE__ */ Object.create(null);
  if (!value || typeof value !== "object") return result;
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
    if (!admitKey(key, budget)) {
      omitted = true;
      continue;
    }
    try {
      result[key] = truncateObject(value[key], MAX_OBJECT_DEPTH, 0, void 0, budget);
    } catch {
      result[key] = "[Unserializable]";
    }
  }
  if (omitted) result["__truncated"] = "[truncated]";
  return result;
}
function snapshotEvent(event) {
  snapshotPasses++;
  return copyBoundedEventFields(
    event,
    createBudget(event.type === "trace" ? 5e4 : MAX_SNAPSHOT_OBJECT_NODES, MAX_SNAPSHOT_STRING_CHARS),
    true
  );
}
function copyBoundedEventFields(event, budget, snapshotAllValues = false) {
  const result = {};
  if (Object.prototype.hasOwnProperty.call(event, "type")) {
    const eventType = event["type"];
    result["type"] = typeof eventType === "string" ? eventType.slice(0, 256) : "message";
  }
  let count = 0;
  let omitted = false;
  const record = event;
  const isNullProto = Object.getPrototypeOf(record) === null;
  const normalizedFields = TYPE_NORMALIZED_FIELDS[event.type];
  for (const key in record) {
    if (!isNullProto && !Object.prototype.hasOwnProperty.call(record, key) || key === "type") continue;
    if (!snapshotAllValues && (key === "__lynktraceInternal" || key === "__pulseInternal")) continue;
    if (count >= MAX_EVENT_FIELDS) {
      omitted = true;
      break;
    }
    count++;
    if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
    if (!admitKey(key, budget)) {
      omitted = true;
      continue;
    }
    let value;
    try {
      value = record[key];
    } catch {
      result[key] = "[Unserializable]";
      continue;
    }
    if (snapshotAllValues && event.type === "trace" && key === "rootSpan") {
      result[key] = normalizeSpanNode(value, void 0, budget);
    } else if (!snapshotAllValues && (key === "eventId" || key === "timestamp" || key === "metadata" || normalizedFields?.has(key))) {
      result[key] = value;
    } else if (typeof value === "string") {
      if (budget.remainingNodes <= 0) result[key] = "[truncated]";
      else {
        budget.remainingNodes--;
        result[key] = truncateString(value, MAX_STRING_LENGTH, budget);
      }
    } else if (value === null || typeof value !== "object") {
      if (typeof value === "bigint" || typeof value === "function" || typeof value === "symbol") {
        result[key] = truncateObject(value, MAX_OBJECT_DEPTH, 0, void 0, budget);
      } else if (budget.remainingNodes <= 0) {
        result[key] = "[truncated]";
      } else {
        budget.remainingNodes--;
        result[key] = value;
      }
    } else {
      result[key] = truncateObject(value, MAX_OBJECT_DEPTH, 0, void 0, budget);
    }
  }
  if (omitted) result["__truncated"] = "[truncated]";
  return result;
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  SPAN_ATTR_COUNT_SHIFT,
  SPAN_ATTR_LONGEST_MASK,
  getNormalizationStats,
  getValidatedSpanAttributes,
  isValidatedSpanAttributes,
  normalizeContextRecord,
  normalizeContextValue,
  normalizeEvent,
  normalizeOwnedSpan,
  rememberSpanAttributes,
  snapshotEvent
});
