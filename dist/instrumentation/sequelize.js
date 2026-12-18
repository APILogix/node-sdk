/**
 * Sequelize Instrumentation — auto-instrumentation for Sequelize ORM.
 */
import { trace, SpanKind, SpanStatusCode } from '@opentelemetry/api';
import { resolveModuleSafe, applyIdempotentPatch, sanitizeQueryStatement } from './safe-wrapper.js';
const SEQUELIZE_GUARD = Symbol.for('pulse-sdk.patch.sequelize');
export function createSequelizeInstrumentation(enabled) {
    if (!enabled)
        return null;
    const seqModule = resolveModuleSafe('sequelize');
    if (!seqModule)
        return null;
    const Sequelize = seqModule.Sequelize ?? seqModule.default?.Sequelize;
    if (!Sequelize || !Sequelize.prototype || typeof Sequelize.prototype.query !== 'function') {
        return null;
    }
    const origQuery = Sequelize.prototype.query;
    let active = true;
    let unpatch = () => { };
    const applied = applyIdempotentPatch(SEQUELIZE_GUARD, () => {
        const wrapped = function pulseSequelizeQuery(...args) {
            if (!active)
                return origQuery.apply(this, args);
            let span;
            try {
                const sql = args[0];
                const tracer = trace.getTracer('@lynktrace/node-sequelize');
                const rawSql = typeof sql === 'string' ? sql : sql?.query ?? '';
                const statement = sanitizeQueryStatement(rawSql, 2048);
                span = tracer.startSpan('sequelize.query', {
                    kind: SpanKind.CLIENT,
                    attributes: {
                        'db.system': 'sequelize',
                        'db.statement': statement,
                        'db.sequelize.dialect': this?.getDialect?.() ?? 'unknown',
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
        Sequelize.prototype.query = wrapped;
        let removed = false;
        unpatch = () => {
            if (removed)
                return;
            removed = true;
            if (Sequelize.prototype.query === wrapped)
                Sequelize.prototype.query = origQuery;
            delete globalThis[SEQUELIZE_GUARD];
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
