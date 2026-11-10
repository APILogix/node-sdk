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
var sqs_sns_exports = {};
__export(sqs_sns_exports, {
  createSqsSnsInstrumentation: () => createSqsSnsInstrumentation
});
module.exports = __toCommonJS(sqs_sns_exports);
var import_api = require("@opentelemetry/api");
var import_safe_wrapper = require("./safe-wrapper.js");
const SQS_GUARD = /* @__PURE__ */ Symbol.for("pulse-sdk.patch.sqs");
const SNS_GUARD = /* @__PURE__ */ Symbol.for("pulse-sdk.patch.sns");
function createSqsSnsInstrumentation(sqsEnabled, snsEnabled) {
  if (!sqsEnabled && !snsEnabled) return null;
  let active = true;
  if (sqsEnabled) {
    const sqsModule = (0, import_safe_wrapper.resolveModuleSafe)("@aws-sdk/client-sqs");
    const SQSClient = sqsModule?.SQSClient ?? sqsModule?.default?.SQSClient;
    if (SQSClient?.prototype?.send) {
      (0, import_safe_wrapper.applyIdempotentPatch)(SQS_GUARD, () => {
        const origSend = SQSClient.prototype.send;
        SQSClient.prototype.send = function pulseSqsSend(command, ...args) {
          if (!active || !command) return origSend.apply(this, [command, ...args]);
          const commandName = command?.constructor?.name ?? "";
          if (!["SendMessageCommand", "SendMessageBatchCommand", "ReceiveMessageCommand"].includes(commandName)) {
            return origSend.apply(this, [command, ...args]);
          }
          const tracer = import_api.trace.getTracer("@lynktrace/node-sqs");
          const queueUrl = command.input?.QueueUrl ?? "unknown";
          const op = commandName.replace(/Command$/, "");
          const isReceive = op === "ReceiveMessage";
          const span = tracer.startSpan(`SQS.${op}`, {
            kind: isReceive ? import_api.SpanKind.CONSUMER : import_api.SpanKind.PRODUCER,
            attributes: {
              "messaging.system": "aws.sqs",
              "messaging.destination": queueUrl,
              "messaging.operation": isReceive ? "receive" : "send"
            }
          });
          if (!isReceive && command.input) {
            if (!command.input.MessageAttributes) command.input.MessageAttributes = {};
            import_api.propagation.inject(import_api.trace.setSpan(import_api.context.active(), span), command.input.MessageAttributes, {
              set: (carrier, key, value) => {
                carrier[key] = { DataType: "String", StringValue: String(value) };
              }
            });
          }
          const promise = origSend.apply(this, [command, ...args]);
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
        return () => {
          SQSClient.prototype.send = origSend;
        };
      });
    }
  }
  if (snsEnabled) {
    const snsModule = (0, import_safe_wrapper.resolveModuleSafe)("@aws-sdk/client-sns");
    const SNSClient = snsModule?.SNSClient ?? snsModule?.default?.SNSClient;
    if (SNSClient?.prototype?.send) {
      (0, import_safe_wrapper.applyIdempotentPatch)(SNS_GUARD, () => {
        const origSend = SNSClient.prototype.send;
        SNSClient.prototype.send = function pulseSnsSend(command, ...args) {
          if (!active || !command) return origSend.apply(this, [command, ...args]);
          const commandName = command?.constructor?.name ?? "";
          if (commandName !== "PublishCommand") {
            return origSend.apply(this, [command, ...args]);
          }
          const tracer = import_api.trace.getTracer("@lynktrace/node-sns");
          const topicArn = command.input?.TopicArn ?? command.input?.TargetArn ?? "unknown";
          const span = tracer.startSpan("SNS.Publish", {
            kind: import_api.SpanKind.PRODUCER,
            attributes: {
              "messaging.system": "aws.sns",
              "messaging.destination": topicArn,
              "messaging.operation": "send"
            }
          });
          if (command.input) {
            if (!command.input.MessageAttributes) command.input.MessageAttributes = {};
            import_api.propagation.inject(import_api.trace.setSpan(import_api.context.active(), span), command.input.MessageAttributes, {
              set: (carrier, key, value) => {
                carrier[key] = { DataType: "String", StringValue: String(value) };
              }
            });
          }
          const promise = origSend.apply(this, [command, ...args]);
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
        return () => {
          SNSClient.prototype.send = origSend;
        };
      });
    }
  }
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
  createSqsSnsInstrumentation
});
