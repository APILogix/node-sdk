/**
 * Apache Kafka Instrumentation — auto-instrumentation for kafkajs.
 *
 * Implements:
 * - Producer send interception with W3C tracecontext header injection
 * - Consumer batch/message interception with trace context propagation
 * - Configurable batch-level vs message-level span granularity
 * - Message key & partition metadata capture
 */
import { trace, SpanKind, SpanStatusCode, propagation, context, ROOT_CONTEXT, isSpanContextValid } from '@opentelemetry/api';
import { resolveModuleSafe, applyIdempotentPatch } from './safe-wrapper.js';
const KAFKA_GUARD = Symbol.for('pulse-sdk.patch.kafka');
export function createKafkaInstrumentation(enabled, options, _captureConfig) {
    if (!enabled)
        return null;
    const kafkaModule = resolveModuleSafe('kafkajs');
    if (!kafkaModule)
        return null;
    const Kafka = kafkaModule.Kafka ?? kafkaModule.default?.Kafka;
    if (!Kafka || !Kafka.prototype)
        return null;
    let active = true;
    let unpatch = () => { };
    const applied = applyIdempotentPatch(KAFKA_GUARD, () => {
        const unpatches = [];
        // Hook producer creation via Kafka.prototype.producer
        const origProducer = Kafka.prototype.producer;
        if (typeof origProducer === 'function') {
            Kafka.prototype.producer = function pulseKafkaProducer(...prodArgs) {
                const producer = origProducer.apply(this, prodArgs);
                if (!producer || typeof producer.send !== 'function')
                    return producer;
                const origSend = producer.send;
                producer.send = function pulseKafkaSend(record, ...sendArgs) {
                    if (!active || !record)
                        return origSend.apply(this, [record, ...sendArgs]);
                    const tracer = trace.getTracer('@lynktrace/node-kafka');
                    const topic = record.topic ?? 'unknown';
                    const messages = Array.isArray(record.messages) ? record.messages : [];
                    const span = tracer.startSpan(`kafka.produce ${topic}`, {
                        kind: SpanKind.PRODUCER,
                        attributes: {
                            'messaging.system': 'kafka',
                            'messaging.destination': topic,
                            'messaging.operation': 'send',
                            'messaging.kafka.message_count': messages.length,
                        },
                    });
                    // Inject W3C traceparent into message headers (fail-open on frozen/null objects)
                    const activeContext = trace.setSpan(context.active(), span);
                    try {
                        for (const msg of messages) {
                            if (!msg || typeof msg !== 'object')
                                continue;
                            if (!msg.headers && !Object.isFrozen(msg))
                                msg.headers = {};
                            if (msg.headers && typeof msg.headers === 'object' && !Object.isFrozen(msg.headers)) {
                                propagation.inject(activeContext, msg.headers, {
                                    set: (carrier, key, value) => {
                                        try {
                                            if (!Object.isFrozen(carrier))
                                                carrier[key] = Buffer.from(String(value));
                                        }
                                        catch { }
                                    },
                                });
                            }
                            if (options?.captureMessageKey && msg.key) {
                                try {
                                    span.setAttribute('messaging.kafka.message_key', String(msg.key).slice(0, 256));
                                }
                                catch { }
                            }
                        }
                    }
                    catch { }
                    let promise;
                    try {
                        promise = origSend.apply(this, [record, ...sendArgs]);
                    }
                    catch (syncErr) {
                        try {
                            span.recordException(syncErr instanceof Error ? syncErr : new Error(String(syncErr)));
                            span.setStatus({ code: SpanStatusCode.ERROR, message: syncErr?.message ?? String(syncErr) });
                            span.end();
                        }
                        catch { }
                        throw syncErr;
                    }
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
                    span.end();
                    return promise;
                };
                return producer;
            };
            unpatches.push(() => {
                Kafka.prototype.producer = origProducer;
            });
        }
        // Hook consumer creation via Kafka.prototype.consumer
        const origConsumer = Kafka.prototype.consumer;
        if (typeof origConsumer === 'function') {
            Kafka.prototype.consumer = function pulseKafkaConsumer(...consArgs) {
                const consumer = origConsumer.apply(this, consArgs);
                if (!consumer || typeof consumer.run !== 'function')
                    return consumer;
                const origRun = consumer.run;
                consumer.run = function pulseKafkaRun(config, ...runArgs) {
                    if (!active || !config || typeof config !== 'object')
                        return origRun.apply(this, [config, ...runArgs]);
                    const nextConfig = Object.isFrozen(config) ? { ...config } : config;
                    const tracer = trace.getTracer('@lynktrace/node-kafka');
                    // Intercept eachBatch
                    if (typeof nextConfig.eachBatch === 'function') {
                        const origEachBatch = nextConfig.eachBatch;
                        nextConfig.eachBatch = async function pulseEachBatch(payload) {
                            if (!active || options?.emitConsumerBatchSpans === false)
                                return origEachBatch.apply(this, [payload]);
                            const topic = payload?.batch?.topic ?? 'unknown';
                            const partition = payload?.batch?.partition;
                            // A batch may contain messages from unrelated traces. Link every
                            // distinct source instead of choosing the first message as parent.
                            const links = [];
                            const seen = new Set();
                            for (const message of payload?.batch?.messages ?? []) {
                                if (!message?.headers)
                                    continue;
                                const extracted = propagation.extract(ROOT_CONTEXT, message.headers, {
                                    get: (carrier, key) => {
                                        const val = carrier[key];
                                        return Buffer.isBuffer(val) ? val.toString('utf8') : typeof val === 'string' ? val : undefined;
                                    },
                                    keys: (carrier) => Object.keys(carrier),
                                });
                                const parent = trace.getSpanContext(extracted);
                                if (!parent || !isSpanContextValid(parent))
                                    continue;
                                const key = `${parent.traceId}:${parent.spanId}`;
                                if (!seen.has(key)) {
                                    seen.add(key);
                                    links.push({ context: parent });
                                    if (links.length === 1000)
                                        break;
                                }
                            }
                            const extractedContext = ROOT_CONTEXT;
                            const span = tracer.startSpan(`kafka.consume ${topic}`, {
                                kind: SpanKind.CONSUMER,
                                links,
                                attributes: {
                                    'messaging.system': 'kafka',
                                    'messaging.destination': topic,
                                    'messaging.operation': 'receive',
                                    ...(partition != null ? { 'messaging.kafka.partition': Number(partition) } : {}),
                                    'messaging.kafka.batch_size': payload?.batch?.messages?.length ?? 0,
                                },
                            }, extractedContext);
                            try {
                                const res = await context.with(trace.setSpan(extractedContext, span), () => origEachBatch.apply(this, [payload]));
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
                    }
                    // Intercept eachMessage
                    if (typeof nextConfig.eachMessage === 'function') {
                        const origEachMessage = nextConfig.eachMessage;
                        nextConfig.eachMessage = async function pulseEachMessage(payload) {
                            if (!active)
                                return origEachMessage.apply(this, [payload]);
                            const topic = payload?.topic ?? 'unknown';
                            const partition = payload?.partition;
                            const message = payload?.message;
                            let extractedContext = context.active();
                            if (message?.headers) {
                                extractedContext = propagation.extract(extractedContext, message.headers, {
                                    get: (carrier, key) => {
                                        const val = carrier[key];
                                        return Buffer.isBuffer(val) ? val.toString('utf8') : typeof val === 'string' ? val : undefined;
                                    },
                                    keys: (carrier) => Object.keys(carrier),
                                });
                            }
                            const span = tracer.startSpan(`kafka.consume ${topic}`, {
                                kind: SpanKind.CONSUMER,
                                attributes: {
                                    'messaging.system': 'kafka',
                                    'messaging.destination': topic,
                                    'messaging.operation': 'receive',
                                    ...(partition != null ? { 'messaging.kafka.partition': Number(partition) } : {}),
                                    ...(message?.offset != null ? { 'messaging.kafka.offset': String(message.offset) } : {}),
                                },
                            }, extractedContext);
                            try {
                                const res = await context.with(trace.setSpan(extractedContext, span), () => origEachMessage.apply(this, [payload]));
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
                    }
                    return origRun.apply(this, [nextConfig, ...runArgs]);
                };
                return consumer;
            };
            unpatches.push(() => {
                Kafka.prototype.consumer = origConsumer;
            });
        }
        let removed = false;
        unpatch = () => {
            if (removed)
                return;
            removed = true;
            for (const fn of unpatches)
                fn();
            delete globalThis[KAFKA_GUARD];
        };
        return unpatch;
    });
    if (!applied)
        return null;
    return {
        enable: () => { active = true; },
        disable: () => { active = false; },
        teardown: () => { active = false; unpatch(); },
    };
}
