/**
 * Express request-capture middleware.
 *
 * Enterprise-grade integration points:
 *   - KillswitchEngine: short-circuits when SDK or tracing is disabled.
 *   - FeatureController: respects the remote `tracing` feature flag.
 *   - TenantGovernor: atomic per-tenant admission in the canonical pipeline.
 *   - SecurityScrubber: shared scrubbing for headers / query / body.
 *   - ConfigManager: uses the active backend privacy and sampling policy;
 *     middleware ignore lists remain local integration filters only.
 *
 * Span ownership model:
 *   OpenTelemetry HttpInstrumentation owns SERVER span creation when enabled
 *   by remote configuration. This middleware enriches an active span but
 *   never creates a fallback span when HTTP instrumentation is disabled.
 *   It always emits the discrete request event when request capture passes.
 *
 * The AsyncLocalStorage `ContextStore` (request id, breadcrumbs, user/tenant)
 * is established for the request lifetime so descendant work sees consistent
 * SDK context.
 *
 * The middleware is intentionally fail-open: any unexpected error inside
 * the instrumentation path must NEVER take down the host application.
 * Every branch that can throw is wrapped in a defensive try/catch.
 */
import { errorMonitor } from 'node:events';
import { captureException } from '../capture/captureException.js';
import { captureRequest } from '../capture/captureRequest.js';
import { trace, context, SpanKind, SpanStatusCode } from '@opentelemetry/api';
import { client } from '../core/client.js';
import { createContextStore, withContext, getRequestContext, } from '../core/context.js';
import { FeatureController } from '../core/feature-controller.js';
import { KillswitchEngine } from '../core/killswitch-engine.js';
import { SDK_NAME, SDK_VERSION } from '../constants/version.js';
import { getLogger } from '../utils/logger.js';
import { generateId } from '../utils/uuid.js';
import { extractTraceContext } from '../tracing/context-propagation.js';
import { startSpan, isLocalTailSamplingEnabled } from '../tracing/tracer.js';
import { getTraceAggregator } from '../tracing/trace-aggregator.js';
import { loadShedder } from '../transport/load-shedder.js';
import { captureBodySnapshot, evaluateCaptureGate, headerString, matchesIgnoredPath, resolveClientIp, resolveTraceIdForSampling, scrubHeaders, scrubQuery, } from './request-capture-utils.js';
const LAYER_PATCH_GUARD = Symbol.for('lynktrace.express.layer-patched');
const LEGACY_LAYER_PATCH_GUARD = Symbol.for('pulse-sdk.express.layer-patched');
const ZERO_BIGINT = 0n;
let layersPatched = false;
function compileIgnoredLayers(ignoreMiddlewares) {
    if (!ignoreMiddlewares || ignoreMiddlewares.length === 0)
        return { names: null, regexes: null };
    const names = new Set();
    const regexes = [];
    for (const pattern of ignoreMiddlewares) {
        if (typeof pattern === 'string')
            names.add(pattern);
        else if (pattern instanceof RegExp)
            regexes.push(pattern);
    }
    return { names: names.size ? names : null, regexes: regexes.length ? regexes : null };
}
function isLayerIgnoredCompiled(name, names, regexes) {
    if (names?.has(name))
        return true;
    if (regexes) {
        for (let i = 0; i < regexes.length; i++) {
            if (regexes[i].test(name))
                return true;
        }
    }
    return false;
}
/**
 * Patch Express Layer.prototype once to measure middleware execution durations.
 * Only emits spans if duration >= minDurationMs or if an error is encountered.
 */
