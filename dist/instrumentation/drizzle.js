/**
 * Drizzle ORM Instrumentation — zero-overhead auto-instrumentation and logger
 * integration for Drizzle ORM.
 *
 * Provides:
 * - LynkTraceDrizzleLogger: Drop-in logger implementing Drizzle's Logger interface
 * - Auto-instrumentation wrapper for Drizzle database query executions
 */
import { trace, SpanKind, SpanStatusCode } from '@opentelemetry/api';
import { sanitizeQueryStatement } from './safe-wrapper.js';
/**
 * Drop-in logger for Drizzle ORM:
 * const db = drizzle(client, { logger: new LynkTraceDrizzleLogger() });
 */
export class LynkTraceDrizzleLogger {
    active = true;
    captureQueries;
    captureParams;
    constructor(options) {
        this.captureQueries = options?.captureQueries ?? true;
        this.captureParams = options?.captureParams ?? false;
    }
    enable() { this.active = true; }
    disable() { this.active = false; }
    logQuery(query, params) {
        if (!this.active)
            return;
        try {
            const tracer = trace.getTracer('lynktrace-drizzle');
            const span = tracer.startSpan('drizzle.query', {
                kind: SpanKind.CLIENT,
            });
            span.setAttribute('db.system', 'rdbms');
            span.setAttribute('db.orm', 'drizzle');
            if (this.captureQueries) {
                span.setAttribute('db.statement', sanitizeQueryStatement(query, 2048));
            }
            if (params && params.length > 0) {
                span.setAttribute('db.drizzle.param_count', params.length);
                if (this.captureParams) {
                    try {
                        span.setAttribute('db.drizzle.params', JSON.stringify(params).slice(0, 1024));
                    }
                    catch { }
                }
            }
            span.setStatus({ code: SpanStatusCode.OK });
            span.end();
        }
        catch { }
    }
}
export function createDrizzleInstrumentation(enabled, options, captureConfig) {
    if (!enabled)
        return null;
    const logger = new LynkTraceDrizzleLogger({
        captureQueries: options?.captureQueries ?? captureConfig?.body ?? false,
        captureParams: (options?.captureParams ?? false) && (captureConfig?.body ?? true),
    });
    if (options?.enabled === false)
        logger.disable();
    return {
        enable: () => logger.enable(),
        disable: () => logger.disable(),
        teardown: () => logger.disable(),
        logger,
    };
}
