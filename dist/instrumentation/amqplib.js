/**
 * RabbitMQ / AMQP Instrumentation — auto-instrumentation for amqplib.
 *
 * Implements:
 * - Channel.publish & Channel.sendToQueue context injection
 * - Channel.consume context extraction
 * - Memory-safe binary buffer handling (zero stringification of raw payloads)
 */
import { trace, SpanKind, SpanStatusCode, propagation, context } from '@opentelemetry/api';
import { resolveModuleSafe, applyIdempotentPatch } from './safe-wrapper.js';
const AMQPLIB_GUARD = Symbol.for('pulse-sdk.patch.amqplib');
export function createAMQPInstrumentation(enabled, _options, _captureConfig) {
    if (!enabled)
        return null;
    const amqpModule = resolveModuleSafe('amqplib');
    if (!amqpModule)
        return null;
    let active = true;
    applyIdempotentPatch(AMQPLIB_GUARD, () => {
        // Intercept connect / createChannel
        const origConnect = amqpModule.connect;
        if (typeof origConnect !== 'function')
            return () => { };
        amqpModule.connect = async function pulseAmqpConnect(...args) {
            const conn = await origConnect.apply(this, args);
            if (!conn)
                return conn;
            const origCreateChannel = conn.createChannel;
            if (typeof origCreateChannel === 'function') {
                conn.createChannel = async function pulseCreateChannel(...chArgs) {
                    const ch = await origCreateChannel.apply(this, chArgs);
                    if (!ch)
                        return ch;
                    // 1. Hook publish
                    const origPublish = ch.publish;
                    if (typeof origPublish === 'function') {
                        ch.publish = function pulsePublish(exchange, routingKey, content, options, ...rest) {
                            if (!active)
                                return origPublish.apply(this, [exchange, routingKey, content, options, ...rest]);
                            let span;
                            let nextOptions = options;
                            try {
                                const tracer = trace.getTracer('@lynktrace/node-amqplib');
                                span = tracer.startSpan(`amqp.publish ${exchange || 'default'}`, {
                                    kind: SpanKind.PRODUCER,
                                    attributes: {
                                        'messaging.system': 'rabbitmq',
                                        'messaging.destination': exchange || 'default',
                                        'messaging.rabbitmq.routing_key': routingKey,
                                        'messaging.message_payload_size_bytes': Buffer.isBuffer(content) ? content.length : 0,
                                    },
                                });
                                const baseOpts = (options && typeof options === 'object') ? options : {};
                                const headers = (baseOpts.headers && typeof baseOpts.headers === 'object' && !Object.isFrozen(baseOpts.headers))
                                    ? baseOpts.headers
                                    : { ...(baseOpts.headers ?? {}) };
                                propagation.inject(trace.setSpan(context.active(), span), headers);
                                nextOptions = Object.isFrozen(baseOpts) ? { ...baseOpts, headers } : (baseOpts.headers = headers, baseOpts);
                            }
                            catch { }
                            if (!span)
                                return origPublish.apply(this, [exchange, routingKey, content, options, ...rest]);
                            try {
                                const res = origPublish.apply(this, [exchange, routingKey, content, nextOptions, ...rest]);
                                try {
                                    span.setStatus({ code: SpanStatusCode.OK });
                                    span.end();
                                }
                                catch { }
                                return res;
                            }
                            catch (err) {
                                try {
                                    span.recordException(err instanceof Error ? err : new Error(String(err)));
                                    span.setStatus({ code: SpanStatusCode.ERROR, message: err?.message ?? String(err) });
                                    span.end();
                                }
                                catch { }
                                throw err;
                            }
                        };
                    }
                    // 2. Hook sendToQueue
                    const origSendToQueue = ch.sendToQueue;
                    if (typeof origSendToQueue === 'function') {
                        ch.sendToQueue = function pulseSendToQueue(queue, content, options, ...rest) {
                            if (!active)
                                return origSendToQueue.apply(this, [queue, content, options, ...rest]);
                            let span;
                            let nextOptions = options;
                            try {
                                const tracer = trace.getTracer('@lynktrace/node-amqplib');
                                span = tracer.startSpan(`amqp.send ${queue}`, {
                                    kind: SpanKind.PRODUCER,
                                    attributes: {
                                        'messaging.system': 'rabbitmq',
                                        'messaging.destination': queue,
                                        'messaging.message_payload_size_bytes': Buffer.isBuffer(content) ? content.length : 0,
                                    },
                                });
                                const baseOpts = (options && typeof options === 'object') ? options : {};
                                const headers = (baseOpts.headers && typeof baseOpts.headers === 'object' && !Object.isFrozen(baseOpts.headers))
                                    ? baseOpts.headers
                                    : { ...(baseOpts.headers ?? {}) };
                                propagation.inject(trace.setSpan(context.active(), span), headers);
                                nextOptions = Object.isFrozen(baseOpts) ? { ...baseOpts, headers } : (baseOpts.headers = headers, baseOpts);
                            }
                            catch { }
                            if (!span)
                                return origSendToQueue.apply(this, [queue, content, options, ...rest]);
                            try {
                                const res = origSendToQueue.apply(this, [queue, content, nextOptions, ...rest]);
                                try {
                                    span.setStatus({ code: SpanStatusCode.OK });
                                    span.end();
                                }
                                catch { }
                                return res;
                            }
                            catch (err) {
                                try {
                                    span.recordException(err instanceof Error ? err : new Error(String(err)));
                                    span.setStatus({ code: SpanStatusCode.ERROR, message: err?.message ?? String(err) });
                                    span.end();
                                }
                                catch { }
                                throw err;
                            }
                        };
                    }
                    // 3. Hook consume
                    const origConsume = ch.consume;
                    if (typeof origConsume === 'function') {
                        ch.consume = function pulseConsume(queue, onMessage, options) {
                            if (!active || typeof onMessage !== 'function') {
                                return origConsume.call(this, queue, onMessage, options);
                            }
                            const wrappedOnMessage = function pulseOnMessage(msg, ...msgArgs) {
                                if (!msg)
                                    return onMessage.apply(this, [msg, ...msgArgs]);
                                let span;
                                let extractedContext = context.active();
                                try {
                                    const tracer = trace.getTracer('@lynktrace/node-amqplib');
                                    if (msg.properties?.headers) {
                                        extractedContext = propagation.extract(extractedContext, msg.properties.headers);
                                    }
                                    span = tracer.startSpan(`amqp.consume ${queue}`, {
                                        kind: SpanKind.CONSUMER,
                                        attributes: {
                                            'messaging.system': 'rabbitmq',
                                            'messaging.destination': queue,
                                            'messaging.message_payload_size_bytes': Buffer.isBuffer(msg.content) ? msg.content.length : 0,
                                        },
                                    }, extractedContext);
                                }
                                catch { }
                                if (!span)
                                    return onMessage.apply(this, [msg, ...msgArgs]);
                                try {
                                    const res = context.with(trace.setSpan(extractedContext, span), () => onMessage.apply(this, [msg, ...msgArgs]));
                                    if (res && typeof res.then === 'function') {
                                        return res.then((val) => {
                                            span.setStatus({ code: SpanStatusCode.OK });
                                            span.end();
                                            return val;
                                        }, (err) => {
                                            span.recordException(err instanceof Error ? err : new Error(String(err)));
                                            span.setStatus({ code: SpanStatusCode.ERROR, message: err?.message ?? String(err) });
                                            span.end();
                                            throw err;
                                        });
                                    }
                                    span.setStatus({ code: SpanStatusCode.OK });
                                    span.end();
                                    return res;
                                }
                                catch (err) {
                                    span.recordException(err instanceof Error ? err : new Error(String(err)));
                                    span.setStatus({ code: SpanStatusCode.ERROR, message: err?.message ?? String(err) });
                                    span.end();
                                    throw err;
                                }
                            };
                            return origConsume.call(this, queue, wrappedOnMessage, options);
                        };
                    }
                    return ch;
                };
            }
            return conn;
        };
        return () => {
            amqpModule.connect = origConnect;
        };
    });
    return {
        enable: () => { active = true; },
        disable: () => { active = false; },
        teardown: () => { active = false; },
    };
}
