/**
 * MikroORM Instrumentation — auto-instrumentation for MikroORM EntityManager.
 */
import { trace, SpanKind, SpanStatusCode } from '@opentelemetry/api';
import { resolveModuleSafe, applyIdempotentPatch } from './safe-wrapper.js';
const MIKROORM_GUARD = Symbol.for('pulse-sdk.patch.mikroorm');
export function createMikroORMInstrumentation(enabled) {
    if (!enabled)
        return null;
    const mikro = resolveModuleSafe('@mikro-orm/core');
    if (!mikro)
        return null;
    const EntityManager = mikro.EntityManager ?? mikro.default?.EntityManager;
    if (!EntityManager || !EntityManager.prototype)
        return null;
    let active = true;
    let unpatch = () => { };
    const applied = applyIdempotentPatch(MIKROORM_GUARD, () => {
        const origFlush = EntityManager.prototype.flush;
        let wrapped;
        if (typeof origFlush === 'function') {
            wrapped = function pulseMikroOrmFlush(...args) {
                if (!active)
                    return origFlush.apply(this, args);
                let span;
                try {
                    const tracer = trace.getTracer('@lynktrace/node-mikroorm');
                    span = tracer.startSpan('mikroorm.flush', {
                        kind: SpanKind.CLIENT,
                        attributes: {
                            'db.orm': 'mikro-orm',
                            'db.operation': 'flush',
                        },
                    });
                }
                catch { }
                let promise;
                try {
                    promise = origFlush.apply(this, args);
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
            EntityManager.prototype.flush = wrapped;
        }
        let removed = false;
        unpatch = () => {
            if (removed)
                return;
            removed = true;
            if (wrapped && EntityManager.prototype.flush === wrapped) {
                EntityManager.prototype.flush = origFlush;
            }
            delete globalThis[MIKROORM_GUARD];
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
