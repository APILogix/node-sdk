/**
 * W3C Trace Context Propagation — extracts and injects trace context
 * from/into HTTP headers following the W3C specification.
 *
 * Uses native OpenTelemetry propagation APIs (`propagation.extract`,
 * `propagation.inject`) rather than manual traceparent parsing so that
 * OTel samplers, propagators, and context managers remain in control.
 */
import { propagation, trace, context as otelContext, } from '@opentelemetry/api';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import { getLogger } from '../utils/logger.js';
import { ConfigManager } from '../core/config-manager.js';
import { TRACING_DEFAULTS } from '../constants/internal-defaults.js';
import { client } from '../core/client.js';
// ─── W3C Header Constants ───────────────────────────────────────────────────
const TRACEPARENT_HEADER = 'traceparent';
const TRACESTATE_HEADER = 'tracestate';
const LYNKTRACE_TRACE_ID_HEADER = 'x-lynktrace-trace-id';
const LYNKTRACE_SPAN_ID_HEADER = 'x-lynktrace-span-id';
const LYNKTRACE_SAMPLED_HEADER = 'x-lynktrace-sampled';
const PULSE_TRACE_ID_HEADER = 'x-pulse-trace-id';
const PULSE_SPAN_ID_HEADER = 'x-pulse-span-id';
const PULSE_SAMPLED_HEADER = 'x-pulse-sampled';
const KNOWN_THIRD_PARTY_DOMAINS = [
    'stripe.com',
    'amazonaws.com',
    'github.com',
    'twilio.com',
    'slack.com',
    'sentry.io',
    'datadoghq.com',
    'google.com',
    'googleapis.com',
    'paypal.com',
];
function isThirdPartyHostname(hostname) {
    const lower = hostname.toLowerCase();
    return KNOWN_THIRD_PARTY_DOMAINS.some(domain => lower === domain || lower.endsWith('.' + domain));
}
function shouldInjectCustomHeaders(targetUrl) {
    const propagationTargets = client.options?.propagationTargets;
    if (targetUrl) {
        const urlString = typeof targetUrl === 'string' ? targetUrl : targetUrl.toString();
        let parsed = null;
        try {
            parsed = typeof targetUrl === 'string' ? new URL(targetUrl) : targetUrl;
        }
        catch { }
        if (parsed && isThirdPartyHostname(parsed.hostname)) {
            return false;
        }
        if (propagationTargets && propagationTargets.length > 0) {
            return propagationTargets.some(target => {
                if (typeof target === 'string') {
                    return urlString.includes(target) || (parsed?.hostname && parsed.hostname === target);
                }
                if (target instanceof RegExp) {
                    return target.test(urlString);
                }
                return false;
            });
        }
        // Default when no propagationTargets configured:
        // Only inject for localhost / internal destinations, not external third parties
        if (parsed) {
            const host = parsed.hostname.toLowerCase();
            const isInternal = host === 'localhost' ||
                host === '127.0.0.1' ||
                host === '::1' ||
                host.startsWith('10.') ||
                host.startsWith('192.168.') ||
                /^172\.(1[6-9]|2[0-9]|3[0-1])\./.test(host);
            return isInternal;
        }
    }
    // When targetUrl is not provided (e.g. manual helper call):
    // If user explicitly configured propagationTargets, require matching targetUrl; otherwise allow for backwards compatibility.
    return !propagationTargets || propagationTargets.length === 0;
}
const fallbackW3CPropagator = new W3CTraceContextPropagator();
// ─── Text Map Carrier Helpers ───────────────────────────────────────────────
/**
 * Standard getter for extracting headers from an incoming request.
 * Works with plain objects and case-insensitive headers.
 */
export const headerGetter = {
    keys(carrier) {
        if (!carrier || typeof carrier !== 'object')
            return [];
        return Object.keys(carrier);
    },
    get(carrier, key) {
        if (!carrier || typeof carrier !== 'object')
            return undefined;
        if (key in carrier) {
            const value = carrier[key];
            return Array.isArray(value) ? value[0] : value;
        }
        const lowerKey = key.toLowerCase();
        if (Object.prototype.hasOwnProperty.call(carrier, lowerKey)) {
            const value = carrier[lowerKey];
            return Array.isArray(value) ? value[0] : value;
        }
        for (const k of Object.keys(carrier)) {
            if (k.toLowerCase() === lowerKey) {
                const value = carrier[k];
                return Array.isArray(value) ? value[0] : value;
            }
        }
        return undefined;
    },
};
/**
 * Standard setter for injecting headers into an outgoing request.
 */
function isHexAscii(value, expectedLen) {
    if (typeof value !== 'string' || value.length !== expectedLen)
        return false;
    let nonZero = false;
    for (let i = 0; i < expectedLen; i++) {
        const c = value.charCodeAt(i);
        if (!((c >= 48 && c <= 57) || (c >= 65 && c <= 70) || (c >= 97 && c <= 102)))
            return false;
        if (c !== 48)
            nonZero = true;
    }
    return nonZero;
}
export function isValidTraceContextIds(value) {
    return isHexAscii(value.traceId, 32) && isHexAscii(value.spanId, 16);
}
export const headerSetter = {
    set(carrier, key, value) {
        if (!carrier || typeof carrier !== 'object')
            return;
        carrier[key] = value;
    },
};
// ─── Extract ────────────────────────────────────────────────────────────────
/**
 * Extract trace context from incoming HTTP headers.
 * Returns an OTel Context with the extracted span context.
 *
 * @param headers - Incoming request headers (case-insensitive)
 * @returns OTel Context with propagated trace info
 */
