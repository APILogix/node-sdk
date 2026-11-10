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
var grpc_exports = {};
__export(grpc_exports, {
  createGrpcInstrumentation: () => createGrpcInstrumentation
});
module.exports = __toCommonJS(grpc_exports);
var import_api = require("@opentelemetry/api");
var import_safe_wrapper = require("./safe-wrapper.js");
const GRPC_GUARD = /* @__PURE__ */ Symbol.for("pulse-sdk.patch.grpc");
function createGrpcInstrumentation(enabled) {
  if (!enabled) return null;
  const grpcModule = (0, import_safe_wrapper.resolveModuleSafe)("@grpc/grpc-js");
  const Client = grpcModule?.Client ?? grpcModule?.default?.Client;
  if (!Client || !Client.prototype || typeof Client.prototype.makeUnaryRequest !== "function") {
    return null;
  }
  const origMakeUnary = Client.prototype.makeUnaryRequest;
  let active = true;
  (0, import_safe_wrapper.applyIdempotentPatch)(GRPC_GUARD, () => {
    Client.prototype.makeUnaryRequest = function pulseMakeUnaryRequest(method, serialize, deserialize, argument, metadata, options, callback) {
      if (!active) {
        return origMakeUnary.call(this, method, serialize, deserialize, argument, metadata, options, callback);
      }
      const tracer = import_api.trace.getTracer("@lynktrace/node-grpc");
      const parts = String(method).split("/").filter(Boolean);
      const service = parts[0] ?? "unknown";
      const methodName = parts[1] ?? "unknown";
      const span = tracer.startSpan(`grpc.${service}/${methodName}`, {
        kind: import_api.SpanKind.CLIENT,
        attributes: {
          "rpc.system": "grpc",
          "rpc.service": service,
          "rpc.method": methodName
        }
      });
      const md = metadata || new grpcModule.Metadata();
      import_api.propagation.inject(import_api.trace.setSpan(import_api.context.active(), span), md, {
        set: (carrier, key, value) => {
          try {
            carrier.set(key, String(value));
          } catch {
          }
        }
      });
      const wrappedCallback = (err, response) => {
        try {
          if (err) {
            span.recordException(err instanceof Error ? err : new Error(String(err)));
            span.setStatus({ code: import_api.SpanStatusCode.ERROR, message: err.message });
            if (err.code != null) span.setAttribute("rpc.grpc.status_code", err.code);
          } else {
            span.setStatus({ code: import_api.SpanStatusCode.OK });
            span.setAttribute("rpc.grpc.status_code", 0);
          }
          span.end();
        } catch {
        }
        if (typeof callback === "function") {
          callback(err, response);
        }
      };
      return origMakeUnary.call(this, method, serialize, deserialize, argument, md, options, wrappedCallback);
    };
    return () => {
      Client.prototype.makeUnaryRequest = origMakeUnary;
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
      Client.prototype.makeUnaryRequest = origMakeUnary;
    }
  };
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  createGrpcInstrumentation
});
