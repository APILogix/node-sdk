/**
 * Event normalizer — ensures all events have required fields with safe defaults.
 * Truncates oversized strings and limits object depth to prevent memory issues.
 */

import type { SDKEvent, EventMetadata, AggregatedSpanEvent } from '../types/event.js'
import { generateId } from '../utils/uuid.js'
import { epochMs } from '../utils/time.js'

const MAX_STRING_LENGTH = 8192
const MAX_MESSAGE_LENGTH = 2048
const MAX_OBJECT_DEPTH = 5
const MAX_ARRAY_LENGTH = 100
const MAX_OBJECT_KEYS = 100
const MAX_EVENT_FIELDS = 200
const MAX_OBJECT_NODES = 2_000
const MAX_TOTAL_STRING_CHARS = 512 * 1024
const MAX_SNAPSHOT_OBJECT_NODES = 1_000
const MAX_SNAPSHOT_STRING_CHARS = 128 * 1024
const TYPE_NORMALIZED_FIELDS: Record<SDKEvent['type'], ReadonlySet<string>> = {
  error: new Set(['message', 'name', 'context']),
  request: new Set(['url', 'method', 'headers', 'query', 'body']),
  message: new Set(['message', 'context']),
  metric: new Set(['metricName', 'tags']),
  span: new Set(['name', 'attributes', 'events', 'links']),
  log: new Set(['message', 'args', 'attributes']),
  profile: new Set(['profile', 'activeTraceIds']),
  trace: new Set(['rootSpan']),
  cron_checkin: new Set(['monitorSlug']),
}

interface NormalizationBudget {
  remainingNodes: number
  remainingStringChars: number
}

function createBudget(
  remainingNodes = MAX_OBJECT_NODES,
  remainingStringChars = MAX_TOTAL_STRING_CHARS,
): NormalizationBudget {
  return {
    remainingNodes,
    remainingStringChars,
  }
}

/**
 * Normalize an event — fills in missing required fields, truncates oversized data.
 */
