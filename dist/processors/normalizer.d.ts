/**
 * Event normalizer — ensures all events have required fields with safe defaults.
 * Truncates oversized strings and limits object depth to prevent memory issues.
 */
import type { SDKEvent, EventMetadata } from '../types/event.js';
export declare const SPAN_ATTR_LONGEST_MASK = 1048575;
export declare const SPAN_ATTR_COUNT_SHIFT = 1048576;
/** Record a private SDK-owned flat scalar span attribute dictionary (no Object.freeze overhead). */
export declare function rememberSpanAttributes(attrs: object, count: number, longest: number): void;
export declare function getValidatedSpanAttributes(attrs: unknown): number | undefined;
export declare function isValidatedSpanAttributes(attrs: unknown): boolean;
/** Internal diagnostics for measuring traversal work across extension boundaries. */
export declare function getNormalizationStats(): {
    normalizations: number;
    snapshots: number;
    truncatedTraceNodes: number;
};
/** Normalize an SDK-owned OTel span without duplicating its scalar dictionary.
 * The provider labels travel separately and are merged under the current policy.
 * Public events and spans with events or links never use this path. */
export declare function normalizeOwnedSpan(span: Record<string, unknown>, metadata: EventMetadata): SDKEvent;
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
