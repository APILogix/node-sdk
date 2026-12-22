/** Native callback and promise DNS spans, excluding SDK transport/suppressed lookups. */
import dns from 'node:dns';
import { trace, SpanKind, SpanStatusCode, context } from '@opentelemetry/api';
import { isTracingSuppressed } from '@opentelemetry/core';
import { ConfigManager } from '../core/config-manager.js';
import { BACKEND_BASE_URL } from '../constants/defaults.js';
import { applyIdempotentPatch } from './safe-wrapper.js';
const DNS_GUARD = Symbol.for('pulse-sdk.patch.dns');
function internalHostname(hostname) {
    const host = String(hostname).toLowerCase().replace(/\.$/, '');
    const matches = (value) => {
        try {
            return Boolean(value && new URL(value).hostname.toLowerCase() === host);
        }
        catch {
            return false;
        }
    };
    if ([BACKEND_BASE_URL, process.env.SDK_BASE_URL, process.env.LYNKTRACE_ENDPOINT, process.env.LYNKTRACE_BASE_URL].some(matches))
        return true;
    const routes = ConfigManager.getCurrent()?.getConfigOrNull()?.transport.routes;
    return routes ? Object.values(routes).some(route => matches(route.url)) : false;
}
function finish(span, error, value, family) {
    try {
        if (error) {
            span.recordException(error instanceof Error ? error : new Error(String(error)));
            span.setStatus({ code: SpanStatusCode.ERROR, message: error?.message ?? String(error) });
        }
        else {
            const values = Array.isArray(value) ? value : [value];
            const addresses = values.slice(0, 100).map(item => typeof item === 'object' && item !== null
                ? item.address ?? item.exchange ?? '' : item).filter(item => item != null && item !== '');
            if (addresses.length)
                span.setAttribute('dns.address', addresses.map(item => String(item).slice(0, 256)).join(','));
            if (family != null)
                span.setAttribute('dns.family', Number(family));
            else if (Array.isArray(value)) {
                const families = [...new Set(value.map(item => item?.family).filter(item => typeof item === 'number'))];
                if (families.length)
                    span.setAttribute('dns.family', families);
            }
            span.setStatus({ code: SpanStatusCode.OK });
        }
        span.end();
    }
    catch { }
}
export function createDNSInstrumentation(enabled) {
    if (!enabled)
        return null;
    let active = true;
    let unpatch = () => { };
    const applied = applyIdempotentPatch(DNS_GUARD, () => {
        const unpatches = [];
        const bypass = (hostname) => !active || isTracingSuppressed(context.active()) || internalHostname(hostname);
        const start = (method, hostname) => trace.getTracer('@lynktrace/node-dns').startSpan(`dns.${method} ${hostname}`, {
            kind: SpanKind.CLIENT, attributes: { 'dns.hostname': hostname, 'dns.operation': method },
        });
        for (const method of ['lookup', 'resolve', 'resolve4', 'resolve6']) {
            const original = dns[method];
            const wrapped = function (hostname, ...args) {
                const callback = args[args.length - 1];
                if (bypass(hostname) || typeof callback !== 'function')
                    return original.apply(this, [hostname, ...args]);
                const span = start(method, hostname);
                const started = process.hrtime.bigint();
                args[args.length - 1] = function (...results) {
                    const [error, value, family] = results;
                    try {
                        span.setAttribute('dns.duration_ms', Number(process.hrtime.bigint() - started) / 1e6);
                    }
                    catch { }
                    finish(span, error, value, family);
                    return callback.apply(this, results);
                };
                try {
                    return original.apply(this, [hostname, ...args]);
                }
                catch (error) {
                    finish(span, error);
                    throw error;
                }
            };
            dns[method] = wrapped;
            unpatches.push(() => { if (dns[method] === wrapped)
                dns[method] = original; });
            const promises = dns.promises;
            const promiseOriginal = promises[method];
            if (typeof promiseOriginal === 'function') {
                const promiseWrapped = function (hostname, ...args) {
                    if (bypass(hostname))
                        return promiseOriginal.apply(this, [hostname, ...args]);
                    const span = start(method, hostname);
                    const started = process.hrtime.bigint();
                    try {
                        return Promise.resolve(promiseOriginal.apply(this, [hostname, ...args])).then(value => {
                            try {
                                span.setAttribute('dns.duration_ms', Number(process.hrtime.bigint() - started) / 1e6);
                            }
                            catch { }
                            finish(span, null, value?.address ?? value, value?.family);
                            return value;
                        }, error => { finish(span, error); throw error; });
                    }
                    catch (error) {
                        finish(span, error);
                        throw error;
                    }
                };
                promises[method] = promiseWrapped;
                unpatches.push(() => { if (promises[method] === promiseWrapped)
                    promises[method] = promiseOriginal; });
            }
        }
        let removed = false;
        unpatch = () => {
            if (removed)
                return;
            removed = true;
            for (const restore of unpatches)
                restore();
            delete globalThis[DNS_GUARD];
        };
        return unpatch;
    });
    if (!applied)
        return null;
    return { enable: () => { active = true; }, disable: () => { active = false; }, teardown: () => { active = false; unpatch(); } };
}