export function normalizeEvent(event: SDKEvent, metadata: EventMetadata): SDKEvent {
  const budget = createBudget()
  // `timestamp` is present on every event variant except `TraceEvent`, which
  // carries timing on `rootSpan.startTime`. Read it via an unknown-cast so
  // the assignment stays compatible with the discriminated union.
  const existingTimestamp = (event as { timestamp?: unknown }).timestamp
  const base = {
    ...copyBoundedEventFields(event, budget),
    eventId: event.eventId ? truncateString(event.eventId, 256, budget) : generateId(),
    timestamp: typeof existingTimestamp === 'number' && existingTimestamp > 0
      ? existingTimestamp
      : epochMs(),
    // SDK-controlled identity is authoritative. User processors may enrich
    // events, but cannot forge package or SDK versions on the wire.
    metadata,
  } as SDKEvent

  switch (base.type) {
    case 'error':
      return {
        ...base,
        message: truncateString(base.message, MAX_MESSAGE_LENGTH, budget),
        name: truncateString(base.name, 256, budget),
        context: truncateObject(base.context, MAX_OBJECT_DEPTH, 0, new WeakSet<object>(), budget) as Readonly<Record<string, unknown>>,
      }
    case 'request':
      return {
        ...base,
        url: truncateString(base.url, MAX_STRING_LENGTH, budget),
        method: truncateString(base.method, 256, budget).toUpperCase(),
        headers: base.headers
          ? truncateObject(base.headers, MAX_OBJECT_DEPTH, 0, new WeakSet<object>(), budget) as Readonly<Record<string, unknown>>
          : undefined,
        query: base.query
          ? truncateObject(base.query, MAX_OBJECT_DEPTH, 0, new WeakSet<object>(), budget) as Readonly<Record<string, unknown>>
          : undefined,
        body: base.body
          ? truncateObject(base.body, MAX_OBJECT_DEPTH, 0, new WeakSet<object>(), budget) as Readonly<Record<string, unknown>>
          : undefined,
      }
    case 'message':
      return {
        ...base,
        message: truncateString(base.message, MAX_MESSAGE_LENGTH, budget),
        context: base.context
          ? truncateObject(base.context, MAX_OBJECT_DEPTH, 0, new WeakSet<object>(), budget) as Readonly<Record<string, unknown>>
          : undefined,
      }
    case 'metric':
      return {
        ...base,
        metricName: truncateString(base.metricName, 256, budget),
        tags: base.tags
          ? truncateObject(base.tags, MAX_OBJECT_DEPTH, 0, new WeakSet<object>(), budget) as Readonly<Record<string, string>>
          : undefined,
      }
    case 'span':
      return {
        ...base,
        name: truncateString(base.name, 256, budget),
        attributes: base.attributes
          ? truncateObject(base.attributes, MAX_OBJECT_DEPTH, 0, new WeakSet<object>(), budget) as Readonly<Record<string, unknown>>
          : undefined,
        events: base.events
          ? base.events.slice(0, MAX_ARRAY_LENGTH).map(e => ({
              ...e,
              name: truncateString(e.name, 256, budget),
              attributes: e.attributes
                ? truncateObject(e.attributes, MAX_OBJECT_DEPTH, 0, new WeakSet<object>(), budget) as Readonly<Record<string, unknown>>
                : undefined,
            }))
          : undefined,
        links: base.links
          ? base.links.slice(0, MAX_ARRAY_LENGTH).map(link => ({
              ...link,
              traceId: truncateString(link.traceId, 256, budget),
              spanId: truncateString(link.spanId, 256, budget),
            }))
          : undefined,
      }
    case 'log':
      return {
        ...base,
        message: truncateString(base.message, MAX_MESSAGE_LENGTH, budget),
        level: typeof base.level === 'string' ? base.level.toLowerCase() : 'info',
        args: Array.isArray(base.args)
          ? base.args.slice(0, 10).map(arg => truncateObject(arg, MAX_OBJECT_DEPTH, 0, new WeakSet<object>(), budget))
          : undefined,
        attributes: base.attributes
          ? truncateObject(base.attributes, MAX_OBJECT_DEPTH, 0, new WeakSet<object>(), budget) as Readonly<Record<string, unknown>>
          : undefined,
      }
    case 'profile':
      return {
        ...base,
        profile: truncateObject(base.profile, MAX_OBJECT_DEPTH, 0, new WeakSet<object>(), budget),
        activeTraceIds: base.activeTraceIds
          ? base.activeTraceIds.slice(0, MAX_ARRAY_LENGTH).map(id => truncateString(id, 256, budget))
          : undefined,
      }
    case 'trace':
      return {
        ...base,
        rootSpan: truncateObject(base.rootSpan, MAX_OBJECT_DEPTH, 0, new WeakSet<object>(), budget) as AggregatedSpanEvent,
      }
    case 'cron_checkin':
      return {
        ...base,
        monitorSlug: truncateString(base.monitorSlug, 256, budget),
      }
    default:
      return base
  }
}

/**
 * Truncate a string to a maximum length, appending '...[truncated]' if cut.
 */
function truncateString(value: unknown, maxLength: number, budget?: NormalizationBudget): string {
  const allowedLength = budget
    ? Math.min(maxLength, budget.remainingStringChars)
    : maxLength
  if (typeof value !== 'string') {
    if (value === undefined || value === null) return ''
    const result = String(value).slice(0, allowedLength)
    if (budget) budget.remainingStringChars -= result.length
    return result
  }
  const truncated = value.length > allowedLength
  const result = truncated ? value.slice(0, Math.max(0, allowedLength - 14)) + '...[truncated]' : value
  if (budget) budget.remainingStringChars -= Math.min(value.length, allowedLength)
  return result
}

/**
 * Deep-truncate an object, limiting depth, string lengths, and array sizes.
 *
 * Cycle-safe: a WeakSet tracks seen objects so user-supplied circular refs
 * (a real failure mode for context maps that include logger instances,
 * Express req objects, etc.) cannot stack-overflow the SDK.
 */
