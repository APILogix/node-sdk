"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);
var kafka_exports = {};
__export(kafka_exports, {
  createKafkaInstrumentation: () => createKafkaInstrumentation
});
module.exports = __toCommonJS(kafka_exports);
var import_api = require("@opentelemetry/api");
var import_safe_wrapper = require("./safe-wrapper.js");
const KAFKA_GUARD = /* @__PURE__ */ Symbol.for("pulse-sdk.patch.kafka");
function createKafkaInstrumentation(enabled, options, _captureConfig) {
  if (!enabled) return null;
  const kafkaModule = (0, import_safe_wrapper.resolveModuleSafe)("kafkajs");
  if (!kafkaModule) return null;
  const Kafka = kafkaModule.Kafka ?? kafkaModule.default?.Kafka;
  if (!Kafka || !Kafka.prototype) return null;
  let active = true;
  let unpatch = () => {
  };
  const applied = (0, import_safe_wrapper.applyIdempotentPatch)(KAFKA_GUARD, () => {
    const unpatches = [];
    const origProducer = Kafka.prototype.producer;
    if (typeof origProducer === "function") {
      Kafka.prototype.producer = function pulseKafkaProducer(...prodArgs) {
        const producer = origProducer.apply(this, prodArgs);
        if (!producer || typeof producer.send !== "function") return producer;
        const origSend = producer.send;
        producer.send = function pulseKafkaSend(record, ...sendArgs) {
          if (!active || !record) return origSend.apply(this, [record, ...sendArgs]);
          const tracer = import_api.trace.getTracer("@lynktrace/node-kafka");
          const topic = record.topic ?? "unknown";
          const messages = Array.isArray(record.messages) ? record.messages : [];
          const span = tracer.startSpan(`kafka.produce ${topic}`, {
            kind: import_api.SpanKind.PRODUCER,
            attributes: {
              "messaging.system": "kafka",
              "messaging.destination": topic,
              "messaging.operation": "send",
              "messaging.kafka.message_count": messages.length
            }
          });
          const activeContext = import_api.trace.setSpan(import_api.context.active(), span);
          try {
            for (const msg of messages) {
              if (!msg || typeof msg !== "object") continue;
              if (!msg.headers && !Object.isFrozen(msg)) msg.headers = {};
              if (msg.headers && typeof msg.headers === "object" && !Object.isFrozen(msg.headers)) {
                import_api.propagation.inject(activeContext, msg.headers, {
                  set: (carrier, key, value) => {
                    try {
                      if (!Object.isFrozen(carrier)) carrier[key] = Buffer.from(String(value));
                    } catch {
                    }
                  }
                });
              }
              if (options?.captureMessageKey && msg.key) {
                try {
                  span.setAttribute("messaging.kafka.message_key", String(msg.key).slice(0, 256));
                } catch {
                }
              }
            }
          } catch {
          }
          let promise;
          try {
            promise = origSend.apply(this, [record, ...sendArgs]);
          } catch (syncErr) {
            try {
              span.recordException(syncErr instanceof Error ? syncErr : new Error(String(syncErr)));
              span.setStatus({ code: import_api.SpanStatusCode.ERROR, message: syncErr?.message ?? String(syncErr) });
              span.end();
            } catch {
            }
            throw syncErr;
          }
          if (promise && typeof promise.then === "function") {
            return promise.then(
              (res) => {
                try {
                  span.setStatus({ code: import_api.SpanStatusCode.OK });
                  span.end();
                } catch {
                }
                return res;
              },
              (err) => {
                try {
                  span.recordException(err instanceof Error ? err : new Error(String(err)));
                  span.setStatus({ code: import_api.SpanStatusCode.ERROR, message: err?.message ?? String(err) });
                  span.end();
                } catch {
                }
                throw err;
              }
            );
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
    const origConsumer = Kafka.prototype.consumer;
    if (typeof origConsumer === "function") {
      Kafka.prototype.consumer = function pulseKafkaConsumer(...consArgs) {
        const consumer = origConsumer.apply(this, consArgs);
        if (!consumer || typeof consumer.run !== "function") return consumer;
        const origRun = consumer.run;
        consumer.run = function pulseKafkaRun(config, ...runArgs) {
          if (!active || !config || typeof config !== "object") return origRun.apply(this, [config, ...runArgs]);
          const nextConfig = Object.isFrozen(config) ? { ...config } : config;
          const tracer = import_api.trace.getTracer("@lynktrace/node-kafka");
          if (typeof nextConfig.eachBatch === "function") {
            const origEachBatch = nextConfig.eachBatch;
            nextConfig.eachBatch = async function pulseEachBatch(payload) {
              if (!active || options?.emitConsumerBatchSpans === false) return origEachBatch.apply(this, [payload]);
              const topic = payload?.batch?.topic ?? "unknown";
              const partition = payload?.batch?.partition;
              const links = [];
              const seen = /* @__PURE__ */ new Set();
              for (const message of payload?.batch?.messages ?? []) {
                if (!message?.headers) continue;
                const extracted = import_api.propagation.extract(import_api.ROOT_CONTEXT, message.headers, {
                  get: (carrier, key2) => {
                    const val = carrier[key2];
                    return Buffer.isBuffer(val) ? val.toString("utf8") : typeof val === "string" ? val : void 0;
                  },
                  keys: (carrier) => Object.keys(carrier)
                });
                const parent = import_api.trace.getSpanContext(extracted);
                if (!parent || !(0, import_api.isSpanContextValid)(parent)) continue;
                const key = `${parent.traceId}:${parent.spanId}`;
                if (!seen.has(key)) {
                  seen.add(key);
                  links.push({ context: parent });
                  if (links.length === 1e3) break;
                }
              }
              const extractedContext = import_api.ROOT_CONTEXT;
              const span = tracer.startSpan(
                `kafka.consume ${topic}`,
                {
                  kind: import_api.SpanKind.CONSUMER,
                  links,
                  attributes: {
                    "messaging.system": "kafka",
                    "messaging.destination": topic,
                    "messaging.operation": "receive",
                    ...partition != null ? { "messaging.kafka.partition": Number(partition) } : {},
                    "messaging.kafka.batch_size": payload?.batch?.messages?.length ?? 0
                  }
                },
                extractedContext
              );
              try {
                const res = await import_api.context.with(
                  import_api.trace.setSpan(extractedContext, span),
                  () => origEachBatch.apply(this, [payload])
                );
                span.setStatus({ code: import_api.SpanStatusCode.OK });
                span.end();
                return res;
              } catch (err) {
                span.recordException(err instanceof Error ? err : new Error(String(err)));
                span.setStatus({ code: import_api.SpanStatusCode.ERROR, message: err?.message ?? String(err) });
                span.end();
                throw err;
              }
            };
          }
          if (typeof nextConfig.eachMessage === "function") {
            const origEachMessage = nextConfig.eachMessage;
            nextConfig.eachMessage = async function pulseEachMessage(payload) {
              if (!active) return origEachMessage.apply(this, [payload]);
              const topic = payload?.topic ?? "unknown";
              const partition = payload?.partition;
              const message = payload?.message;
              let extractedContext = import_api.context.active();
              if (message?.headers) {
                extractedContext = import_api.propagation.extract(extractedContext, message.headers, {
                  get: (carrier, key) => {
                    const val = carrier[key];
                    return Buffer.isBuffer(val) ? val.toString("utf8") : typeof val === "string" ? val : void 0;
                  },
                  keys: (carrier) => Object.keys(carrier)
                });
              }
              const span = tracer.startSpan(
                `kafka.consume ${topic}`,
                {
                  kind: import_api.SpanKind.CONSUMER,
                  attributes: {
                    "messaging.system": "kafka",
                    "messaging.destination": topic,
                    "messaging.operation": "receive",
                    ...partition != null ? { "messaging.kafka.partition": Number(partition) } : {},
                    ...message?.offset != null ? { "messaging.kafka.offset": String(message.offset) } : {}
                  }
                },
                extractedContext
              );
              try {
                const res = await import_api.context.with(
                  import_api.trace.setSpan(extractedContext, span),
                  () => origEachMessage.apply(this, [payload])
                );
                span.setStatus({ code: import_api.SpanStatusCode.OK });
                span.end();
                return res;
              } catch (err) {
                span.recordException(err instanceof Error ? err : new Error(String(err)));
                span.setStatus({ code: import_api.SpanStatusCode.ERROR, message: err?.message ?? String(err) });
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
      if (removed) return;
      removed = true;
      for (const fn of unpatches) fn();
      delete globalThis[KAFKA_GUARD];
    };
    return unpatch;
  });
  if (!applied) return null;
  return {
    enable: () => {
      active = true;
    },
    disable: () => {
      active = false;
    },
    teardown: () => {
      active = false;
      unpatch();
    }
  };
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  createKafkaInstrumentation
});
