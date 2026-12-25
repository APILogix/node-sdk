/**
 * Event normalizer — ensures all events have required fields with safe defaults.
 * Truncates oversized strings and limits object depth to prevent memory issues.
 */
import { generateId } from '../utils/uuid.js';
import { epochMs } from '../utils/time.js';
import { mapSpanTree } from '../utils/span-tree.js';
const MAX_STRING_LENGTH = 8192;
const MAX_MESSAGE_LENGTH = 2048;
const MAX_OBJECT_DEPTH = 5;
const MAX_ARRAY_LENGTH = 100;
const MAX_HISTOGRAM_BUCKETS = 512;
const MAX_OBJECT_KEYS = 100;
const MAX_EVENT_FIELDS = 200;
const MAX_OBJECT_NODES = 2_000;
const MAX_TOTAL_STRING_CHARS = 512 * 1024;
const MAX_SNAPSHOT_OBJECT_NODES = 1_000;
const MAX_SNAPSHOT_STRING_CHARS = 128 * 1024;
// Avoid allocating `{ count, longest }` per span by packing both into one Smi:
// low 20 bits = longest value length (<= 1,048,575), high bits = attribute count.
export const SPAN_ATTR_LONGEST_MASK = 0xfffff;
export const SPAN_ATTR_COUNT_SHIFT = 1048576;
const validatedAttributes = new WeakMap();
/** Record a private SDK-owned flat scalar span attribute dictionary (no Object.freeze overhead). */
export function rememberSpanAttributes(attrs, count, longest) {
    if (count < 0 || longest < 0 || longest > SPAN_ATTR_LONGEST_MASK)
        return;
    validatedAttributes.set(attrs, count * SPAN_ATTR_COUNT_SHIFT + longest);
}
export function getValidatedSpanAttributes(attrs) {
    if (!attrs || typeof attrs !== 'object')
        return undefined;
    return validatedAttributes.get(attrs);
}
export function isValidatedSpanAttributes(attrs) {
    return getValidatedSpanAttributes(attrs) !== undefined;
}
const MAX_TRACE_OBJECT_NODES = 250_000;
const MAX_TRACE_STRING_CHARS = 4 * 1024 * 1024;
let normalizationPasses = 0;
let snapshotPasses = 0;
let truncatedTraceNodes = 0;
/** Internal diagnostics for measuring traversal work across extension boundaries. */
export function getNormalizationStats() {
    return { normalizations: normalizationPasses, snapshots: snapshotPasses, truncatedTraceNodes };
}
const TYPE_NORMALIZED_FIELDS = {
    error: new Set(['message', 'name', 'context']),
    request: new Set(['url', 'method', 'headers', 'query', 'body']),
    message: new Set(['message', 'context']),
    metric: new Set(['metricName', 'tags', 'buckets']),
    span: new Set(['name', 'attributes', 'events', 'links']),
    log: new Set(['message', 'args', 'attributes']),
    trace: new Set(['rootSpan']),
    cron_checkin: new Set(['monitorSlug']),
};
function createBudget(remainingNodes = MAX_OBJECT_NODES, remainingStringChars = MAX_TOTAL_STRING_CHARS) {
    return {
        remainingNodes,
        remainingStringChars,
        remainingKeyChars: Math.max(1024, remainingStringChars),
    };
}
function admitKey(key, budget) {
    // Omit rather than truncate names, which could collide or change redaction.
    if (key.length > 1024 || key.length > budget.remainingKeyChars)
        return false;
    budget.remainingKeyChars -= key.length;
    return true;
}
/** Normalize an SDK-owned OTel span without duplicating its scalar dictionary.
 * The provider labels travel separately and are merged under the current policy.
 * Public events and spans with events or links never use this path. */
