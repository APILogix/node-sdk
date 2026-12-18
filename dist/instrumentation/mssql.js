/**
 * Microsoft SQL Server Instrumentation — auto-instrumentation for
 * tedious and mssql drivers.
 *
 * Captures:
 * - T-SQL query execution timing
 * - Stored procedure and batch executions
 * - Target database name
 * - Sanitized T-SQL query statement
 */
import { trace, SpanKind, SpanStatusCode } from '@opentelemetry/api';
import { resolveModuleSafe, applyIdempotentPatch, sanitizeQueryStatement } from './safe-wrapper.js';
const MSSQL_GUARD = Symbol.for('pulse-sdk.patch.mssql');
export function createMSSQLInstrumentation(enabled, options, _captureConfig) {
    if (!enabled)
        return null;
    const tediousModule = resolveModuleSafe('tedious');
    const Connection = tediousModule?.Connection ?? tediousModule?.default?.Connection;
    if (!Connection || !Connection.prototype || typeof Connection.prototype.execSql !== 'function') {
        return null;
    }
    const origExecSql = Connection.prototype.execSql;
    let active = true;
    let unpatch = () => { };
    const applied = applyIdempotentPatch(MSSQL_GUARD, () => {
        const wrapped = function pulseTediousExecSql(request, ...args) {
            if (!active || !request)
                return origExecSql.apply(this, [request, ...args]);
            let span;
            try {
                const tracer = trace.getTracer('@lynktrace/node-mssql');
                const rawSql = request.sqlTextOrProcedure ?? '';
                const statement = sanitizeQueryStatement(rawSql, 2048);
                span = tracer.startSpan('mssql.query', {
                    kind: SpanKind.CLIENT,
                    attributes: {
                        'db.system': 'mssql',
                        ...(options?.captureQueries !== false ? { 'db.statement': statement } : {}),
                        'db.name': this?.config?.options?.database ?? 'master',
                    },
                });
                // Intercept request completion
                const origUserCallback = request.userCallback;
                if (!Object.isFrozen(request)) {
                    request.userCallback = function pulseTediousCallback(err, rowCount, rows, ...cbRest) {
                        try {
                            if (err) {
                                span.recordException(err instanceof Error ? err : new Error(String(err)));
                                span.setStatus({ code: SpanStatusCode.ERROR, message: err?.message ?? String(err) });
                            }
                            else {
                                if (rowCount != null) {
                                    span.setAttribute('db.mssql.rows_affected', rowCount);
                                }
                                span.setStatus({ code: SpanStatusCode.OK });
                            }
                            span.end();
                        }
                        catch { }
                        if (typeof origUserCallback === 'function') {
                            return origUserCallback.apply(this, [err, rowCount, rows, ...cbRest]);
                        }
                    };
                }
            }
            catch { }
            try {
                return origExecSql.apply(this, [request, ...args]);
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
        };
        Connection.prototype.execSql = wrapped;
        let removed = false;
        unpatch = () => {
            if (removed)
                return;
            removed = true;
            try {
                if (Connection.prototype.execSql === wrapped)
                    Connection.prototype.execSql = origExecSql;
            }
            catch { }
            delete globalThis[MSSQL_GUARD];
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
