/** gRPC client/server spans for unary and all three streaming modes. */
import { errorMonitor } from 'node:events';
import { trace, SpanKind, SpanStatusCode, propagation, context, ROOT_CONTEXT } from '@opentelemetry/api';
import { resolveModuleSafe, applyIdempotentPatch } from './safe-wrapper.js';
const GRPC_GUARD = Symbol.for('pulse-sdk.patch.grpc');
function attributes(path) {
    const [service = 'unknown', method = 'unknown'] = String(path).split('/').filter(Boolean);
    return { 'rpc.system': 'grpc', 'rpc.service': service, 'rpc.method': method };
}
function completion(span) {
    let ended = false;
    return (error, code = error?.code ?? (error ? 2 : 0)) => {
        if (ended)
            return;
        ended = true;
        try {
            const numericCode = typeof code === 'number' || typeof code === 'string' ? Number(code) : (error ? 2 : 0);
            if (Number.isFinite(numericCode))
                span.setAttribute('rpc.grpc.status_code', numericCode);
            if (error || numericCode !== 0) {
                if (error)
                    span.recordException(error instanceof Error ? error : new Error(String(error)));
                span.setStatus({ code: SpanStatusCode.ERROR, ...(error?.message ? { message: String(error.message) } : {}) });
            }
            else
                span.setStatus({ code: SpanStatusCode.OK });
            span.end();
        }
        catch { }
    };
}
export function createGrpcInstrumentation(enabled) {
    if (!enabled)
        return null;
    const module = resolveModuleSafe('@grpc/grpc-js');
    const Client = module?.Client ?? module?.default?.Client;
    const Server = module?.Server ?? module?.default?.Server;
    const Metadata = module?.Metadata ?? module?.default?.Metadata;
    if (!Client?.prototype || typeof Metadata !== 'function')
        return null;
    let active = true;
    let unpatch = () => { };
    const applied = applyIdempotentPatch(GRPC_GUARD, () => {
        const restores = [];
        for (const method of ['makeUnaryRequest', 'makeClientStreamRequest', 'makeServerStreamRequest', 'makeBidiStreamRequest']) {
            const original = Client.prototype[method];
            if (typeof original !== 'function')
                continue;
            const metadataIndex = method === 'makeUnaryRequest' || method === 'makeServerStreamRequest' ? 4 : 3;
            const hasCallback = method === 'makeUnaryRequest' || method === 'makeClientStreamRequest';
            const wrapped = function (...args) {
                if (!active)
                    return original.apply(this, args);
                const optional = args.slice(metadataIndex);
                const callback = hasCallback ? optional.find(value => typeof value === 'function') : undefined;
                if (hasCallback && !callback)
                    return original.apply(this, args);
                const suppliedMetadata = optional[0] instanceof Metadata ? optional.shift() : null;
                const metadata = suppliedMetadata?.clone?.() ?? suppliedMetadata ?? new Metadata();
                const options = optional.find(value => value != null && typeof value === 'object') ?? {};
                const parent = context.active();
                let span;
                let finish = (_error, _code) => { };
                try {
                    span = trace.getTracer('@lynktrace/node-grpc').startSpan(`grpc.${String(args[0]).replace(/^\//, '')}`, { kind: SpanKind.CLIENT, attributes: attributes(args[0]) });
                    finish = completion(span);
                    propagation.inject(trace.setSpan(parent, span), metadata, { set: (carrier, key, value) => carrier.set(key, String(value)) });
                }
                catch { }
                if (!span)
                    return original.apply(this, args);
                const normalized = [...args.slice(0, metadataIndex), metadata, options];
                if (callback)
                    normalized.push(function (error, ...values) {
                        finish(error);
                        return context.with(parent, () => callback.apply(this, [error, ...values]));
                    });
                try {
                    const call = context.with(trace.setSpan(parent, span), () => original.apply(this, normalized));
                    if (typeof call?.once === 'function') {
                        call.once('status', (status) => finish(status?.code ? new Error(status.details ?? 'gRPC request failed') : undefined, status?.code ?? 0));
                        call.once(errorMonitor, (error) => finish(error));
                        // Do not install an error listener: that changes EventEmitter's host error behavior.
                    }
                    return call;
                }
                catch (error) {
                    finish(error);
                    throw error;
                }
            };
            Client.prototype[method] = wrapped;
            restores.push(() => { if (Client.prototype[method] === wrapped)
                Client.prototype[method] = original; });
        }
        if (typeof Server?.prototype?.addService === 'function') {
            const original = Server.prototype.addService;
            const wrapped = function (...serviceArgs) {
                const [service, implementation] = serviceArgs;
                if (!active || !service || !implementation)
                    return original.apply(this, serviceArgs);
                const handlers = Object.create(implementation);
                for (const [name, definition] of Object.entries(service)) {
                    const key = typeof implementation[name] === 'function' ? name : definition.originalName;
                    const handler = implementation[key];
                    if (typeof handler !== 'function')
                        continue;
                    Object.defineProperty(handlers, key, { configurable: true, enumerable: true, value: function (...handlerArgs) {
                            const [call, callback] = handlerArgs;
                            if (!active)
                                return handler.apply(this === handlers ? implementation : this, handlerArgs);
                            let extracted = ROOT_CONTEXT;
                            let span;
                            let finish = (_error, _code) => { };
                            try {
                                extracted = propagation.extract(ROOT_CONTEXT, call?.metadata, {
                                    keys: carrier => carrier?.getMap ? Object.keys(carrier.getMap()) : [],
                                    get: (carrier, key) => { const value = carrier?.get?.(key)?.[0]; return Buffer.isBuffer(value) ? value.toString('utf8') : value; },
                                });
                                const path = definition.path ?? `/${name}`;
                                span = trace.getTracer('@lynktrace/node-grpc').startSpan(`grpc.${String(path).replace(/^\//, '')}`, { kind: SpanKind.SERVER, attributes: attributes(path) }, extracted);
                                finish = completion(span);
                            }
                            catch { }
                            if (!span)
                                return handler.apply(this === handlers ? implementation : this, handlerArgs);
                            const invoke = [...handlerArgs];
                            if (typeof callback === 'function')
                                invoke[1] = function (error, ...values) {
                                    finish(error);
                                    return callback.apply(this, [error, ...values]);
                                };
                            if (typeof call?.once === 'function') {
                                call.once('cancelled', () => finish(new Error('gRPC call cancelled'), 1));
                                call.once(errorMonitor, (error) => finish(error));
                                if (definition.responseStream) {
                                    call.once('finish', () => finish());
                                    call.once('close', () => finish(call.cancelled ? new Error('gRPC call cancelled') : undefined, call.cancelled ? 1 : 0));
                                }
                            }
                            try {
                                return context.with(trace.setSpan(extracted, span), () => handler.apply(this === handlers ? implementation : this, invoke));
                            }
                            catch (error) {
                                finish(error);
                                throw error;
                            }
                        } });
                }
                return original.apply(this, [service, handlers, ...serviceArgs.slice(2)]);
            };
            Server.prototype.addService = wrapped;
            restores.push(() => { if (Server.prototype.addService === wrapped)
                Server.prototype.addService = original; });
        }
        let removed = false;
        unpatch = () => {
            if (removed)
                return;
            removed = true;
            for (const restore of restores)
                restore();
            delete globalThis[GRPC_GUARD];
        };
        return unpatch;
    });
    if (!applied)
        return null;
    return { enable: () => { active = true; }, disable: () => { active = false; }, teardown: () => { active = false; unpatch(); } };
}