export function normalizeOwnedSpan(span, metadata) {
    const attrs = span.attributes;
    let chars = 0;
    let count = 0;
    let simple = !!attrs && Object.getPrototypeOf(attrs) === null;
    if (simple) {
        for (const key in attrs) {
            const v = attrs[key];
            if (++count > MAX_OBJECT_KEYS || key.length > 1024 || key === 'constructor' || key === '__proto__' ||
                key === 'prototype' || (typeof v !== 'number' && typeof v !== 'boolean' && typeof v !== 'string') ||
                (typeof v === 'string' && (v.length > MAX_STRING_LENGTH || (chars += v.length) > MAX_SNAPSHOT_STRING_CHARS))) {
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
    const output = { type: 'span', timestamp: epochMs(), metadata };
    for (const key of Object.keys(span)) {
        if (key === 'resource' || key === 'metadata' || key === 'type' || key === '__lynktraceInternal' ||
            key === '__pulseInternal' || key === '__proto__' || key === 'prototype' || key === 'constructor')
            continue;
        if (key === 'name')
            output.name = truncateString(span.name, 256, budget);
        else if (key === 'attributes')
            output.attributes = attrs;
        else if (key === 'events' || key === 'links')
            output[key] = [];
        else
            output[key] = truncateObject(span[key], MAX_OBJECT_DEPTH, 0, undefined, budget);
    }
    return output;
}
/**
 * Normalize an event — fills in missing required fields, truncates oversized data.
 */
export function normalizeEvent(event, metadata) {
    normalizationPasses++;
    const budget = event.type === 'trace'
        ? createBudget(MAX_TRACE_OBJECT_NODES, MAX_TRACE_STRING_CHARS)
        : createBudget();
    // `timestamp` is present on every event variant except `TraceEvent`, which
    // carries timing on `rootSpan.startTime`. Read it via an unknown-cast so
    // the assignment stays compatible with the discriminated union.
    const existingTimestamp = event.timestamp;
    const base = copyBoundedEventFields(event, budget);
    base.eventId = event.eventId ? truncateString(event.eventId, 256, budget) : generateId();
    base.timestamp = typeof existingTimestamp === 'number' && existingTimestamp > 0
        ? existingTimestamp
        : epochMs();
    // SDK-controlled identity is authoritative. User processors may enrich
    // events, but cannot forge package or SDK versions on the wire.
    base.metadata = metadata;
    switch (base.type) {
        case 'error':
            base.message = truncateString(base.message, MAX_MESSAGE_LENGTH, budget);
            base.name = truncateString(base.name, 256, budget);
            base.context = truncateObject(base.context, MAX_OBJECT_DEPTH, 0, undefined, budget);
            return base;
        case 'request':
            base.url = truncateString(base.url, MAX_STRING_LENGTH, budget);
            base.method = truncateString(base.method, 256, budget).toUpperCase();
            base.headers = base.headers ? truncateObject(base.headers, MAX_OBJECT_DEPTH, 0, undefined, budget) : undefined;
            base.query = base.query ? truncateObject(base.query, MAX_OBJECT_DEPTH, 0, undefined, budget) : undefined;
            base.body = base.body ? truncateObject(base.body, MAX_OBJECT_DEPTH, 0, undefined, budget) : undefined;
            return base;
        case 'message':
            base.message = truncateString(base.message, MAX_MESSAGE_LENGTH, budget);
            base.context = base.context ? truncateObject(base.context, MAX_OBJECT_DEPTH, 0, undefined, budget) : undefined;
            return base;
        case 'metric':
            base.metricName = truncateString(base.metricName, 256, budget);
            base.tags = base.tags ? truncateObject(base.tags, MAX_OBJECT_DEPTH, 0, undefined, budget) : undefined;
            if (base.buckets !== undefined) {
                base.buckets = normalizeMetricBuckets(base.buckets);
            }
            return base;
        case 'span': {
            base.name = truncateString(base.name, 256, budget);
            base.attributes = base.attributes ? truncateObject(base.attributes, MAX_OBJECT_DEPTH, 0, undefined, budget) : undefined;
            const events = base.events;
            if (events) {
                const len = Math.min(events.length, MAX_ARRAY_LENGTH);
                const out = new Array(len);
                for (let i = 0; i < len; i++) {
                    const e = events[i];
                    out[i] = {
                        ...e,
                        name: truncateString(e.name, 256, budget),
                        attributes: e.attributes ? truncateObject(e.attributes, MAX_OBJECT_DEPTH, 0, undefined, budget) : undefined,
                    };
                }
                base.events = out;
            }
            else {
                base.events = undefined;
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
                        spanId: truncateString(link.spanId, 256, budget),
                    };
                }
                base.links = out;
            }
            else {
                base.links = undefined;
            }
            return base;
        }
        case 'log': {
            base.message = truncateString(base.message, MAX_MESSAGE_LENGTH, budget);
            base.level = typeof base.level === 'string' ? base.level.toLowerCase() : 'info';
            if (Array.isArray(base.args)) {
                const len = Math.min(base.args.length, 10);
                const out = new Array(len);
                for (let i = 0; i < len; i++)
                    out[i] = truncateObject(base.args[i], MAX_OBJECT_DEPTH, 0, undefined, budget);
                base.args = out;
            }
            else {
                base.args = undefined;
            }
            base.attributes = base.attributes ? truncateObject(base.attributes, MAX_OBJECT_DEPTH, 0, undefined, budget) : undefined;
            return base;
        }
        case 'trace':
            base.rootSpan = normalizeSpanNode(base.rootSpan, undefined, budget);
            return base;
        case 'cron_checkin':
            base.monitorSlug = truncateString(base.monitorSlug, 256, budget);
            if (typeof base.monitorName === 'string') {
                base.monitorName = truncateString(base.monitorName, 256, budget);
            }
            return base;
        default:
            return base;
    }
}
/**
 * Normalize an aggregated span tree without truncating child hierarchy by object depth.
 * Bounded by span hierarchy and node budget rather than shallow object depth.
 */
function normalizeSpanNode(span, seen, budget) {
    return mapSpanTree(span, node => {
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
            if (key === 'children' || !Object.prototype.hasOwnProperty.call(record, key))
                continue;
            if (count >= MAX_OBJECT_KEYS || budget.remainingNodes <= 0) {
                omitted = true;
                break;
            }
            count++;
            if (key === '__proto__' || key === 'constructor' || key === 'prototype')
                continue;
            if (!admitKey(key, budget)) {
                omitted = true;
                continue;
            }
            try {
                const nested = record[key];
                if (nested === null || nested === undefined || typeof nested === 'number' || typeof nested === 'boolean') {
                    result[key] = nested;
                }
                else if (key === 'attributes' && isValidatedSpanAttributes(nested)) {
                    result[key] = nested;
                }
                else if (typeof nested === 'object') {
                    seen ??= new WeakSet();
                    result[key] = truncateObject(nested, MAX_OBJECT_DEPTH, 1, seen, budget);
                }
                else {
                    result[key] = truncateObject(nested, MAX_OBJECT_DEPTH, 1, undefined, budget);
                }
            }
            catch {
                result[key] = '[Unserializable]';
            }
        }
        if (omitted)
            result['__truncated'] = '[truncated]';
        result.name = truncateString(node.name, 256, budget);
        return result;
    });
}
/**
 * Truncate a string to a maximum length, appending '...[truncated]' if cut.
 * Safe against breaking UTF-16 surrogate pairs (U+D800..U+DBFF).
 */
