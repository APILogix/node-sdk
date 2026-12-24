/**
 * LynkTraceSpan — minimal ergonomic wrapper around OTel Span.
 *
 * Design principles (v3.0):
 *   - ZERO duplicated state. Every getter reads LIVE from the OTel span.
 *   - The OTel ReadableSpan is the single source of truth.
 *   - LynkTraceSpan only adds:
 *     1. Idempotent end() — safe to call multiple times
 *     2. Never-throw safety — all operations wrapped in try/catch
 *     3. Fluent API — setAttribute/addEvent return `this`
 *     4. parentSpanId — captured at construction from a *parent context*
 *        the caller resolves *before* entering startActiveSpan.
 *   - All enrichment (X-Pulse-Tenant, tenant tags, SDK metadata) happens
 *     in PipelineSpanExporter.spanToEvent(), NOT here.
 *
 * Why parentSpanId is captured by the caller, not inside the constructor:
 *   `tracer.startActiveSpan(name, opts, cb)` installs the new span as the
 *   active span *before* the callback runs. If we read `trace.getActiveSpan()`
 *   inside the constructor (which is called inside that callback), we'd read
 *   the new span itself, so the "parent != self" guard would always fail and
 *   `parentSpanId` would be undefined for every span the user creates via
 *   `withSpan` / `withSpanSync`. To get the real parent, the caller must
 *   snapshot the active span *before* opening the new active scope and pass
 *   it as `parentSpanId` here. The exporter is unaffected because it reads
 *   `parentSpanContext` from the OTel `ReadableSpan` directly.
 */
import { SpanStatusCode, } from '@opentelemetry/api';
import { getLogger } from '../utils/logger.js';
const MAX_SPAN_ATTRIBUTES = 100;
const MAX_SPAN_ATTRIBUTE_ARRAY_LENGTH = 100;
const MAX_SPAN_ATTRIBUTE_KEY_LENGTH = 256;
const MAX_SPAN_ATTRIBUTE_STRING_LENGTH = 8_192;
const MAX_SPAN_ATTRIBUTE_STRING_CHARS = 8 * 1024;
const MAX_SPAN_EVENT_ATTRIBUTE_CHARS = 512;
const MAX_SPAN_EVENTS = 32;
const MAX_SPAN_LINKS = 32;
const MAX_EXCEPTION_MESSAGE_LENGTH = 8_192;
const MAX_EXCEPTION_STACK_LENGTH = 32 * 1024;
/** Bound caller-provided OTel attributes before they enter span storage. */
export function boundSpanAttributes(attributes, maxStringChars = MAX_SPAN_ATTRIBUTE_STRING_CHARS) {
    if (!attributes)
        return {};
    const bounded = Object.create(null);
    let count = 0;
    let remainingChars = Math.max(0, maxStringChars);
    for (const key in attributes) {
        if (!Object.prototype.hasOwnProperty.call(attributes, key))
            continue;
        if (count >= MAX_SPAN_ATTRIBUTES || remainingChars <= 0)
            break;
        count++;
        const safeKey = key.slice(0, MAX_SPAN_ATTRIBUTE_KEY_LENGTH);
        const value = attributes[key];
        if (typeof value === 'string') {
            const length = Math.min(value.length, MAX_SPAN_ATTRIBUTE_STRING_LENGTH, remainingChars);
            bounded[safeKey] = value.slice(0, length);
            remainingChars -= length;
        }
        else if (typeof value === 'number' || typeof value === 'boolean') {
            ;
            bounded[safeKey] = value;
        }
        else if (Array.isArray(value)) {
            const items = [];
            for (let index = 0; index < Math.min(value.length, MAX_SPAN_ATTRIBUTE_ARRAY_LENGTH) && remainingChars > 0; index++) {
                const item = value[index];
                if (typeof item === 'string') {
                    const length = Math.min(item.length, MAX_SPAN_ATTRIBUTE_STRING_LENGTH, remainingChars);
                    items.push(item.slice(0, length));
                    remainingChars -= length;
                }
                else if (typeof item === 'number' || typeof item === 'boolean') {
                    items.push(item);
                }
            }
            ;
            bounded[safeKey] = items;
        }
    }
    return bounded;
}
function boundSpanContext(context) {
    return {
        traceId: context.traceId.slice(0, 32),
        spanId: context.spanId.slice(0, 16),
        traceFlags: context.traceFlags & 0xff,
        ...(context.isRemote !== undefined ? { isRemote: context.isRemote } : {}),
    };
}
function boundError(error) {
    const bounded = new Error(error.message.slice(0, MAX_EXCEPTION_MESSAGE_LENGTH));
    bounded.name = error.name.slice(0, 256);
    if (typeof error.stack === 'string') {
        bounded.stack = error.stack.slice(0, MAX_EXCEPTION_STACK_LENGTH);
    }
    return bounded;
}
// ─── LynkTraceSpan ──────────────────────────────────────────────────────────
/**
 * Thin ergonomic wrapper around OTel Span.
 *
 * - Never throws — all operations are isolated.
 * - No duplicated state — reads everything from the underlying OTel span.
 * - Fluent API for attribute/event chaining.
 */
