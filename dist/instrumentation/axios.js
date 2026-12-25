/**
 * Axios Instrumentation — OpenTelemetry-compatible HTTP client instrumentation
 * wrapped with LynkTrace SDK guards and remote config support.
 *
 * Axios is an HTTP client that wraps node:http/https. This instrumentation
 * ensures axios requests are properly traced with axios-specific attributes.
 *
 * Features:
 * - Automatic span creation for axios requests
 * - Request/response interceptors for tracing
 * - Axios-specific span attributes (config, headers)
 * - Error tracking with response context
 * - Request timeout tracking
 * - Multipart form data handling
 *
 * Note: Since axios uses node:http/https internally, the OTel HttpInstrumentation
 * already captures these requests. This module adds axios-specific attributes
 * and ensures proper span naming conventions.
 */
import { trace, SpanKind, SpanStatusCode, context, createContextKey, propagation } from '@opentelemetry/api';
import { getLogger } from '../utils/logger.js';
import { SecurityScrubber } from '../processors/security-scrubber.js';
import { sanitizeHeaders } from '../processors/sanitizer.js';
import { safeJsonStringify } from '../utils/safe-json.js';
function scrubAxiosHeaders(headers) {
    const scrubber = SecurityScrubber.getInstance();
    if (scrubber) {
        const scrubbed = scrubber.scrub({
            type: 'request',
            headers,
        });
        return scrubbed.headers ?? sanitizeHeaders(headers);
    }
    return sanitizeHeaders(headers);
}
function isStreamOrBinary(data) {
    if (!data || typeof data !== 'object')
        return false;
    if (Buffer.isBuffer(data) || data instanceof Uint8Array || data instanceof ArrayBuffer)
        return true;
    return typeof data.pipe === 'function';
}
export const SUPPRESS_INNER_HTTP_LYNKTRACE = createContextKey('lynktrace.suppress_inner_http');
export const SUPPRESS_INNER_HTTP = createContextKey('pulse.suppress_inner_http');
const AXIOS_TRACER = trace.getTracer('@lynktrace/axios', '1.0.0');
export function createAxiosInstrumentation(enabled, mergedOptions, captureConfig) {
    if (!enabled) {
        return null;
    }
    const captureBody = captureConfig?.body ?? false;
    const captureHeaders = captureConfig?.headers ?? false;
    const captureResponse = captureConfig?.response ?? false;
    const options = {
        enabled: true,
        captureRequestData: mergedOptions?.captureRequestData ?? captureBody,
        captureResponseData: mergedOptions?.captureResponseData ?? captureResponse,
        requestTimeout: mergedOptions?.requestTimeout ?? 30000,
        maxBodySize: mergedOptions?.maxBodySize ?? 1024 * 1024,
    };
    const logger = getLogger();
    const requestInterceptorPatchers = [];
    const responseInterceptorPatchers = [];
    let generation = 0;
    let pending;
    function setup() {
        if (pending)
            return pending;
        if (requestInterceptorPatchers.length)
            return Promise.resolve();
        const current = generation;
        pending = install(current).finally(() => {
            if (current === generation)
                pending = undefined;
        });
        return pending;
    }
    async function install(current) {
        if (typeof globalThis === 'undefined')
            return;
        try {
            const axiosModules = await loadAxiosInstances();
            if (current !== generation)
                return;
            if (axiosModules.length === 0) {
                logger.debug('Axios not found, skipping instrumentation');
                return;
            }
            const patchTargets = [];
            const seenTargets = new Set();
            for (const axiosModule of axiosModules) {
                const axiosCtor = axiosModule.Axios;
                if (axiosCtor?.prototype && typeof axiosCtor.prototype['request'] === 'function') {
                    if (!seenTargets.has(axiosCtor.prototype)) {
                        seenTargets.add(axiosCtor.prototype);
                        patchTargets.push(axiosCtor.prototype);
                    }
                }
                else if (typeof axiosModule['request'] === 'function' && !seenTargets.has(axiosModule)) {
                    seenTargets.add(axiosModule);
                    patchTargets.push(axiosModule);
                }
            }
            if (patchTargets.length === 0)
                return;
            for (const target of patchTargets) {
                const originalRequest = target['request'];
                const patchedRequest = async function (...reqArgs) {
                    const first = reqArgs[0];
                    const second = reqArgs[1];
                    let config;
                    if (typeof first === 'string' || first instanceof URL) {
                        const cfgObj = (second && typeof second === 'object') ? second : {};
                        config = { ...cfgObj, url: String(first) };
                    }
                    else if (first && typeof first === 'object') {
                        config = first;
                    }
                    else {
                        config = {};
                    }
                    let span;
                    let activeContext = context.active();
                    try {
                        const rawUrl = config.url != null ? String(config.url) : '';
                        const rawBase = config.baseURL != null ? String(config.baseURL) : '';
                        span = AXIOS_TRACER.startSpan(`HTTP ${config.method?.toUpperCase() ?? 'REQUEST'}`, {
                            kind: SpanKind.CLIENT,
                            attributes: {
                                'http.method': config.method?.toUpperCase() ?? 'GET',
                                'http.url': buildUrl(rawBase, rawUrl),
                                'http.host': extractHost(rawBase || rawUrl),
                                'http.scheme': extractScheme(rawBase || rawUrl),
                                'http.user_agent': 'axios',
                                'http.axios.request_timeout': config.timeout ?? options.requestTimeout,
                            },
                        });
                        if (!config.headers && !Object.isFrozen(config)) {
                            config.headers = {};
                        }
                        if (captureHeaders && config.headers && typeof config.headers === 'object') {
                            try {
                                span.setAttribute('http.request.headers', safeJsonStringify(scrubAxiosHeaders(config.headers)));
                            }
                            catch {
                                // Fail-open: never block request on header serialization
                            }
                        }
                        if (options.captureRequestData && config.params) {
                            try {
                                span.setAttribute('http.request.query', safeJsonStringify(config.params).slice(0, options.maxBodySize));
                            }
                            catch {
                                // Fail-open
                            }
                        }
                        activeContext = trace
                            .setSpan(context.active(), span)
                            .setValue(SUPPRESS_INNER_HTTP_LYNKTRACE, true)
                            .setValue(SUPPRESS_INNER_HTTP, true);
                        let hasExplicitTraceparent = false;
                        if (config.headers) {
                            const h = config.headers;
                            if (typeof h.has === 'function') {
                                hasExplicitTraceparent = Boolean(h.has('traceparent') || h.has('Traceparent'));
                            }
                            else if (typeof h.get === 'function') {
                                hasExplicitTraceparent = h.get('traceparent') != null || h.get('Traceparent') != null;
                            }
                            else if (typeof h === 'object') {
                                hasExplicitTraceparent = Object.keys(h).some(k => k.toLowerCase() === 'traceparent' && h[k] != null);
                            }
                        }
                        if (!hasExplicitTraceparent && config.headers && typeof config.headers === 'object' && !Object.isFrozen(config.headers)) {
                            propagation.inject(activeContext, config.headers, {
                                set(carrier, key, value) {
                                    if (!carrier)
                                        return;
                                    try {
                                        if (typeof carrier.set === 'function') {
                                            carrier.set(key, value);
                                        }
                                        else if (!Object.isFrozen(carrier)) {
                                            carrier[key] = value;
                                        }
                                    }
                                    catch {
                                        // Fail-open on read-only header carriers
                                    }
                                },
                            });
                        }
                    }
                    catch {
                        // Fail-open: instrumentation setup must never crash user HTTP call
                    }
                    if (!span) {
                        return originalRequest.apply(this, reqArgs);
                    }
                    return context.with(activeContext, async () => {
                        let response;
                        try {
                            response = await originalRequest.apply(this, reqArgs);
                        }
                        catch (error) {
                            try {
                                span.setStatus({
                                    code: SpanStatusCode.ERROR,
                                    message: error instanceof Error ? error.message : 'Request failed',
                                });
                                if (error instanceof Error) {
                                    span.recordException(error);
                                }
                                const errStatus = error?.response?.status;
                                if (typeof errStatus === 'number') {
                                    span.setAttribute('http.status_code', errStatus);
                                }
                            }
                            catch {
                                // Never mask original error
                            }
                            finally {
                                span.end();
                            }
                            throw error;
                        }
                        // Telemetry post-processing MUST be isolated from host return path
                        try {
                            span.setAttribute('http.status_code', response.status ?? 0);
                            span.setAttribute('http.status_text', response.statusText ?? '');
                            if (captureHeaders && response.headers && typeof response.headers === 'object') {
                                span.setAttribute('http.response.headers', safeJsonStringify(scrubAxiosHeaders(response.headers)));
                            }
                            if (options.captureResponseData && response.data !== undefined && !isStreamOrBinary(response.data)) {
                                const dataStr = typeof response.data === 'string'
                                    ? response.data.slice(0, options.maxBodySize)
                                    : safeJsonStringify(response.data).slice(0, options.maxBodySize);
                                span.setAttribute('http.response.body', dataStr);
                            }
                            span.setStatus({ code: SpanStatusCode.OK });
                        }
                        catch {
                            // Swallow telemetry serialization errors so host response always succeeds
                        }
                        finally {
                            span.end();
                        }
                        return response;
                    });
                };
                target['request'] = patchedRequest;
                // Registered for teardown — restores the original only when our
                // patch is still the installed one, so we never clobber a wrapper
                // another library installed on top of us.
                requestInterceptorPatchers.push(() => {
                    if (target['request'] === patchedRequest) {
                        target['request'] = originalRequest;
                    }
                });
            }
            logger.debug('Axios instrumentation registered', {
                captureRequestData: options.captureRequestData,
                captureResponseData: options.captureResponseData,
            });
        }
        catch (error) {
            logger.warn('Failed to register Axios instrumentation', { error: String(error) });
        }
    }
    function teardown() {
        generation++;
        pending = undefined;
        for (const patcher of requestInterceptorPatchers) {
            try {
                patcher();
            }
            catch { /* ignore */ }
        }
        for (const patcher of responseInterceptorPatchers) {
            try {
                patcher();
            }
            catch { /* ignore */ }
        }
        // Clear so a re-setup after teardown starts from a clean slate and
        // restore closures can't run twice.
        requestInterceptorPatchers.length = 0;
        responseInterceptorPatchers.length = 0;
    }
    return { setup, teardown };
}
/**
 * ESM-safe Axios loader.
 *
 * Resolution order:
 *   1. createRequire(process.cwd()) — resolves from the consuming app's
 *      node_modules, which is where axios is installed as a peer dependency.
 *   2. Dynamic import('axios') — works if Node's ESM resolver can find it.
 *   3. createRequire(import.meta.url) — resolves from the SDK's own
 *      node_modules (useful when axios is bundled with the SDK).
 *
 * The previous implementation only tried (2) and (3), both of which resolve
 * relative to the SDK package. When the SDK is `file:`-linked or installed
 * as a dependency, axios lives in the *consumer's* node_modules and neither
 * path finds it.
 */