function truncateString(value, maxLength, budget) {
    const allowedLength = budget
        ? Math.min(maxLength, budget.remainingStringChars)
        : maxLength;
    if (typeof value !== 'string') {
        if (value === undefined || value === null)
            return '';
        const str = String(value);
        let sliceLen = Math.min(str.length, allowedLength);
        if (sliceLen > 0 && sliceLen < str.length) {
            const code = str.charCodeAt(sliceLen - 1);
            if (code >= 0xd800 && code <= 0xdbff) {
                sliceLen -= 1;
            }
        }
        const result = str.slice(0, sliceLen);
        if (budget)
            budget.remainingStringChars -= result.length;
        return result;
    }
    if (value.length <= allowedLength) {
        if (budget)
            budget.remainingStringChars -= value.length;
        return value;
    }
    const suffix = '...[truncated]';
    let targetLen = Math.max(0, allowedLength - suffix.length);
    if (targetLen > 0 && targetLen < value.length) {
        const code = value.charCodeAt(targetLen - 1);
        if (code >= 0xd800 && code <= 0xdbff) {
            targetLen -= 1;
        }
    }
    const result = value.slice(0, targetLen) + suffix.slice(0, allowedLength);
    if (budget)
        budget.remainingStringChars -= Math.min(value.length, allowedLength);
    return result;
}
/**
 * Deep-truncate an object, limiting depth, string lengths, and array sizes.
 *
 * Cycle-safe: a WeakSet tracks seen objects so user-supplied circular refs
 * (a real failure mode for context maps that include logger instances,
 * Express req objects, etc.) cannot stack-overflow the SDK.
 */