function truncateObject(
  value: unknown,
  maxDepth: number,
  currentDepth = 0,
  seen: WeakSet<object> = new WeakSet<object>(),
  budget: NormalizationBudget = createBudget(),
): unknown {
  if (budget.remainingNodes <= 0) return '[truncated]'
  budget.remainingNodes--
  if (currentDepth >= maxDepth) return '[max depth]'

  if (typeof value === 'string') {
    return truncateString(value, MAX_STRING_LENGTH, budget)
  }
  if (typeof value === 'function' || typeof value === 'symbol') {
    return '[Unserializable]'
  }

  if (typeof value !== 'object' || value === null) {
    return value
  }

  // Cycle guard — skip already-visited objects so the recursion terminates.
  if (seen.has(value)) {
    return '[circular]'
  }
  seen.add(value)

  if (Array.isArray(value)) {
    const truncated = value.slice(0, MAX_ARRAY_LENGTH).map(
      item => truncateObject(item, maxDepth, currentDepth + 1, seen, budget)
    )
    if (value.length > MAX_ARRAY_LENGTH) {
      truncated.push(`[...${value.length - MAX_ARRAY_LENGTH} more items]`)
    }
    return truncated
  }

  const result: Record<string, unknown> = Object.create(null)
  let count = 0
  let omitted = false
  for (const key in value as Record<string, unknown>) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) continue
    if (count >= MAX_OBJECT_KEYS || budget.remainingNodes <= 0) {
      omitted = true
      break
    }
    count++
    // Defense-in-depth against prototype pollution from user-supplied keys.
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue
    const nested = (value as Record<string, unknown>)[key]
    result[key] = truncateObject(nested, maxDepth, currentDepth + 1, seen, budget)
  }
  if (omitted) result['__truncated'] = '[truncated]'
  return result
}

/** Create a bounded immutable-shape snapshot for long-lived scope values. */
export function normalizeContextValue(
  value: unknown,
  maxTotalStringChars = MAX_TOTAL_STRING_CHARS,
  maxNodes = MAX_OBJECT_NODES,
): unknown {
  return truncateObject(value, MAX_OBJECT_DEPTH, 0, new WeakSet<object>(), createBudget(maxNodes, maxTotalStringChars))
}

/** Copy at most the configured scope keys under one shared traversal budget. */
export function normalizeContextRecord(
  value: Readonly<Record<string, unknown>>,
  maxKeys = MAX_OBJECT_KEYS,
  maxTotalStringChars = MAX_TOTAL_STRING_CHARS,
  maxNodes = MAX_OBJECT_NODES,
): Record<string, unknown> {
  const result: Record<string, unknown> = Object.create(null)
  const budget = createBudget(maxNodes, maxTotalStringChars)
  let count = 0
  let omitted = false
  for (const key in value) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) continue
    if (count >= maxKeys || budget.remainingNodes <= 0) {
      omitted = true
      break
    }
    count++
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue
    result[key] = truncateObject(value[key], MAX_OBJECT_DEPTH, 0, new WeakSet<object>(), budget)
  }
  if (omitted) result['__truncated'] = '[truncated]'
  return result
}

/**
 * Snapshot caller-owned event data before retaining it in a queue or async task.
 * This keeps capture cost and retained payload size bounded even when the event
 * contains unusually large nested values.
 */
export function snapshotEvent(event: SDKEvent): SDKEvent {
  return copyBoundedEventFields(
    event,
    createBudget(MAX_SNAPSHOT_OBJECT_NODES, MAX_SNAPSHOT_STRING_CHARS),
    true,
  ) as unknown as SDKEvent
}

function copyBoundedEventFields(
  event: SDKEvent,
  budget: NormalizationBudget,
  snapshotAllValues = false,
): Record<string, unknown> {
  const result: Record<string, unknown> = Object.create(null)
  if (Object.prototype.hasOwnProperty.call(event, 'type')) {
    const eventType = (event as unknown as Record<string, unknown>)['type']
    result['type'] = typeof eventType === 'string' ? eventType.slice(0, 256) : 'message'
  }

  let count = 0
  let omitted = false
  for (const key in event as unknown as Record<string, unknown>) {
    if (!Object.prototype.hasOwnProperty.call(event, key) || key === 'type') continue
    if (count >= MAX_EVENT_FIELDS) {
      omitted = true
      break
    }
    count++
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue
    const value = (event as unknown as Record<string, unknown>)[key]
    const normalizedFields = TYPE_NORMALIZED_FIELDS[event.type]
    if (!snapshotAllValues && (key === 'eventId' || key === 'timestamp' || key === 'metadata' || normalizedFields?.has(key))) {
      result[key] = value
    } else {
      result[key] = truncateObject(value, MAX_OBJECT_DEPTH, 0, new WeakSet<object>(), budget)
    }
  }
  if (omitted) result['__truncated'] = '[truncated]'
  return result
}
