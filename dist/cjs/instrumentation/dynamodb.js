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
var dynamodb_exports = {};
__export(dynamodb_exports, {
  createDynamoDBInstrumentation: () => createDynamoDBInstrumentation
});
module.exports = __toCommonJS(dynamodb_exports);
var import_api = require("@opentelemetry/api");
var import_safe_wrapper = require("./safe-wrapper.js");
const DYNAMODB_GUARD = /* @__PURE__ */ Symbol.for("pulse-sdk.patch.dynamodb");
function createDynamoDBInstrumentation(enabled, options, captureConfig) {
  if (!enabled) return null;
  const ddbModule = (0, import_safe_wrapper.resolveModuleSafe)("@aws-sdk/client-dynamodb");
  if (!ddbModule) return null;
  const DynamoDBClient = ddbModule.DynamoDBClient ?? ddbModule.default?.DynamoDBClient;
  if (!DynamoDBClient || !DynamoDBClient.prototype || typeof DynamoDBClient.prototype.send !== "function") {
    return null;
  }
  const origSend = DynamoDBClient.prototype.send;
  let active = true;
  let unpatch = () => {
  };
  const applied = (0, import_safe_wrapper.applyIdempotentPatch)(DYNAMODB_GUARD, () => {
    const wrapped = function pulseDynamoDBSend(command, ...args) {
      if (!active) {
        return origSend.apply(this, [command, ...args]);
      }
      let span;
      try {
        const tracer = import_api.trace.getTracer("@lynktrace/node-dynamodb");
        const commandName = command?.constructor?.name ?? "Command";
        const operation = commandName.replace(/Command$/, "");
        const input = command?.input ?? {};
        const tableName = input.TableName ?? input.TableNames?.join(",") ?? "unknown";
        span = tracer.startSpan(`DynamoDB.${operation}`, {
          kind: import_api.SpanKind.CLIENT,
          attributes: {
            "db.system": "dynamodb",
            "db.operation": operation,
            "aws.table_name": tableName,
            ...typeof this?.config?.region === "string" ? { "aws.region": this.config.region } : {}
          }
        });
        if (options?.captureParams && captureConfig?.body && input.Key) {
          try {
            span.setAttribute("aws.dynamodb.key", JSON.stringify(input.Key).slice(0, 1024));
          } catch {
          }
        }
      } catch {
      }
      let promise;
      try {
        promise = origSend.apply(this, [command, ...args]);
      } catch (syncErr) {
        try {
          span?.recordException(syncErr instanceof Error ? syncErr : new Error(String(syncErr)));
          span?.setStatus({ code: import_api.SpanStatusCode.ERROR, message: syncErr?.message ?? String(syncErr) });
          span?.end();
        } catch {
        }
        throw syncErr;
      }
      if (!span) return promise;
      if (promise && typeof promise.then === "function") {
        return promise.then(
          (response) => {
            try {
              if (response?.ConsumedCapacity) {
                const units = response.ConsumedCapacity.CapacityUnits ?? response.ConsumedCapacity.TotalCapacityUnits;
                if (units != null) {
                  span.setAttribute("aws.dynamodb.consumed_capacity", units);
                }
              }
              if (response?.Count != null) {
                span.setAttribute("aws.dynamodb.count", response.Count);
              }
              span.setStatus({ code: import_api.SpanStatusCode.OK });
              span.end();
            } catch {
            }
            return response;
          },
          (error) => {
            try {
              span.recordException(error instanceof Error ? error : new Error(String(error)));
              span.setStatus({
                code: import_api.SpanStatusCode.ERROR,
                message: error?.message ?? String(error)
              });
              span.end();
            } catch {
            }
            throw error;
          }
        );
      }
      try {
        span.end();
      } catch {
      }
      return promise;
    };
    DynamoDBClient.prototype.send = wrapped;
    let removed = false;
    unpatch = () => {
      if (removed) return;
      removed = true;
      if (DynamoDBClient.prototype.send === wrapped) DynamoDBClient.prototype.send = origSend;
      delete globalThis[DYNAMODB_GUARD];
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
  createDynamoDBInstrumentation
});