function truncateObject(value, maxDepth, currentDepth = 0, seen = undefined, budget = createBudget()) {
    if (budget.remainingNodes <= 0)
        return '[truncated]';
    budget.remainingNodes--;
    if (currentDepth >= maxDepth)
        return '[max depth]';
    if (typeof value === 'string') {
        return truncateString(value, MAX_STRING_LENGTH, budget);
    }
    if (typeof value === 'bigint') {
        return truncateString(value.toString(), MAX_STRING_LENGTH, budget);
    }
    if (typeof value === 'function' || typeof value === 'symbol') {
        return '[Unserializable]';
    }
    if (typeof value !== 'object' || value === null) {
        return value;
    }
    // Primitive fields dominate event snapshots and never need a cycle guard.
    // Defer WeakSet allocation until a nested object is actually encountered.
    if (seen?.has(value)) {
        return '[circular]';
    }
    seen?.add(value);
    try {
        if (Array.isArray(value)) {
            const len = value.length;
            const limit = len > MAX_ARRAY_LENGTH ? MAX_ARRAY_LENGTH : len;
            const truncated = new Array(len > MAX_ARRAY_LENGTH ? limit + 1 : limit);
            for (let i = 0; i < limit; i++) {
                const item = value[i];
                if (item !== null && typeof item === 'object' && !seen) {
                    seen = new WeakSet();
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
        // V8 may materialize every numeric key before a for-in loop can break.
        // Preserve the existing indexed shape without enumerating large views.
        if (ArrayBuffer.isView(value) && 'length' in value && Number(value.length) > MAX_OBJECT_KEYS) {
            const view = value;
            for (let i = 0; i < MAX_OBJECT_KEYS && budget.remainingNodes > 0; i++) {
                if (!admitKey(String(i), budget))
                    break;
                const item = view[i];
                if (item !== null && typeof item === 'object' && !seen) {
                    seen = new WeakSet();
                    seen.add(value);
                }
                result[i] = truncateObject(item, maxDepth, currentDepth + 1, seen, budget);
            }
            result['__truncated'] = '[truncated]';
            return result;
        }
        let count = 0;
        let omitted = false;
        const record = value;
        const isNullProto = Object.getPrototypeOf(record) === null;
        for (const key in record) {
            if (!isNullProto && !Object.prototype.hasOwnProperty.call(record, key))
                continue;
            if (count >= MAX_OBJECT_KEYS || budget.remainingNodes <= 0) {
                omitted = true;
                break;
            }
            count++;
            // Defense-in-depth against prototype pollution from user-supplied keys.
            if (key === '__proto__' || key === 'constructor' || key === 'prototype')
                continue;
            if (!admitKey(key, budget)) {
                omitted = true;
                continue;
            }
            try {
                const nested = record[key];
                if (typeof nested === 'string') {
                    if (budget.remainingNodes <= 0)
                        result[key] = '[truncated]';
                    else if (currentDepth + 1 >= maxDepth) {
                        budget.remainingNodes--;
                        result[key] = '[max depth]';
                    }
                    else {
                        budget.remainingNodes--;
                        result[key] = truncateString(nested, MAX_STRING_LENGTH, budget);
                    }
                }
                else if (nested === null || typeof nested !== 'object') {
                    if (typeof nested === 'bigint' || typeof nested === 'function' || typeof nested === 'symbol') {
                        result[key] = truncateObject(nested, maxDepth, currentDepth + 1, seen, budget);
                    }
                    else if (budget.remainingNodes <= 0) {
                        result[key] = '[truncated]';
                    }
                    else {
                        budget.remainingNodes--;
                        result[key] = currentDepth + 1 >= maxDepth ? '[max depth]' : nested;
                    }
                }
                else {
                    if (!seen) {
                        seen = new WeakSet();
                        seen.add(value);
                    }
                    result[key] = truncateObject(nested, maxDepth, currentDepth + 1, seen, budget);
                }
            }
            catch {
                result[key] = '[Unserializable]';
            }
        }
        if (omitted)
            result['__truncated'] = '[truncated]';
        return result;
    }
    finally {
        seen?.delete(value);
    }
}
function normalizeFiniteNumberArray(raw) {
    if (!Array.isArray(raw))
        return undefined;
    const limit = Math.min(raw.length, MAX_HISTOGRAM_BUCKETS);
    const out = new Array();
    for (let i = 0; i < limit; i++) {
        const v = raw[i];
        if (typeof v === 'number' && Number.isFinite(v))
            out.push(v);
    }
    return out;
}
function normalizeMetricBuckets(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
        return undefined;
    const src = raw;
    const out = {};
    for (const key of ['scale', 'offset', 'zeroCount', 'negativeOffset', 'zeroThreshold']) {
        const v = src[key];
        if (typeof v === 'number' && Number.isFinite(v))
            out[key] = v;
    }
    for (const key of ['positiveCounts', 'negativeCounts', 'boundaries']) {
        const arr = normalizeFiniteNumberArray(src[key]);
        if (arr !== undefined)
            out[key] = arr;
    }
    return Object.keys(out).length > 0 ? out : undefined;
}
/** Create a bounded immutable-shape snapshot for long-lived scope values. */
export function normalizeContextValue(value, maxTotalStringChars = MAX_TOTAL_STRING_CHARS, maxNodes = MAX_OBJECT_NODES) {
    return truncateObject(value, MAX_OBJECT_DEPTH, 0, undefined, createBudget(maxNodes, maxTotalStringChars));
}
/** Copy at most the configured scope keys under one shared traversal budget. */
export function normalizeContextRecord(value, maxKeys = MAX_OBJECT_KEYS, maxTotalStringChars = MAX_TOTAL_STRING_CHARS, maxNodes = MAX_OBJECT_NODES) {
    const result = Object.create(null);
    if (!value || typeof value !== 'object')
        return result;
    const budget = createBudget(maxNodes, maxTotalStringChars);
    let count = 0;
    let omitted = false;
    for (const key in value) {
        if (!Object.prototype.hasOwnProperty.call(value, key))
            continue;
        if (count >= maxKeys || budget.remainingNodes <= 0) {
            omitted = true;
            break;
        }
        count++;
        if (key === '__proto__' || key === 'constructor' || key === 'prototype')
            continue;
        if (!admitKey(key, budget)) {
            omitted = true;
            continue;
        }
        try {
            result[key] = truncateObject(value[key], MAX_OBJECT_DEPTH, 0, undefined, budget);
        }
        catch {
            result[key] = '[Unserializable]';
        }
    }
    if (omitted)
        result['__truncated'] = '[truncated]';
    return result;
}
/**
 * Snapshot caller-owned event data before retaining it in a queue or async task.
 * This keeps capture cost and retained payload size bounded even when the event
 * contains unusually large nested values.
 */
export function snapshotEvent(event) {
    snapshotPasses++;
    return copyBoundedEventFields(event, createBudget(event.type === 'trace' ? 50_000 : MAX_SNAPSHOT_OBJECT_NODES, MAX_SNAPSHOT_STRING_CHARS), true);
}
function copyBoundedEventFields(event, budget, snapshotAllValues = false) {
    const result = {};
    if (Object.prototype.hasOwnProperty.call(event, 'type')) {
        const eventType = event['type'];
        result['type'] = typeof eventType === 'string' ? eventType.slice(0, 256) : 'message';
    }
    let count = 0;
    let omitted = false;
    const record = event;
    const isNullProto = Object.getPrototypeOf(record) === null;
    const normalizedFields = TYPE_NORMALIZED_FIELDS[event.type];
    for (const key in record) {
        if ((!isNullProto && !Object.prototype.hasOwnProperty.call(record, key)) || key === 'type')
            continue;
        if (!snapshotAllValues && (key === '__lynktraceInternal' || key === '__pulseInternal'))
            continue;
        if (count >= MAX_EVENT_FIELDS) {
            omitted = true;
            break;
        }
        count++;
        if (key === '__proto__' || key === 'constructor' || key === 'prototype')
            continue;
        if (!admitKey(key, budget)) {
            omitted = true;
            continue;
        }
        let value;
        try {
            value = record[key];
        }
        catch {
            result[key] = '[Unserializable]';
            continue;
        }
        if (snapshotAllValues && event.type === 'trace' && key === 'rootSpan') {
            result[key] = normalizeSpanNode(value, undefined, budget);
        }
        else if (!snapshotAllValues && (key === 'eventId' || key === 'timestamp' || key === 'metadata' || normalizedFields?.has(key))) {
            result[key] = value;
        }
        else if (typeof value === 'string') {
            if (budget.remainingNodes <= 0)
                result[key] = '[truncated]';
            else {
                budget.remainingNodes--;
                result[key] = truncateString(value, MAX_STRING_LENGTH, budget);
            }
        }
        else if (value === null || typeof value !== 'object') {
            if (typeof value === 'bigint' || typeof value === 'function' || typeof value === 'symbol') {
                result[key] = truncateObject(value, MAX_OBJECT_DEPTH, 0, undefined, budget);
            }
            else if (budget.remainingNodes <= 0) {
                result[key] = '[truncated]';
            }
            else {
                budget.remainingNodes--;
                result[key] = value;
            }
        }
        else {
            result[key] = truncateObject(value, MAX_OBJECT_DEPTH, 0, undefined, budget);
        }
    }
    if (omitted)
        result['__truncated'] = '[truncated]';
    return result;
}
