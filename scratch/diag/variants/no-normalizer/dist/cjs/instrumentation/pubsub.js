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
var pubsub_exports = {};
__export(pubsub_exports, {
  createPubSubInstrumentation: () => createPubSubInstrumentation
});
module.exports = __toCommonJS(pubsub_exports);
var import_api = require("@opentelemetry/api");
var import_safe_wrapper = require("./safe-wrapper.js");
const PUBSUB_GUARD = /* @__PURE__ */ Symbol.for("pulse-sdk.patch.pubsub");
function createPubSubInstrumentation(enabled) {
  if (!enabled) return null;
  const pubsubModule = (0, import_safe_wrapper.resolveModuleSafe)("@google-cloud/pubsub");
  const Topic = pubsubModule?.Topic ?? pubsubModule?.default?.Topic;
  if (!Topic?.prototype?.publishMessage) return null;
  let active = true;
  (0, import_safe_wrapper.applyIdempotentPatch)(PUBSUB_GUARD, () => {
    const origPublish = Topic.prototype.publishMessage;
    Topic.prototype.publishMessage = function pulsePubSubPublish(message, ...args) {
      if (!active || !message) return origPublish.apply(this, [message, ...args]);
      let span;
      try {
        const tracer = import_api.trace.getTracer("@lynktrace/node-pubsub");
        const topicName = this?.name ?? "unknown";
        span = tracer.startSpan(`pubsub.publish ${topicName}`, {
          kind: import_api.SpanKind.PRODUCER,
          attributes: {
            "messaging.system": "gcp.pubsub",
            "messaging.destination": topicName,
            "messaging.operation": "send"
          }
        });
        if (typeof message === "object" && !Object.isFrozen(message)) {
          if (!message.attributes) message.attributes = {};
        }
        if (message.attributes && typeof message.attributes === "object" && !Object.isFrozen(message.attributes)) {
          import_api.propagation.inject(import_api.trace.setSpan(import_api.context.active(), span), message.attributes);
        }
      } catch {
      }
      if (!span) return origPublish.apply(this, [message, ...args]);
      let promise;
      try {
        promise = origPublish.apply(this, [message, ...args]);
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
          (messageId) => {
            try {
              if (messageId) {
                span.setAttribute("messaging.message_id", String(messageId));
              }
              span.setStatus({ code: import_api.SpanStatusCode.OK });
              span.end();
            } catch {
            }
            return messageId;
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
    return () => {
      Topic.prototype.publishMessage = origPublish;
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
  createPubSubInstrumentation
});
