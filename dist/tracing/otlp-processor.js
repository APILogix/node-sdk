import { ExportResultCode } from '@opentelemetry/core';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { BatchSpanProcessor } from '@opentelemetry/sdk-trace-base';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { ConfigManager } from '../core/config-manager.js';
import { KillswitchEngine } from '../core/killswitch-engine.js';
import { EntitlementGate } from '../core/entitlement-gate.js';
import { SecurityScrubber } from '../processors/security-scrubber.js';
import { loadShedder } from '../transport/load-shedder.js';
import { getLogger } from '../utils/logger.js';
import { LEGACY_TO_STABLE_ATTRIBUTE } from './semantic-attributes.js';
export function createOtlpSpanProcessor(options) {
    const exporter = new OTLPTraceExporter({
        url: options.url, ...(options.headers ? { headers: { ...options.headers } } : {}),
        timeoutMillis: 5000, concurrencyLimit: 2,
    });
    const resources = new WeakMap();
    const admissions = new WeakMap();
    const processor = new BatchSpanProcessor({
        export(spans, callback) {
            const config = ConfigManager.getCurrent()?.getConfigOrNull();
            const policy = SecurityScrubber.getInstance();
            if (!config || !policy || config.killswitches.disableSDK || config.killswitches.disableTracing ||
                !config.features.tracing || !EntitlementGate.isAllowed('tracing')) {
                callback({ code: ExportResultCode.SUCCESS });
                return;
            }
            const safe = [];
            for (const span of spans) {
                const admission = admissions.get(span);
                try {
                    safe.push(admission?.config === config && admission.policy === policy && admission.revision === policy.policyRevision
                        ? span : sanitizeSpan(span, config, policy));
                }
                catch { /* discard if the updated policy cannot be applied */ }
            }
            if (safe.length)
                exporter.export(safe, callback);
            else
                callback({ code: ExportResultCode.SUCCESS });
        },
        shutdown: () => exporter.shutdown(),
        forceFlush: () => exporter.forceFlush(),
    }, { maxQueueSize: 512, maxExportBatchSize: 128, scheduledDelayMillis: 1000, exportTimeoutMillis: 5000 });
    function sanitizeSpan(span, config, policy) {
        const identity = span.spanContext();
        let cached = resources.get(span.resource);
        if (!cached || cached.config !== config || cached.policy !== policy || cached.revision !== policy.policyRevision) {
            const attrs = scrubAttributes(span.resource.attributes, config, policy);
            cached = { config, policy, revision: policy.policyRevision, resource: resourceFromAttributes(attrs) };
            resources.set(span.resource, cached);
        }
        return {
            name: scrubText(span.name, policy), kind: span.kind, spanContext: () => identity,
            ...(span.parentSpanContext ? { parentSpanContext: span.parentSpanContext } : {}),
            startTime: span.startTime, endTime: span.endTime, duration: span.duration, ended: span.ended,
            status: { code: span.status.code, ...(span.status.message ? { message: scrubText(span.status.message, policy) } : {}) },
            attributes: scrubAttributes(span.attributes, config, policy),
            events: span.events.length === 0 ? [] : span.events.slice(0, 128).map(event => ({ ...event, name: scrubText(event.name, policy),
                attributes: event.attributes ? scrubAttributes(event.attributes, config, policy) : {} })),
            links: span.links.length === 0 ? [] : span.links.slice(0, 128).map(link => ({ ...link,
                attributes: link.attributes ? scrubAttributes(link.attributes, config, policy) : {} })),
            resource: cached.resource, instrumentationScope: span.instrumentationScope,
            droppedAttributesCount: span.droppedAttributesCount, droppedEventsCount: span.droppedEventsCount,
            droppedLinksCount: span.droppedLinksCount,
        };
    }
    return {
        onStart(_span, _parentContext) { },
        onEnd(span) {
            const identity = span.spanContext();
            if (!(identity.traceFlags & 1) || KillswitchEngine.getInstance()?.isKilled('disableTracing') ||
                KillswitchEngine.getInstance()?.isSDKDisabled() || !EntitlementGate.isAllowed('tracing'))
                return;
            if (loadShedder.shouldShedEarlySpan(identity.traceId, span.status.code === 2))
                return;
            const config = ConfigManager.getCurrent()?.getConfigOrNull();
            const policy = SecurityScrubber.getInstance();
            if (!config || !policy)
                return;
            try {
                // Only retain the bounded, sanitized flat record in the exporter queue.
                // The SDK does not hold trace trees or run local tail promotion here.
                const clean = sanitizeSpan(span, config, policy);
                admissions.set(clean, { config, policy, revision: policy.policyRevision });
                processor.onEnd(clean);
            }
            catch (error) {
                getLogger().debug('OTLP span discarded during sanitization', { error: String(error) });
            }
        },
        forceFlush: () => processor.forceFlush(),
        shutdown: () => processor.shutdown(),
    };
}
function scrubText(value, policy) {
    return policy.scrubString(value);
}
function scrubAttributes(attributes, config, policy) {
    const safe = Object.create(null);
    const capture = config.privacy.capture;
    const max = config.limits.maxAttributeLength;
    const maxAttrs = config.limits.maxSpanAttributes;
    const isNullProto = Object.getPrototypeOf(attributes) === null;
    let count = 0;
    for (const key in attributes) {
        if (!isNullProto && !Object.prototype.hasOwnProperty.call(attributes, key))
            continue;
        if (key === '__proto__' || key === 'constructor' || key === 'prototype')
            continue;
        const input = attributes[key];
        if (input === undefined)
            continue;
        if (!capture.headers && (key.startsWith('http.request.header.') || key.startsWith('http.response.header.')))
            continue;
        if (!capture.cookies && (key === 'http.request.header.cookie' || key === 'http.request.header.set-cookie' || key === 'http.response.header.set-cookie'))
            continue;
        if (!capture.body && (key === 'http.request.body' || key === 'http.response.body'))
            continue;
        if (!capture.response && key === 'http.response.body')
            continue;
        if (!capture.query && (key === 'url.query' || key === 'http.query'))
            continue;
        if (count >= maxAttrs)
            break;
        count++;
        let value = input;
        if (policy.isSystemIdKey(key)) {
            if (typeof value === 'string' && value.length > max)
                value = value.slice(0, max);
            else if (typeof value === 'object' && value !== null)
                value = policy.scrubValue(value);
        }
        else if (policy.isKeySensitive(key)) {
            value = '[Redacted]';
        }
        else if (typeof value === 'string') {
            const bounded = value.length > max ? value.slice(0, max) : value;
            if (key === 'url.full' || key === 'http.url' || key === 'http.target' || key === 'url.query' || key === 'http.query') {
                const queryOnly = key === 'url.query' || key === 'http.query';
                if (!capture.query) {
                    const q = bounded.indexOf('?');
                    value = q >= 0 ? bounded.slice(0, q) : bounded;
                }
                else {
                    const hasLeadingQuestion = queryOnly && bounded.startsWith('?');
                    const url = queryOnly ? (hasLeadingQuestion ? '/' + bounded : '/?' + bounded) : bounded;
                    const sanitized = policy.scrubUrlString(url);
                    value = queryOnly ? sanitized.slice(hasLeadingQuestion ? 1 : 2) : sanitized;
                }
                value = policy.scrubString(value, max);
            }
            else {
                value = policy.scrubString(bounded, max);
            }
        }
        else if (Array.isArray(value)) {
            const limit = Math.min(value.length, 100);
            const out = new Array(limit);
            for (let i = 0; i < limit; i++) {
                const item = value[i];
                out[i] = typeof item === 'string' ? policy.scrubString(item, max) : (typeof item === 'object' && item !== null ? policy.scrubValue(item) : item);
            }
            value = out;
        }
        else if (typeof value === 'object' && value !== null) {
            value = policy.scrubValue(value);
        }
        ;
        safe[key] = value;
        const stable = LEGACY_TO_STABLE_ATTRIBUTE[key];
        if (stable && count < maxAttrs && attributes[stable] === undefined && safe[stable] === undefined) {
            ;
            safe[stable] = value;
            count++;
        }
    }
    return safe;
}
