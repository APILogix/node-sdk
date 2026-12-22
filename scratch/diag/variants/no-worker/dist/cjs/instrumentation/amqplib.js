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
var amqplib_exports = {};
__export(amqplib_exports, {
  createAMQPInstrumentation: () => createAMQPInstrumentation
});
module.exports = __toCommonJS(amqplib_exports);
var import_api = require("@opentelemetry/api");
var import_safe_wrapper = require("./safe-wrapper.js");
const AMQPLIB_GUARD = /* @__PURE__ */ Symbol.for("pulse-sdk.patch.amqplib");
function createAMQPInstrumentation(enabled, _options, _captureConfig) {
  if (!enabled) return null;
  const amqpModule = (0, import_safe_wrapper.resolveModuleSafe)("amqplib");
  if (!amqpModule) return null;
  let active = true;
  (0, import_safe_wrapper.applyIdempotentPatch)(AMQPLIB_GUARD, () => {
    const origConnect = amqpModule.connect;
    if (typeof origConnect !== "function") return () => {
    };
    amqpModule.connect = async function pulseAmqpConnect(...args) {
      const conn = await origConnect.apply(this, args);
      if (!conn) return conn;
      const origCreateChannel = conn.createChannel;
      if (typeof origCreateChannel === "function") {
        conn.createChannel = async function pulseCreateChannel(...chArgs) {
          const ch = await origCreateChannel.apply(this, chArgs);
          if (!ch) return ch;
          const origPublish = ch.publish;
          if (typeof origPublish === "function") {
            ch.publish = function pulsePublish(exchange, routingKey, content, options, ...rest) {
              if (!active) return origPublish.apply(this, [exchange, routingKey, content, options, ...rest]);
              let span;
              let nextOptions = options;
              try {
                const tracer = import_api.trace.getTracer("@lynktrace/node-amqplib");
                span = tracer.startSpan(`amqp.publish ${exchange || "default"}`, {
                  kind: import_api.SpanKind.PRODUCER,
                  attributes: {
                    "messaging.system": "rabbitmq",
                    "messaging.destination": exchange || "default",
                    "messaging.rabbitmq.routing_key": routingKey,
                    "messaging.message_payload_size_bytes": Buffer.isBuffer(content) ? content.length : 0
                  }
                });
                const baseOpts = options && typeof options === "object" ? options : {};
                const headers = baseOpts.headers && typeof baseOpts.headers === "object" && !Object.isFrozen(baseOpts.headers) ? baseOpts.headers : { ...baseOpts.headers ?? {} };
                import_api.propagation.inject(import_api.trace.setSpan(import_api.context.active(), span), headers);
                nextOptions = Object.isFrozen(baseOpts) ? { ...baseOpts, headers } : (baseOpts.headers = headers, baseOpts);
              } catch {
              }
              if (!span) return origPublish.apply(this, [exchange, routingKey, content, options, ...rest]);
              try {
                const res = origPublish.apply(this, [exchange, routingKey, content, nextOptions, ...rest]);
                try {
                  span.setStatus({ code: import_api.SpanStatusCode.OK });
                  span.end();
                } catch {
                }
                return res;
              } catch (err) {
                try {
                  span.recordException(err instanceof Error ? err : new Error(String(err)));
                  span.setStatus({ code: import_api.SpanStatusCode.ERROR, message: err?.message ?? String(err) });
                  span.end();
                } catch {
                }
                throw err;
              }
            };
          }
          const origSendToQueue = ch.sendToQueue;
          if (typeof origSendToQueue === "function") {
            ch.sendToQueue = function pulseSendToQueue(queue, content, options, ...rest) {
              if (!active) return origSendToQueue.apply(this, [queue, content, options, ...rest]);
              let span;
              let nextOptions = options;
              try {
                const tracer = import_api.trace.getTracer("@lynktrace/node-amqplib");
                span = tracer.startSpan(`amqp.send ${queue}`, {
                  kind: import_api.SpanKind.PRODUCER,
                  attributes: {
                    "messaging.system": "rabbitmq",
                    "messaging.destination": queue,
                    "messaging.message_payload_size_bytes": Buffer.isBuffer(content) ? content.length : 0
                  }
                });
                const baseOpts = options && typeof options === "object" ? options : {};
                const headers = baseOpts.headers && typeof baseOpts.headers === "object" && !Object.isFrozen(baseOpts.headers) ? baseOpts.headers : { ...baseOpts.headers ?? {} };
                import_api.propagation.inject(import_api.trace.setSpan(import_api.context.active(), span), headers);
                nextOptions = Object.isFrozen(baseOpts) ? { ...baseOpts, headers } : (baseOpts.headers = headers, baseOpts);
              } catch {
              }
              if (!span) return origSendToQueue.apply(this, [queue, content, options, ...rest]);
              try {
                const res = origSendToQueue.apply(this, [queue, content, nextOptions, ...rest]);
                try {
                  span.setStatus({ code: import_api.SpanStatusCode.OK });
                  span.end();
                } catch {
                }
                return res;
              } catch (err) {
                try {
                  span.recordException(err instanceof Error ? err : new Error(String(err)));
                  span.setStatus({ code: import_api.SpanStatusCode.ERROR, message: err?.message ?? String(err) });
                  span.end();
                } catch {
                }
                throw err;
              }
            };
          }
          const origConsume = ch.consume;
          if (typeof origConsume === "function") {
            ch.consume = function pulseConsume(queue, onMessage, options) {
              if (!active || typeof onMessage !== "function") {
                return origConsume.call(this, queue, onMessage, options);
              }
              const wrappedOnMessage = function pulseOnMessage(msg, ...msgArgs) {
                if (!msg) return onMessage.apply(this, [msg, ...msgArgs]);
                let span;
                let extractedContext = import_api.context.active();
                try {
                  const tracer = import_api.trace.getTracer("@lynktrace/node-amqplib");
                  if (msg.properties?.headers) {
                    extractedContext = import_api.propagation.extract(extractedContext, msg.properties.headers);
                  }
                  span = tracer.startSpan(
                    `amqp.consume ${queue}`,
                    {
                      kind: import_api.SpanKind.CONSUMER,
                      attributes: {
                        "messaging.system": "rabbitmq",
                        "messaging.destination": queue,
                        "messaging.message_payload_size_bytes": Buffer.isBuffer(msg.content) ? msg.content.length : 0
                      }
                    },
                    extractedContext
                  );
                } catch {
                }
                if (!span) return onMessage.apply(this, [msg, ...msgArgs]);
                try {
                  const res = import_api.context.with(import_api.trace.setSpan(extractedContext, span), () => onMessage.apply(this, [msg, ...msgArgs]));
                  if (res && typeof res.then === "function") {
                    return res.then(
                      (val) => {
                        span.setStatus({ code: import_api.SpanStatusCode.OK });
                        span.end();
                        return val;
                      },
                      (err) => {
                        span.recordException(err instanceof Error ? err : new Error(String(err)));
                        span.setStatus({ code: import_api.SpanStatusCode.ERROR, message: err?.message ?? String(err) });
                        span.end();
                        throw err;
                      }
                    );
                  }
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
    enable: () => {
      active = true;
    },
    disable: () => {
      active = false;
    },
    teardown: () => {
      active = false;
    }
  };
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  createAMQPInstrumentation
});