async function loadAxiosInstances() {
    const logger = getLogger();
    const instances = [];
    // Strategy 1: ESM dynamic import — essential for ESM applications and modern test runners
    try {
        const mod = await import('axios');
        const resolved = (mod.default ?? mod);
        if (resolved)
            instances.push(resolved);
    }
    catch {
        // ESM resolution failed
    }
    // Strategy 2: CommonJS from the consuming application's working directory
    try {
        const { createRequire } = await import('node:module');
        const cwdRequire = createRequire(process.cwd() + '/package.json');
        const mod = cwdRequire('axios');
        const resolved = (mod.default ?? mod);
        if (resolved && !instances.includes(resolved))
            instances.push(resolved);
    }
    catch {
        // Not found in cwd
    }
    // Strategy 3: CommonJS relative to the SDK itself
    try {
        const { createRequire } = await import('node:module');
        const req = createRequire(import.meta.url);
        const mod = req('axios');
        const resolved = (mod.default ?? mod);
        if (resolved && !instances.includes(resolved))
            instances.push(resolved);
    }
    catch {
        // Not found relative to SDK
    }
    if (instances.length === 0) {
        logger.debug('Axios module not found in any resolution path');
    }
    return instances;
}
function buildUrl(baseURL, url) {
    if (url.startsWith('http://') || url.startsWith('https://')) {
        return url;
    }
    if (baseURL) {
        return baseURL.endsWith('/') && url.startsWith('/')
            ? baseURL + url.slice(1)
            : baseURL + url;
    }
    return url;
}
function extractHost(url) {
    try {
        const parsed = new URL(url.startsWith('http') ? url : `https://${url}`);
        return parsed.host;
    }
    catch {
        return 'unknown';
    }
}
function extractScheme(url) {
    if (url.startsWith('https://'))
        return 'https';
    if (url.startsWith('http://'))
        return 'http';
    return 'https';
}
export default createAxiosInstrumentation;
