/**
 * Apache Cassandra / ScyllaDB Instrumentation — auto-instrumentation for
 * the official DataStax cassandra-driver.
 *
 * Captures:
 * - CQL execution timing (client.execute)
 * - CQL batch operations (client.batch)
 * - Sanitized CQL statement
 * - Target keyspace and consistency level
 * - Coordinator node IP and rows returned
 */
import { trace, SpanKind, SpanStatusCode } from '@opentelemetry/api';
import { resolveModuleSafe, applyIdempotentPatch, sanitizeQueryStatement } from './safe-wrapper.js';
const CASSANDRA_GUARD = Symbol.for('pulse-sdk.patch.cassandra');
export function createCassandraInstrumentation(enabled, options, _captureConfig) {
    if (!enabled)
        return null;
    const cassandraModule = resolveModuleSafe('cassandra-driver');
    if (!cassandraModule)
        return null;
    const Client = cassandraModule.Client ?? cassandraModule.default?.Client;
    if (!Client || !Client.prototype || typeof Client.prototype.execute !== 'function') {
        return null;
    }
    const origExecute = Client.prototype.execute;
    const origBatch = Client.prototype.batch;
    let active = true;
    let unpatch = () => { };
    const applied = applyIdempotentPatch(CASSANDRA_GUARD, () => {
        const wrappedExecute = function pulseCassandraExecute(...allArgs) {
            if (!active) {
                return origExecute.apply(this, allArgs);
            }
            const [query, params, execOptions, callback] = allArgs;
            let span;
            try {
                const tracer = trace.getTracer('@lynktrace/node-cassandra');
                const keyspace = this?.keyspace ?? execOptions?.keyspace ?? 'system';
                const statement = sanitizeQueryStatement(query, 2048);
                span = tracer.startSpan('cassandra.execute', {
                    kind: SpanKind.CLIENT,
                    attributes: {
                        'db.system': 'cassandra',
                        'db.cassandra.keyspace': keyspace,
                        ...(options?.captureQueries !== false ? { 'db.statement': statement } : {}),
                        ...(execOptions?.consistency != null ? { 'db.cassandra.consistency_level': String(execOptions.consistency) } : {}),
                    },
                });
            }
            catch { }
            // Normalize callback vs promise
            const actualCallback = typeof execOptions === 'function' ? execOptions : callback;
            if (typeof actualCallback === 'function') {
                const wrappedCb = function (...cbArgs) {
                    const [err, result] = cbArgs;
                    try {
                        if (err) {
                            span?.recordException(err instanceof Error ? err : new Error(String(err)));
                            span?.setStatus({ code: SpanStatusCode.ERROR, message: err?.message ?? String(err) });
                        }
                        else {
                            if (result?.info?.queriedHost) {
                                span?.setAttribute('db.cassandra.coordinator.ip', String(result.info.queriedHost));
                            }
                            if (result?.rowLength != null) {
                                span?.setAttribute('db.cassandra.rows_count', result.rowLength);
                            }
                            span?.setStatus({ code: SpanStatusCode.OK });
                        }
                        span?.end();
                    }
                    catch { }
                    return actualCallback.apply(this, cbArgs);
                };
                const cbArgs = [...allArgs];
                if (typeof execOptions === 'function')
                    cbArgs[2] = wrappedCb;
                else
                    cbArgs[3] = wrappedCb;
                try {
                    return origExecute.apply(this, cbArgs);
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
            // Promise form
            let promise;
            try {
                promise = origExecute.apply(this, allArgs);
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
                return promise.then((result) => {
                    try {
                        if (result?.info?.queriedHost) {
                            span.setAttribute('db.cassandra.coordinator.ip', String(result.info.queriedHost));
                        }
                        if (result?.rowLength != null) {
                            span.setAttribute('db.cassandra.rows_count', result.rowLength);
                        }
                        span.setStatus({ code: SpanStatusCode.OK });
                        span.end();
                    }
                    catch { }
                    return result;
                }, (err) => {
                    try {
                        span.recordException(err instanceof Error ? err : new Error(String(err)));
                        span.setStatus({ code: SpanStatusCode.ERROR, message: err?.message ?? String(err) });
                        span.end();
                    }
                    catch { }
                    throw err;
                });
            }
            try {
                span.end();
            }
            catch { }
            return promise;
        };
        Client.prototype.execute = wrappedExecute;
        let wrappedBatch;
        if (typeof origBatch === 'function') {
            wrappedBatch = function pulseCassandraBatch(...allArgs) {
                if (!active) {
                    return origBatch.apply(this, allArgs);
                }
                const [queries, batchOptions, callback] = allArgs;
                let span;
                try {
                    const tracer = trace.getTracer('@lynktrace/node-cassandra');
                    span = tracer.startSpan('cassandra.batch', {
                        kind: SpanKind.CLIENT,
                        attributes: {
                            'db.system': 'cassandra',
                            'db.cassandra.keyspace': this?.keyspace ?? 'system',
                            'db.cassandra.batch_size': Array.isArray(queries) ? queries.length : 0,
                        },
                    });
                }
                catch { }
                const actualCallback = typeof batchOptions === 'function' ? batchOptions : callback;
                if (typeof actualCallback === 'function') {
                    const wrappedCb = function (...cbArgs) {
                        const [err] = cbArgs;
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
                        return actualCallback.apply(this, cbArgs);
                    };
                    const cbArgs = [...allArgs];
                    if (typeof batchOptions === 'function')
                        cbArgs[1] = wrappedCb;
                    else
                        cbArgs[2] = wrappedCb;
                    try {
                        return origBatch.apply(this, cbArgs);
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
                    promise = origBatch.apply(this, allArgs);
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
                    return promise.then((res) => {
                        try {
                            span.setStatus({ code: SpanStatusCode.OK });
                            span.end();
                        }
                        catch { }
                        return res;
                    }, (err) => {
                        try {
                            span.recordException(err instanceof Error ? err : new Error(String(err)));
                            span.setStatus({ code: SpanStatusCode.ERROR, message: err?.message ?? String(err) });
                            span.end();
                        }
                        catch { }
                        throw err;
                    });
                }
                try {
                    span.end();
                }
                catch { }
                return promise;
            };
            Client.prototype.batch = wrappedBatch;
        }
        let removed = false;
        unpatch = () => {
            if (removed)
                return;
            removed = true;
            if (Client.prototype.execute === wrappedExecute)
                Client.prototype.execute = origExecute;
            if (wrappedBatch && typeof origBatch === 'function' && Client.prototype.batch === wrappedBatch) {
                Client.prototype.batch = origBatch;
            }
            delete globalThis[CASSANDRA_GUARD];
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
