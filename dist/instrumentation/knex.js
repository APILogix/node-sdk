/**
 * Knex.js Instrumentation — auto-instrumentation for Knex query builder.
 */
import { trace, SpanKind, SpanStatusCode } from '@opentelemetry/api';
import { resolveModuleSafe, applyIdempotentPatch, sanitizeQueryStatement } from './safe-wrapper.js';
const KNEX_GUARD = Symbol.for('pulse-sdk.patch.knex');
export function createKnexInstrumentation(enabled) {
    if (!enabled)
        return null;
    const knexModule = resolveModuleSafe('knex');
    if (!knexModule)
        return null;
    const Client = knexModule.Client ?? knexModule.default?.Client;
    if (!Client || !Client.prototype || typeof Client.prototype.query !== 'function') {
        return null;
    }
    const origQuery = Client.prototype.query;
    let active = true;
    let unpatch = () => { };
    const applied = applyIdempotentPatch(KNEX_GUARD, () => {
        const wrapped = function pulseKnexQuery(...args) {
            const obj = args[1];
            if (!active || !obj)
                return origQuery.apply(this, args);
            let span;
            try {
                const tracer = trace.getTracer('@lynktrace/node-knex');
                const rawSql = typeof obj === 'string' ? obj : obj?.sql ?? '';
                const statement = sanitizeQueryStatement(rawSql, 2048);
                span = tracer.startSpan('knex.query', {
                    kind: SpanKind.CLIENT,
                    attributes: {
                        'db.system': 'knex',
                        'db.statement': statement,
                        'db.knex.dialect': this?.dialect ?? 'unknown',
                    },
                });
            }
            catch { }
            let promise;
            try {
                promise = origQuery.apply(this, args);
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
        Client.prototype.query = wrapped;
        let removed = false;
        unpatch = () => {
            if (removed)
                return;
            removed = true;
            if (Client.prototype.query === wrapped)
                Client.prototype.query = origQuery;
            delete globalThis[KNEX_GUARD];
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
