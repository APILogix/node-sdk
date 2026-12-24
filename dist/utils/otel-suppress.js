import { createRequire } from 'node:module';
import { context as otelContext } from '@opentelemetry/api';
import { client } from '../core/client.js';
let cachedSuppressTracing = null;
function getSuppressTracing() {
    if (client.options?.mode === 'light')
        return null;
    if (cachedSuppressTracing)
        return cachedSuppressTracing;
    try {
        const req = createRequire(import.meta.url);
        const core = req('@opentelemetry/core');
        cachedSuppressTracing = core.suppressTracing;
    }
    catch {
        return null;
    }
    return cachedSuppressTracing;
}
/** Run `fn` with OpenTelemetry tracing suppressed outside light mode. */
export function withTracingSuppressed(fn) {
    const suppress = getSuppressTracing();
    if (!suppress)
        return fn();
    return otelContext.with(suppress(otelContext.active()), fn);
}
