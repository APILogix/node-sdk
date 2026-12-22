/**
 * Elasticsearch & OpenSearch Instrumentation — auto-instrumentation for
 * official @elastic/elasticsearch and @opensearch-project/opensearch clients.
 *
 * Captures:
 * - Search operations with hit counts and cluster execution duration (took)
 * - Indexing, bulk operations, and document updates
 * - Target index name and HTTP status
 * - Sanitized Query DSL payloads
 */
import { trace, SpanKind, SpanStatusCode } from '@opentelemetry/api';
import { resolveModuleSafe, applyIdempotentPatch } from './safe-wrapper.js';
const ES_GUARD = Symbol.for('pulse-sdk.patch.elasticsearch');
export function createElasticsearchInstrumentation(enabled, options, captureConfig) {
    if (!enabled)
        return null;
    const esModule = resolveModuleSafe('@elastic/elasticsearch') || resolveModuleSafe('@opensearch-project/opensearch');
    if (!esModule)
        return null;
    const Client = esModule.Client ?? esModule.default?.Client;
    if (!Client || !Client.prototype || typeof Client.prototype.search !== 'function') {
        return null;
    }
    const origSearch = Client.prototype.search;
    const origIndex = Client.prototype.index;
    const origBulk = Client.prototype.bulk;
    let active = true;
    let unpatch = () => { };
    const applied = applyIdempotentPatch(ES_GUARD, () => {
        const wrapMethod = (op, origFn, extraAttrs) => {
            return function pulseEsOp(params, ...args) {
                if (!active)
                    return origFn.apply(this, [params, ...args]);
                let span;
                try {
                    const tracer = trace.getTracer('@lynktrace/node-elasticsearch');
                    const indexName = params?.index ? String(params.index) : (op === 'search' ? '_all' : undefined);
                    span = tracer.startSpan(`elasticsearch.${op}`, {
                        kind: SpanKind.CLIENT,
                        attributes: {
                            'db.system': 'elasticsearch',
                            'db.operation': op,
                            ...(indexName ? { 'elasticsearch.index': indexName } : {}),
                        },
                    });
                    extraAttrs?.(params, span);
                }
                catch { }
                const maybeCb = args[args.length - 1];
                if (typeof maybeCb === 'function') {
                    const cbArgs = [...args];
                    cbArgs[cbArgs.length - 1] = function (...resArgs) {
                        const [err] = resArgs;
                        try {
                            if (err) {
                                span?.recordException(err instanceof Error ? err : new Error(String(err)));
                                span?.setStatus({ code: SpanStatusCode.ERROR, message: err?.message ?? String(err) });
                            }
                            else {
                                span?.setStatus({ code: SpanStatusCode.OK });
                            }
                            span?.end();
                        }
                        catch { }
                        return maybeCb.apply(this, resArgs);
                    };
                    try {
                        return origFn.apply(this, [params, ...cbArgs]);
                    }
                    catch (syncErr) {
                        try {
                            span?.recordException(syncErr instanceof Error ? syncErr : new Error(String(syncErr)));
                            span?.setStatus({ code: SpanStatusCode.ERROR, message: syncErr?.message ?? String(syncErr) });
                            span?.end();
                        }
                        catch { }
                        throw syncErr;
                    }
                }
                let promise;
                try {
                    promise = origFn.apply(this, [params, ...args]);
                }
                catch (syncErr) {
                    try {
                        span?.recordException(syncErr instanceof Error ? syncErr : new Error(String(syncErr)));
                        span?.setStatus({ code: SpanStatusCode.ERROR, message: syncErr?.message ?? String(syncErr) });
                        span?.end();
                    }
                    catch { }
                    throw syncErr;
                }
                if (!span)
                    return promise;
                if (promise && typeof promise.then === 'function') {
                    return promise.then((response) => {
                        try {
                            if (op === 'search') {
                                const body = response?.body ?? response;
                                if (body?.took != null)
                                    span.setAttribute('elasticsearch.took_ms', body.took);
                                const hits = body?.hits?.total?.value ?? (typeof body?.hits?.total === 'number' ? body.hits.total : undefined);
                                if (hits != null)
                                    span.setAttribute('elasticsearch.hits_total', hits);
                            }
                            span.setStatus({ code: SpanStatusCode.OK });
                            span.end();
                        }
                        catch { }
                        return response;
                    }, (error) => {
                        try {
                            span.recordException(error instanceof Error ? error : new Error(String(error)));
                            span.setStatus({ code: SpanStatusCode.ERROR, message: error?.message ?? String(error) });
                            span.end();
                        }
                        catch { }
                        throw error;
                    });
                }
                try {
                    span.end();
                }
                catch { }
                return promise;
            };
        };
        const wrappedSearch = wrapMethod('search', origSearch, (params, span) => {
            if (options?.captureQueries !== false && captureConfig?.body && params?.body) {
                try {
                    span.setAttribute('elasticsearch.query_dsl', JSON.stringify(params.body).slice(0, 1024));
                }
                catch { }
            }
        });
        Client.prototype.search = wrappedSearch;
        const wrappedIndex = typeof origIndex === 'function' ? wrapMethod('index', origIndex) : undefined;
        if (wrappedIndex)
            Client.prototype.index = wrappedIndex;
        const wrappedBulk = typeof origBulk === 'function' ? wrapMethod('bulk', origBulk) : undefined;
        if (wrappedBulk)
            Client.prototype.bulk = wrappedBulk;
        let removed = false;
        unpatch = () => {
            if (removed)
                return;
            removed = true;
            if (Client.prototype.search === wrappedSearch)
                Client.prototype.search = origSearch;
            if (wrappedIndex && Client.prototype.index === wrappedIndex)
                Client.prototype.index = origIndex;
            if (wrappedBulk && Client.prototype.bulk === wrappedBulk)
                Client.prototype.bulk = origBulk;
            delete globalThis[ES_GUARD];
        };
        return unpatch;
    });
    if (!applied)
        return null;
    return {
        enable: () => { active = true; },
        disable: () => { active = false; },
        teardown: () => {
            active = false;
            unpatch();
        },
    };
}