export function ensureExpressLayersInstrumented(app, minDurationMs = 2, ignoreMiddlewares) {
    try {
        if (layersPatched)
            return;
        const globalState = globalThis;
        if (globalState[LAYER_PATCH_GUARD] || globalState[LEGACY_LAYER_PATCH_GUARD]) {
            layersPatched = true;
            return;
        }
        const router = app?.router || app?._router;
        if (!router || !Array.isArray(router.stack) || router.stack.length === 0)
            return;
        const firstLayer = router.stack[0];
        if (!firstLayer)
            return;
        const layerProto = Object.getPrototypeOf(firstLayer);
        if (!layerProto)
            return;
        // Express 5: handleRequest / handleError; Express 4: handle_request / handle_error
        const handleMethod = typeof layerProto.handleRequest === 'function'
            ? 'handleRequest'
            : (typeof layerProto.handle_request === 'function' ? 'handle_request' : null);
        if (!handleMethod)
            return;
        const originalHandle = layerProto[handleMethod];
        if (typeof originalHandle !== 'function')
            return;
        const compiledIgnore = compileIgnoredLayers(ignoreMiddlewares);
        layerProto[handleMethod] = function lynktraceLayerHandle(req, res, next) {
            try {
                const layerName = this?.name || (this?.handle && this.handle.name) || '<anonymous>';
                if (layerName === 'lynktraceExpressMiddleware' ||
                    layerName === 'pulseExpressMiddleware' ||
                    layerName === 'expressInit' ||
                    layerName === 'query' ||
                    layerName === 'router' ||
                    isLayerIgnoredCompiled(layerName, compiledIgnore.names, compiledIgnore.regexes)) {
                    return originalHandle.call(this, req, res, next);
                }
                let activeSpan = null;
                try {
                    activeSpan = trace.getActiveSpan();
                }
                catch { }
                if (!activeSpan || activeSpan.isRecording?.() === false || KillswitchEngine.getInstance()?.isKilled('disableTracing')) {
                    return originalHandle.call(this, req, res, next);
                }
                // Skip middleware timing work when this span is unsampled and local tail sampling is off.
                if (!isLocalTailSamplingEnabled() && (activeSpan.spanContext?.().traceFlags & 1) === 0) {
                    return originalHandle.call(this, req, res, next);
                }
                const startTime = Date.now();
                let startHr;
                try {
                    startHr = process.hrtime.bigint();
                }
                catch {
                    startHr = ZERO_BIGINT;
                }
                let recorded = false;
                const recordTiming = (err) => {
                    if (recorded)
                        return;
                    recorded = true;
                    try {
                        let durationMs = 0;
                        if (startHr !== ZERO_BIGINT) {
                            const endHr = process.hrtime.bigint();
                            durationMs = Number(endHr - startHr) / 1e6;
                        }
                        else {
                            durationMs = Date.now() - startTime;
                        }
                        if (durationMs >= minDurationMs || err) {
                            const span = startSpan(`express.middleware - ${layerName}`, {
                                startTime,
                                kind: 'internal',
                                attributes: {
                                    'express.layer.name': layerName,
                                    'express.layer.type': 'middleware',
                                    'express.layer.duration_ms': Math.round(durationMs * 100) / 100,
                                },
                            });
                            if (err) {
                                const error = err instanceof Error ? err : new Error(String(err));
                                span.recordError(error);
                                span.setStatus('error', error.message);
                            }
                            else {
                                span.setStatus('ok');
                            }
                            span.end(startTime + Math.max(1, durationMs));
                        }
                    }
                    catch {
                        // Fail-open
                    }
                };
                const wrappedNext = (err) => {
                    recordTiming(err);
                    return next(err);
                };
                try {
                    return originalHandle.call(this, req, res, wrappedNext);
                }
                catch (syncErr) {
                    recordTiming(syncErr);
                    throw syncErr;
                }
            }
            catch (layerErr) {
                // Fail-open: if instrumentation fails, run originalHandle directly
                return originalHandle.call(this, req, res, next);
            }
        };
        globalState[LAYER_PATCH_GUARD] = true;
        globalState[LEGACY_LAYER_PATCH_GUARD] = true;
        layersPatched = true;
        // Register unpatch callback in global teardown registry so lifecycle reset restores original Layer.prototype methods
        const unpatch = () => {
            try {
                layerProto[handleMethod] = originalHandle;
            }
            catch { }
            delete globalState[LAYER_PATCH_GUARD];
            delete globalState[LEGACY_LAYER_PATCH_GUARD];
            layersPatched = false;
        };
        const reg = Symbol.for('lynktrace.auto-instrumentation.teardowns');
        if (!Array.isArray(globalState[reg]))
            globalState[reg] = [];
        globalState[reg].push(unpatch);
    }
    catch {
        // Fail-open: layer instrumentation failure should never break host app
    }
}
/**
 * Programmatically instrument an Express Application to profile middleware execution.
 */
