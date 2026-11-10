/**
 * Event normalizer — ensures all events have required fields with safe defaults.
 * Truncates oversized strings and limits object depth to prevent memory issues.
 */
import type { SDKEvent, EventMetadata } from '../types/event.js';
/**
 * Normalize an event — fills in missing required fields, truncates oversized data.
 */
export declare function normalizeEvent(event: SDKEvent, metadata: EventMetadata): SDKEvent;
/** Create a bounded immutable-shape snapshot for long-lived scope values. */
export declare function normalizeContextValue(value: unknown, maxTotalStringChars?: number, maxNodes?: number): unknown;
/** Copy at most the configured scope keys under one shared traversal budget. */
export declare function normalizeContextRecord(value: Readonly<Record<string, unknown>>, maxKeys?: number, maxTotalStringChars?: number, maxNodes?: number): Record<string, unknown>;
/**
 * Snapshot caller-owned event data before retaining it in a queue or async task.
 * This keeps capture cost and retained payload size bounded even when the event
 * contains unusually large nested values.
 */
export declare function snapshotEvent(event: SDKEvent): SDKEvent;