export class LynkTraceSpan {
    /** @internal The underlying OTel span — use getOTelSpan() for advanced access. */
    _span;
    /**
     * Parent span ID, supplied by the caller at construction time.
     *
     * The caller (typically `withSpan` / `withSpanSync` / `startSpan` in
     * `tracer.ts`) snapshots `trace.getActiveSpan()?.spanContext().spanId`
     * *before* opening a new active scope and passes it here. Reading the
     * active span from inside the constructor would return the new span
     * itself (because `tracer.startActiveSpan` installs it as active before
     * invoking the callback), so we cannot do that lookup here.
     *
     * The exporter does NOT depend on this value — `PipelineSpanExporter`
     * reads `parentSpanContext` from the OTel `ReadableSpan`. This field is
     * for the user-facing `pulseSpan.parentSpanId` getter only.
     */
    _parentSpanId;
    /** Idempotent end guard — prevents double-end. */
    _ended = false;
    attributeKeys = new Set();
    eventCount = 0;
    linkCount = 0;
    constructor(otelSpan, parentSpanId) {
        this._span = otelSpan;
        this._parentSpanId = parentSpanId;
    }
    // ─── Read-Through Getters (no duplicated state) ─────────────────────
    /** Span ID — read live from OTel span context. */
    get spanId() {
        return this._span.spanContext().spanId;
    }
    /** Trace ID — read live from OTel span context. */
    get traceId() {
        return this._span.spanContext().traceId;
    }
    /** Parent span ID — captured at construction from active context. */
    get parentSpanId() {
        return this._parentSpanId;
    }
    /**
     * Get the current span attributes (read-only snapshot).
     */
    get attributes() {
        return this._span.attributes ?? {};
    }
    /** Whether this span is still recording (not ended). */
    isRecording() {
        return this._span.isRecording();
    }
    /** Whether this span has been ended via PulseSpan.end(). */
    get isEnded() {
        return this._ended;
    }
    /** Full OTel span context (traceId, spanId, traceFlags, traceState). */
    spanContext() {
        return this._span.spanContext();
    }
    // ─── Mutation Methods (all never-throw, fluent) ─────────────────────
    /** Set a single attribute. No-op after end. */
    setAttribute(key, value) {
        if (this._ended)
            return this;
        try {
            const safeKey = key.slice(0, MAX_SPAN_ATTRIBUTE_KEY_LENGTH);
            if (!this.attributeKeys.has(safeKey) && this.attributeKeys.size >= MAX_SPAN_ATTRIBUTES)
                return this;
            const bounded = boundSpanAttributes({ [safeKey]: value });
            this._span.setAttributes(bounded);
            this.attributeKeys.add(safeKey);
        }
        catch (err) {
            getLogger().warn('Failed to set span attribute', { key, error: err });
        }
        return this;
    }
    /** Set multiple attributes at once. No-op after end. */
    setAttributes(attributes) {
        if (this._ended)
            return this;
        try {
            const bounded = boundSpanAttributes(attributes);
            const accepted = Object.create(null);
            for (const key in bounded) {
                if (!Object.prototype.hasOwnProperty.call(bounded, key))
                    continue;
                if (!this.attributeKeys.has(key) && this.attributeKeys.size >= MAX_SPAN_ATTRIBUTES)
                    break;
                accepted[key] = bounded[key];
                this.attributeKeys.add(key);
            }
            this._span.setAttributes(accepted);
        }
        catch (err) {
            getLogger().warn('Failed to set span attributes', { error: err });
        }
        return this;
    }
    /** Record a span event (annotation). No-op after end. */
    addEvent(name, attributes) {
        if (this._ended || this.eventCount >= MAX_SPAN_EVENTS)
            return this;
        try {
            this.eventCount++;
            const safeName = name.slice(0, MAX_SPAN_ATTRIBUTE_KEY_LENGTH);
            if (attributes) {
                this._span.addEvent(safeName, boundSpanAttributes(attributes, MAX_SPAN_EVENT_ATTRIBUTE_CHARS));
            }
            else {
                this._span.addEvent(safeName);
            }
        }
        catch (err) {
            getLogger().warn('Failed to add span event', { name, error: err });
        }
        return this;
    }
    /** Add a single link to the span. No-op after end. */
    addLink(link) {
        if (this._ended || this.linkCount >= MAX_SPAN_LINKS)
            return this;
        try {
            this.linkCount++;
            this._span.addLink({
                context: boundSpanContext(link.context),
                attributes: boundSpanAttributes(link.attributes, MAX_SPAN_EVENT_ATTRIBUTE_CHARS),
            });
        }
        catch (err) {
            getLogger().warn('Failed to add span link', { error: err });
        }
        return this;
    }
    /** Add multiple links to the span. No-op after end. */
    addLinks(links) {
        if (this._ended || this.linkCount >= MAX_SPAN_LINKS)
            return this;
        try {
            const bounded = links.slice(0, MAX_SPAN_LINKS - this.linkCount).map(link => ({
                context: boundSpanContext(link.context),
                attributes: boundSpanAttributes(link.attributes, MAX_SPAN_EVENT_ATTRIBUTE_CHARS),
            }));
            this.linkCount += bounded.length;
            this._span.addLinks(bounded);
        }
        catch (err) {
            getLogger().warn('Failed to add span links', { error: err });
        }
        return this;
    }
    /**
     * Record an error on the span.
     * Sets status to ERROR and records the exception as a span event.
     */
    recordError(error, attributes) {
        if (this._ended)
            return this;
        try {
            const boundedError = boundError(error);
            if (attributes) {
                this._span.setAttributes(boundSpanAttributes(attributes));
            }
            this._span.recordException(boundedError);
            this._span.setStatus({
                code: SpanStatusCode.ERROR,
                message: boundedError.message,
            });
        }
        catch (err) {
            getLogger().warn('Failed to record span error', { error: err });
        }
        return this;
    }
    /**
     * OTel compat: recordException.
     */
    recordException(exception, time) {
        if (this._ended)
            return this;
        try {
            this._span.recordException(exception instanceof Error
                ? boundError(exception)
                : typeof exception === 'string'
                    ? exception.slice(0, MAX_EXCEPTION_MESSAGE_LENGTH)
                    : '[Unserializable exception]', time);
        }
        catch (err) {
            getLogger().warn('Failed to record exception', { error: err });
        }
        return this;
    }
    /**
     * OTel compat: updateName.
     */
    updateName(name) {
        if (this._ended)
            return this;
        try {
            this._span.updateName(name.slice(0, 256));
        }
        catch (err) {
            getLogger().warn('Failed to update span name', { error: err });
        }
        return this;
    }
    setStatus(status, message) {
        if (this._ended)
            return this;
        try {
            if (typeof status === 'object') {
                this._span.setStatus({
                    code: status.code,
                    ...(typeof status.message === 'string'
                        ? { message: status.message.slice(0, MAX_EXCEPTION_MESSAGE_LENGTH) }
                        : {}),
                });
            }
            else {
                const code = status === 'ok'
                    ? SpanStatusCode.OK
                    : status === 'error'
                        ? SpanStatusCode.ERROR
                        : SpanStatusCode.UNSET;
                this._span.setStatus(message ? { code, message } : { code });
            }
        }
        catch (err) {
            getLogger().warn('Failed to set span status', { error: err });
        }
        return this;
    }
    /** End the span. Idempotent — calling multiple times is safe. */
    end(endTime) {
        if (this._ended)
            return;
        this._ended = true;
        try {
            this._span.end(endTime);
        }
        catch (err) {
            getLogger().warn('Failed to end span', { error: err });
        }
    }
    /**
     * Get the underlying OTel Span for advanced use cases.
     * Prefer the PulseSpan API — only use this for OTel interop.
     */
    getOTelSpan() {
        return this._span;
    }
    // ─── Static Utilities ───────────────────────────────────────────────
    /**
     * Convert SpanLink[] to OTel Link[] format for use at span creation time.
     * @internal
     */
    static toOTelLinks(links) {
        return links.slice(0, MAX_SPAN_LINKS).map(link => {
            const otelLink = {
                context: {
                    traceId: link.traceId.slice(0, 32),
                    spanId: link.spanId.slice(0, 16),
                    traceFlags: 1, // sampled
                },
            };
            if (link.attributes) {
                otelLink.attributes = boundSpanAttributes(link.attributes, MAX_SPAN_EVENT_ATTRIBUTE_CHARS);
            }
            return otelLink;
        });
    }
}