export function instrumentExpress(app, options) {
    ensureExpressLayersInstrumented(app, options?.minMiddlewareDurationMs ?? 2, options?.ignoreMiddlewares);
}
// Use shared prototype methods + private fields instead of Object.defineProperties
// and 4 closures per request. Private fields are invisible to enumeration, spread,
// JSON.stringify, and scope cloning, and release req/res on response completion.
class RequestExtra {
    #req;
    #res;
    #status = 0;
    #method = '';
    #url = '';
    #route = '';
    constructor(req, res, tenantId) {
        this.#req = req;
        this.#res = res;
        if (tenantId)
            this.tenantId = tenantId;
    }
    getStatusCode() { return this.#res ? this.#res.statusCode : this.#status; }
    getMethod() { return this.#req ? this.#req.method : this.#method; }
    getUrl() { return this.#req ? this.#req.originalUrl || this.#req.url : this.#url; }
    getRoute() { return this.#req ? normalizeRoute(this.#req) : this.#route; }
    finish(finalStatus, finalMethod, finalUrl, finalRoute) {
        this.#status = finalStatus;
        this.#method = finalMethod;
        this.#url = finalUrl;
        this.#route = finalRoute;
        this.#req = undefined;
        this.#res = undefined;
    }
}
export function lynktraceMiddleware(options = {}) {
    const ignorePaths = options.ignorePaths;
    const ignoreMethods = options.ignoreMethods;
    const instrumentMiddleware = options.instrumentMiddleware !== false;
    const minMiddlewareDurationMs = options.minMiddlewareDurationMs ?? 2;
    const ignoreMiddlewares = options.ignoreMiddlewares;
    const trustedProxies = options.trustedProxies;
    const maxBreadcrumbs = options.maxBreadcrumbs ?? 100;
    return function lynktraceExpressMiddleware(req, res, next) {
        let nextCalled = false;
        try {
            // Resolve the path *once*, defensively. Express attaches `path` only after
            // routing, so callers placing the middleware before any routes still get
            // a usable value via originalUrl/url.
            if (!layersPatched && instrumentMiddleware && req?.app) {
                try {
                    ensureExpressLayersInstrumented(req.app, minMiddlewareDurationMs, ignoreMiddlewares);
                }
                catch {
                    // Fail-open
                }
            }
            let path = '/';
            try {
                path = requestPath(req);
            }
            catch {
                path = '/';
            }
            // Cheap framework-level ignore — short-circuits before we touch any
            // SDK engines or allocate closures so dropped requests pay near-zero overhead.
            if (matchesIgnoredPath(path, ignorePaths)) {
                nextCalled = true;
                next();
                return;
            }
            // Resolve request identity *before* the gate so the sampling engine
            // can use a stable id to make a deterministic decision.
            const headers = req?.headers || EMPTY_HEADERS;
            let generatedRequestId;
            const headerRequestId = headerString(headers['x-request-id'])
                ?? headerString(headers['x-correlation-id']);
            let decision;
            try {
                // Prefer the shared W3C/OTel traceId so request and trace head-sampling
                // make the same deterministic decision (lazy so rate=0/1 skips lookups).
                decision = evaluateCaptureGate({
                    path,
                    method: req?.method ?? 'GET',
                    sampleKey: () => {
                        const span = trace.getActiveSpan() ?? req?.__lynktraceServerSpan ?? req?.__pulseServerSpan;
                        return resolveTraceIdForSampling(headers, span) ?? headerRequestId ?? (generatedRequestId ??= generateId());
                    },
                    localIgnorePaths: ignorePaths,
                    ignorePathChecked: true,
                    localIgnoreMethods: ignoreMethods,
                });
            }
            catch {
                nextCalled = true;
                next();
                return;
            }
            if (!decision.capture) {
                nextCalled = true;
                next();
                return;
            }
            const safeNext = (err) => {
                if (!nextCalled) {
                    nextCalled = true;
                    next(err);
                }
            };
            const requestId = headerRequestId ?? (generatedRequestId ??= generateId());
            const tenantId = headerString(headers['x-tenant-id']);
            // Resolve the rest of the request identity. These values are cheap so
            // we resolve them after the gate to avoid wasting work on dropped
            // requests.
            const userId = extractUserId(req);
            const sessionId = headerString(headers['x-session-id']);
            const userAgent = headerString(headers['user-agent']);
            const referer = headerString(headers['referer'] ?? headers['referrer']);
            const clientIp = resolveClientIp(headers, req?.socket?.remoteAddress, trustedProxies, decision.maskIp);
            const startTime = Date.now();
            const extra = new RequestExtra(req, res, tenantId);
            const store = createContextStore(requestId, maxBreadcrumbs, {
                userId,
                sessionId,
                extra: extra,
                tags: EXPRESS_TAGS,
            });
            // Privacy capture policy is backend-authoritative.
            const captureHeaders = decision.allowHeaders;
            const captureQuery = decision.allowQuery;
            const captureBody = decision.allowBody;
            let activeSpan = trace.getActiveSpan() ?? req?.__lynktraceServerSpan ?? req?.__pulseServerSpan;
            let createdServerSpan = false;
            let isTracingActive = false;
            try {
                const featureCtrl = FeatureController.getInstance();
                const killswitchEngine = KillswitchEngine.getInstance();
                isTracingActive = !killswitchEngine?.isKilled('disableTracing') && (!featureCtrl || featureCtrl.isEnabled('tracing'));
            }
            catch { }
            let parentContext = undefined;
            if (!activeSpan && isTracingActive) {
                try {
                    parentContext = extractTraceContext(headers);
                }
                catch { }
            }
            // Create server span if no active span exists (e.g. direct middleware invocation, synthetic tests, or custom server)
            if (!activeSpan && isTracingActive) {
                try {
                    const tracer = trace.getTracer(SDK_NAME, SDK_VERSION);
                    activeSpan = tracer.startSpan(`HTTP ${req?.method ?? 'GET'} ${path}`, {
                        kind: SpanKind.SERVER,
                        attributes: {
                            'http.method': req?.method ?? 'GET',
                            'http.url': req?.originalUrl || req?.url,
                            'http.route': path,
                            'http.target': req?.url,
                            ...(req?.headers?.host ? { 'http.host': req.headers.host } : {}),
                            ...(headers['host'] ? { 'http.host': String(headers['host']) } : {}),
                            ...(userAgent ? { 'http.user_agent': userAgent } : {}),
                            ...(clientIp ? { 'http.client_ip': clientIp } : {}),
                        },
                    }, parentContext ?? context.active());
                    createdServerSpan = true;
                }
                catch {
                    // Fail-open: tracing creation failure should never affect request processing
                }
            }
            const runInScope = () => {
                try {
                    withContext(store, () => {
                        let captured = false;
                        const captureCompletion = () => {
                            if (captured)
                                return;
                            captured = true;
                            const statusCode = res?.statusCode ?? 200;
                            const latencyMs = Date.now() - startTime;
                            const responseSize = typeof res?.getHeader === 'function' ? extractContentLength(res.getHeader('content-length')) : undefined;
                            const rawBody = req?.body;
                            const rawReqHeaders = captureHeaders ? req?.headers : undefined;
                            const rawReqQuery = captureQuery ? req?.query : undefined;
                            const route = normalizeRoute(req);
                            const method = req?.method ?? 'GET';
                            const url = req?.originalUrl || req?.url || '/';
                            extra.finish(statusCode, method, url, route);
                            const currentActiveSpan = trace.getActiveSpan() ?? activeSpan;
                            if (currentActiveSpan && currentActiveSpan.isRecording?.() !== false) {
                                try {
                                    if (typeof currentActiveSpan.updateName === 'function') {
                                        ;
                                        currentActiveSpan.updateName(`HTTP ${method} ${route}`);
                                    }
                                    const enrichmentAttrs = {
                                        'http.route': route,
                                        'http.status_code': statusCode,
                                        'http.response.status_code': statusCode,
                                        'lynktrace.request_id': requestId,
                                        'pulse.request_id': requestId,
                                        'lynktrace.latency_ms': latencyMs,
                                        'pulse.latency_ms': latencyMs,
                                    };
                                    if (tenantId) {
                                        enrichmentAttrs['lynktrace.tenant_id'] = tenantId;
                                        enrichmentAttrs['pulse.tenant_id'] = tenantId;
                                    }
                                    if (userId) {
                                        enrichmentAttrs['lynktrace.user_id'] = userId;
                                        enrichmentAttrs['pulse.user_id'] = userId;
                                    }
                                    if (sessionId) {
                                        enrichmentAttrs['lynktrace.session_id'] = sessionId;
                                        enrichmentAttrs['pulse.session_id'] = sessionId;
                                    }
                                    if (clientIp) {
                                        enrichmentAttrs['http.client_ip'] = clientIp;
                                        enrichmentAttrs['client.address'] = clientIp;
                                    }
                                    if (userAgent) {
                                        enrichmentAttrs['http.user_agent'] = userAgent;
                                        enrichmentAttrs['user_agent.original'] = userAgent;
                                    }
                                    if (referer)
                                        enrichmentAttrs['http.referer'] = referer;
                                    if (responseSize !== undefined)
                                        enrichmentAttrs['http.response.body.size'] = responseSize;
                                    const reqContentLength = extractContentLength(headers['content-length']);
                                    if (reqContentLength !== undefined)
                                        enrichmentAttrs['http.request.body.size'] = reqContentLength;
                                    currentActiveSpan.setAttributes(enrichmentAttrs);
                                    if (res && res.statusCode >= 500) {
                                        currentActiveSpan.setStatus({ code: SpanStatusCode.ERROR });
                                    }
                                    else if (res && res.statusCode >= 100 && res.statusCode < 400) {
                                        currentActiveSpan.setStatus({ code: SpanStatusCode.OK });
                                    }
                                }
                                catch { }
                            }
                            if (createdServerSpan && activeSpan) {
                                try {
                                    activeSpan.end();
                                }
                                catch (endErr) {
                                    getLogger().error('Failed to end server span', { error: endErr });
                                }
                            }
                            if (loadShedder.shouldShedCompletedRequest(statusCode, () => currentActiveSpan?.spanContext().traceId || store.traceId || requestId))
                                return;
                            // SEC-05: Defer heavy body snapshotting, PII scrubbing, and captureRequest
                            // via setImmediate so the HTTP response cycle returns instantly to the event loop.
                            setImmediate(() => {
                                withContext(store, () => {
                                    try {
                                        const bodySnapshot = captureBodySnapshot(rawBody, captureBody);
                                        // Emit the discrete request event to the canonical requests route.
                                        const ids = trace.getActiveSpan()?.spanContext();
                                        const fallback = ((!ids?.traceId && !store.traceId) || (!ids?.spanId && !store.spanId))
                                            ? activeSpan?.spanContext() : undefined;
                                        if (ids?.traceId && !store.traceId)
                                            store.traceId = ids.traceId;
                                        if (ids?.spanId && !store.spanId)
                                            store.spanId = ids.spanId;
                                        captureRequest({
                                            type: 'request',
                                            requestId,
                                            method,
                                            url: route,
                                            statusCode,
                                            latency: latencyMs,
                                            timestamp: startTime,
                                            traceId: ids?.traceId || store.traceId || fallback?.traceId,
                                            spanId: ids?.spanId || store.spanId || fallback?.spanId,
                                            ...(userId ? { userId } : {}),
                                            ...(tenantId ? { tenantId } : {}),
                                            ...(sessionId ? { sessionId } : {}),
                                            ...(clientIp ? { clientIp } : {}),
                                            ...(userAgent ? { userAgent } : {}),
                                            ...(referer ? { referer } : {}),
                                            ...(captureHeaders ? { headers: scrubHeadersSafe(rawReqHeaders ?? headers) } : {}),
                                            ...(captureQuery && isRecord(rawReqQuery) ? { query: scrubQuery(rawReqQuery) } : {}),
                                            ...(bodySnapshot.body ? { body: bodySnapshot.body } : {}),
                                            ...(bodySnapshot.bodySize !== undefined ? { bodySize: bodySnapshot.bodySize } : {}),
                                            ...(responseSize !== undefined ? { responseSize } : {}),
                                            framework: 'express',
                                            route,
                                        });
                                    }
                                    catch (err) {
                                        getLogger().error('lynktraceMiddleware completion failed', { error: err });
                                    }
                                });
                            });
                        };
                        if (res && typeof res.once === 'function') {
                            try {
                                res.once('finish', captureCompletion);
                                res.once('close', captureCompletion);
                                res.once(errorMonitor, (error) => {
                                    const errObj = error instanceof Error ? error : new Error(String(error));
                                    withContext(store, () => {
                                        try {
                                            if (store.extra) {
                                                ;
                                                store.extra.mechanism = 'express.res.error';
                                                store.extra.handled = true;
                                            }
                                            captureException(errObj);
                                            const currentActiveSpan = trace.getActiveSpan() ?? activeSpan;
                                            if (currentActiveSpan) {
                                                try {
                                                    currentActiveSpan.recordException(errObj);
                                                    currentActiveSpan.setStatus({ code: SpanStatusCode.ERROR, message: errObj.message });
                                                }
                                                catch { /* fail-open */ }
                                            }
                                        }
                                        catch (err) {
                                            getLogger().error('lynktraceMiddleware error capture failed', { error: err });
                                        }
                                    });
                                });
                            }
                            catch { }
                        }
                        safeNext();
                    });
                }
                catch {
                    safeNext();
                }
            };
            const current = context.active();
            if (activeSpan && ((parentContext && parentContext !== current) || trace.getSpan(current) !== activeSpan)) {
                try {
                    context.with(trace.setSpan(parentContext ?? context.active(), activeSpan), runInScope);
                }
                catch {
                    runInScope();
                }
            }
            else {
                runInScope();
            }
        }
        catch (unhandledErr) {
            try {
                getLogger().error('lynktraceMiddleware unhandled exception', { error: unhandledErr });
            }
            catch { }
            if (!nextCalled) {
                nextCalled = true;
                next();
            }
        }
    };
}
/**
 * Express error-handling middleware. Place after all routes and before custom error responses.
 * Automatically captures any error passed to next(err) or thrown in route handlers.
 *
 * @example
 * ```ts
 * app.use(lynktraceMiddleware())
 * // ... routes ...
 * app.use(lynktraceExpressErrorHandler())
 * ```
 */
export function expressErrorHandler() {
    return function lynktraceExpressErrorHandler(err, req, res, next) {
        try {
            if (err) {
                try {
                    const store = getRequestContext();
                    const error = err instanceof Error ? err : new Error(String(err));
                    // Mark the error so the console.error wrapper doesn't report it a second
                    // time, and remember the exact stack text Express's final handler will
                    // print via console.error(err.stack).
                    if (err && typeof err === 'object') {
                        try {
                            err[Symbol.for('lynktrace.captured_error')] = true;
                        }
                        catch { }
                    }
                    try {
                        error[Symbol.for('lynktrace.captured_error')] = true;
                    }
                    catch { }
                    if (store && store.extra && typeof error.stack === 'string') {
                        ;
                        store.extra.expressCapturedStack = error.stack;
                    }
                    captureException(error, { severity: 'error', mechanism: 'express.next', handled: true });
                    const activeSpan = trace.getActiveSpan();
                    if (activeSpan) {
                        try {
                            activeSpan.recordException(error);
                            activeSpan.setStatus({ code: SpanStatusCode.ERROR, message: error.message });
                        }
                        catch { /* fail-open */ }
                    }
                }
                catch {
                    // Error capture must remain fail-open
                }
            }
        }
        catch {
            // Fail-open
        }
        finally {
            if (typeof next === 'function') {
                next(err);
            }
        }
    };
}
export const lynktraceExpressErrorHandler = expressErrorHandler;
// ─── Helpers ────────────────────────────────────────────────────────────────
function requestPath(req) {
    // Standard Express req.path parses req.url through a getter. Ordinary
    // origin-form URLs need only the query delimiter scan below.
    const rawUrl = req?.url;
    const path = typeof rawUrl === 'string' && rawUrl.startsWith('/') && !rawUrl.startsWith('//') &&
        !Object.prototype.hasOwnProperty.call(req, 'path')
        ? rawUrl : req?.path || req?.originalUrl || rawUrl || '/';
    const query = path.indexOf('?');
    return query === -1 ? path : path.slice(0, query) || '/';
}
function normalizeRoute(req) {
    try {
        const routePath = routePathToString(req?.route?.path);
        if (routePath) {
            const base = req?.baseUrl && req.baseUrl !== '/' ? req.baseUrl : '';
            return `${base}${routePath}`;
        }
        return requestPath(req);
    }
    catch {
        return '/';
    }
}
function routePathToString(path) {
    if (typeof path === 'string')
        return path;
    if (path instanceof RegExp)
        return path.source;
    return undefined;
}
function extractUserId(req) {
    try {
        const user = req?.user;
        const value = user?.id ?? user?.userId;
        return typeof value === 'string' || typeof value === 'number' ? String(value) : undefined;
    }
    catch {
        return undefined;
    }
}
function extractContentLength(value) {
    if (typeof value === 'number' && Number.isFinite(value))
        return value;
    if (typeof value === 'string') {
        const parsed = Number.parseInt(value, 10);
        return Number.isFinite(parsed) ? parsed : undefined;
    }
    if (Array.isArray(value) && value.length > 0) {
        const parsed = Number.parseInt(String(value[0]), 10);
        return Number.isFinite(parsed) ? parsed : undefined;
    }
    return undefined;
}
const EMPTY_HEADERS = Object.freeze({});
const EXPRESS_TAGS = Object.freeze({ framework: 'express' });
function scrubHeadersSafe(headers) {
    if (!headers || typeof headers !== 'object')
        return {};
    try {
        return scrubHeaders(headers) ?? {};
    }
    catch {
        return {};
    }
}
function isRecord(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}