export function extractTraceContext(headers) {
    if (!headers || typeof headers !== 'object') {
        return otelContext.active();
    }
    const logger = getLogger();
    try {
        const current = otelContext.active();
        let extracted = propagation.extract(current, headers, headerGetter);
        let spanContext = trace.getSpanContext(extracted);
        let valid = spanContext !== undefined && isValidTraceContextIds(spanContext);
        if (!valid) {
            const direct = fallbackW3CPropagator.extract(current, headers, headerGetter);
            const directSpanContext = trace.getSpanContext(direct);
            if (directSpanContext && isValidTraceContextIds(directSpanContext)) {
                extracted = direct;
                spanContext = directSpanContext;
                valid = true;
            }
        }
        if (!valid) {
            const traceIdCandidate = headerGetter.get(headers, LYNKTRACE_TRACE_ID_HEADER)
                ?? headerGetter.get(headers, PULSE_TRACE_ID_HEADER);
            const spanIdCandidate = headerGetter.get(headers, LYNKTRACE_SPAN_ID_HEADER)
                ?? headerGetter.get(headers, PULSE_SPAN_ID_HEADER);
            if (typeof traceIdCandidate === 'string' &&
                typeof spanIdCandidate === 'string' &&
                isHexAscii(traceIdCandidate, 32) &&
                isHexAscii(spanIdCandidate, 16)) {
                const sampledCandidate = headerGetter.get(headers, LYNKTRACE_SAMPLED_HEADER)
                    ?? headerGetter.get(headers, PULSE_SAMPLED_HEADER);
                const traceFlags = sampledCandidate === '1' || sampledCandidate === 'true' ? 1 : 0;
                const customSpanContext = {
                    traceId: traceIdCandidate.toLowerCase(),
                    spanId: spanIdCandidate.toLowerCase(),
                    traceFlags,
                    isRemote: true,
                };
                extracted = trace.setSpanContext(extracted, customSpanContext);
                spanContext = customSpanContext;
            }
        }
        if (spanContext) {
            logger.debug('Trace context extracted from headers', {
                traceId: spanContext.traceId,
                spanId: spanContext.spanId,
                sampled: (spanContext.traceFlags & 1) === 1,
            });
        }
        return extracted;
    }
    catch (err) {
        logger.warn('Failed to extract trace context from headers', { error: err });
        return otelContext.active();
    }
}
// ─── Inject ─────────────────────────────────────────────────────────────────
/**
 * Inject trace context into outgoing HTTP headers.
 * Adds W3C traceparent/tracestate and Pulse custom headers.
 *
 * @param headers - Mutable headers object to inject into
 * @param ctx - Optional OTel context (defaults to active context)
 */
export function injectTraceContext(headers, ctx, targetUrl) {
    if (!headers || typeof headers !== 'object')
        return;
    const logger = getLogger();
    try {
        const activeCtx = ctx ?? otelContext.active();
        // Only inject headers for propagation formats enabled in remote config.
        // Propagation flags moved out of the wire schema in v3 — they are now
        // SDK-internal defaults (`TRACING_DEFAULTS.propagation`). Re-introduce
        // a remote knob if customers ever need per-tenant control.
        const shouldInjectW3C = TRACING_DEFAULTS.propagation.w3c;
        if (shouldInjectW3C) {
            propagation.inject(activeCtx, headers, headerSetter);
            if (!headers[TRACEPARENT_HEADER]) {
                fallbackW3CPropagator.inject(activeCtx, headers, headerSetter);
            }
        }
        // Only inject LynkTrace & Pulse custom headers if targetUrl is permitted
        if (shouldInjectCustomHeaders(targetUrl)) {
            const spanContext = trace.getSpanContext(activeCtx);
            if (spanContext && trace.isSpanContextValid(spanContext)) {
                headers[LYNKTRACE_TRACE_ID_HEADER] = spanContext.traceId;
                headers[LYNKTRACE_SPAN_ID_HEADER] = spanContext.spanId;
                headers[LYNKTRACE_SAMPLED_HEADER] = (spanContext.traceFlags & 1) === 1 ? '1' : '0';
                headers[PULSE_TRACE_ID_HEADER] = spanContext.traceId;
                headers[PULSE_SPAN_ID_HEADER] = spanContext.spanId;
                headers[PULSE_SAMPLED_HEADER] = (spanContext.traceFlags & 1) === 1 ? '1' : '0';
                logger.debug('Trace context injected into headers', {
                    traceId: spanContext.traceId,
                    spanId: spanContext.spanId,
                });
            }
        }
    }
    catch (err) {
        logger.warn('Failed to inject trace context into headers', { error: err });
    }
}
// ─── Header Constants ───────────────────────────────────────────────────────
/**
 * Export header constants for use by instrumentation modules.
 */
export const TRACE_HEADERS = {
    TRACEPARENT: TRACEPARENT_HEADER,
    TRACESTATE: TRACESTATE_HEADER,
    LYNKTRACE_TRACE_ID: LYNKTRACE_TRACE_ID_HEADER,
    LYNKTRACE_SPAN_ID: LYNKTRACE_SPAN_ID_HEADER,
    LYNKTRACE_SAMPLED: LYNKTRACE_SAMPLED_HEADER,
    PULSE_TRACE_ID: PULSE_TRACE_ID_HEADER,
    PULSE_SPAN_ID: PULSE_SPAN_ID_HEADER,
    PULSE_SAMPLED: PULSE_SAMPLED_HEADER,
};
