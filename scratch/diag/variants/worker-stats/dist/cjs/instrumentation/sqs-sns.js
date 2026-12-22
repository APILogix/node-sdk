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
const MAX_MESSAGE_ATTRIBUTES = 10;
function injectAttributes(input, span) {
  if (!input || typeof input !== "object") return;
  const attributes = { ...input.MessageAttributes ?? {} };
  const injected = {};
  import_api.propagation.inject(import_api.trace.setSpan(import_api.context.active(), span), injected);
  let count = Object.keys(attributes).length;
  const keys = Object.keys(injected).sort((a, b) => Number(b === "traceparent") - Number(a === "traceparent"));
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(attributes, key) || count < MAX_MESSAGE_ATTRIBUTES) {
      if (!Object.prototype.hasOwnProperty.call(attributes, key)) count++;
      attributes[key] = { DataType: "String", StringValue: injected[key] };
    }
  }
  input.MessageAttributes = attributes;
}
function createSqsSnsInstrumentation(sqsEnabled, snsEnabled) {
  if (!sqsEnabled && !snsEnabled) return null;
  let active = true;
  let captureSqs = sqsEnabled;
  let captureSns = snsEnabled;
  const unpatches = [];
  const patch = (moduleName, className, guard, system) => {
    const module2 = (0, import_safe_wrapper.resolveModuleSafe)(moduleName);
    const Client = module2?.[className] ?? module2?.default?.[className];
    if (typeof Client?.prototype?.send !== "function") return;
    (0, import_safe_wrapper.applyIdempotentPatch)(guard, () => {
      const original = Client.prototype.send;
      const wrapped = function(command, ...args) {
        if (!active || !(system === "aws.sqs" ? captureSqs : captureSns) || !command) return original.apply(this, [command, ...args]);
        const commandName = command?.constructor?.name ?? "";
        const allowed = system === "aws.sqs" ? ["SendMessageCommand", "SendMessageBatchCommand", "ReceiveMessageCommand"] : ["PublishCommand", "PublishBatchCommand"];
        if (!allowed.includes(commandName)) return original.apply(this, [command, ...args]);
        const operation = commandName.replace(/Command$/, "");
        const receive = operation === "ReceiveMessage";
        const destination = command.input?.QueueUrl ?? command.input?.TopicArn ?? command.input?.TargetArn ?? "unknown";
        return (0, import_safe_wrapper.withSafeSpan)(
          import_api.trace.getTracer(`@lynktrace/node-${system === "aws.sqs" ? "sqs" : "sns"}`),
          `${system === "aws.sqs" ? "SQS" : "SNS"}.${operation}`,
          {
            kind: receive ? import_api.SpanKind.CONSUMER : import_api.SpanKind.PRODUCER,
            attributes: {
              "messaging.system": system,
              "messaging.destination": destination,
              "messaging.operation": receive ? "receive" : "send"
            }
          },
          (span) => {
            try {
              if (!receive && command.input) {
                const entries = command.input.Entries ?? command.input.PublishBatchRequestEntries;
                if (Array.isArray(entries)) {
                  for (const entry of entries) injectAttributes(entry, span);
                } else injectAttributes(command.input, span);
              }
            } catch {
            }
            return import_api.context.with(import_api.trace.setSpan(import_api.context.active(), span), () => original.apply(this, [command, ...args]));
          }
        );
      };
      Client.prototype.send = wrapped;
      let removed = false;
      const unpatch = () => {
        if (removed) return;
        removed = true;
        if (Client.prototype.send === wrapped) Client.prototype.send = original;
        delete globalThis[guard];
      };
      unpatches.push(unpatch);
      return unpatch;
    });
  };
  if (sqsEnabled) patch("@aws-sdk/client-sqs", "SQSClient", SQS_GUARD, "aws.sqs");
  if (snsEnabled) patch("@aws-sdk/client-sns", "SNSClient", SNS_GUARD, "aws.sns");
  if (!unpatches.length) return null;
  return {
    enable: () => {
      active = true;
    },
    disable: () => {
      active = false;
    },
    isEnabled: () => active,
    updateConfig: (sqs, sns) => {
      captureSqs = sqs;
      captureSns = sns;
      if (sqs) patch("@aws-sdk/client-sqs", "SQSClient", SQS_GUARD, "aws.sqs");
      if (sns) patch("@aws-sdk/client-sns", "SNSClient", SNS_GUARD, "aws.sns");
    },
    teardown: () => {
      active = false;
      for (const unpatch of unpatches) unpatch();
    }
  };
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  createSqsSnsInstrumentation
});
