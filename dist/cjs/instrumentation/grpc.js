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
var import_node_events = require("node:events");
var import_api = require("@opentelemetry/api");
var import_safe_wrapper = require("./safe-wrapper.js");
const GRPC_GUARD = /* @__PURE__ */ Symbol.for("pulse-sdk.patch.grpc");
function attributes(path) {
  const [service = "unknown", method = "unknown"] = String(path).split("/").filter(Boolean);
  return { "rpc.system": "grpc", "rpc.service": service, "rpc.method": method };
}
function completion(span) {
  let ended = false;
  return (error, code = error?.code ?? (error ? 2 : 0)) => {
    if (ended) return;
    ended = true;
    try {
      const numericCode = typeof code === "number" || typeof code === "string" ? Number(code) : error ? 2 : 0;
      if (Number.isFinite(numericCode)) span.setAttribute("rpc.grpc.status_code", numericCode);
      if (error || numericCode !== 0) {
        if (error) span.recordException(error instanceof Error ? error : new Error(String(error)));
        span.setStatus({ code: import_api.SpanStatusCode.ERROR, ...error?.message ? { message: String(error.message) } : {} });
      } else span.setStatus({ code: import_api.SpanStatusCode.OK });
      span.end();
    } catch {
    }
  };
}
function createGrpcInstrumentation(enabled) {
  if (!enabled) return null;
  const module2 = (0, import_safe_wrapper.resolveModuleSafe)("@grpc/grpc-js");
  const Client = module2?.Client ?? module2?.default?.Client;
  const Server = module2?.Server ?? module2?.default?.Server;
  const Metadata = module2?.Metadata ?? module2?.default?.Metadata;
  if (!Client?.prototype || typeof Metadata !== "function") return null;
  let active = true;
  let unpatch = () => {
  };
  const applied = (0, import_safe_wrapper.applyIdempotentPatch)(GRPC_GUARD, () => {
    const restores = [];
    for (const method of ["makeUnaryRequest", "makeClientStreamRequest", "makeServerStreamRequest", "makeBidiStreamRequest"]) {
      const original = Client.prototype[method];
      if (typeof original !== "function") continue;
      const metadataIndex = method === "makeUnaryRequest" || method === "makeServerStreamRequest" ? 4 : 3;
      const hasCallback = method === "makeUnaryRequest" || method === "makeClientStreamRequest";
      const wrapped = function(...args) {
        if (!active) return original.apply(this, args);
        const optional = args.slice(metadataIndex);
        const callback = hasCallback ? optional.find((value) => typeof value === "function") : void 0;
        if (hasCallback && !callback) return original.apply(this, args);
        const suppliedMetadata = optional[0] instanceof Metadata ? optional.shift() : null;
        const metadata = suppliedMetadata?.clone?.() ?? suppliedMetadata ?? new Metadata();
        const options = optional.find((value) => value != null && typeof value === "object") ?? {};
        const parent = import_api.context.active();
        let span;
        let finish = (_error, _code) => {
        };
        try {
          span = import_api.trace.getTracer("@lynktrace/node-grpc").startSpan(
            `grpc.${String(args[0]).replace(/^\//, "")}`,
            { kind: import_api.SpanKind.CLIENT, attributes: attributes(args[0]) }
          );
          finish = completion(span);
          import_api.propagation.inject(import_api.trace.setSpan(parent, span), metadata, { set: (carrier, key, value) => carrier.set(key, String(value)) });
        } catch {
        }
        if (!span) return original.apply(this, args);
        const normalized = [...args.slice(0, metadataIndex), metadata, options];
        if (callback) normalized.push(function(error, ...values) {
          finish(error);
          return import_api.context.with(parent, () => callback.apply(this, [error, ...values]));
        });
        try {
          const call = import_api.context.with(import_api.trace.setSpan(parent, span), () => original.apply(this, normalized));
          if (typeof call?.once === "function") {
            call.once("status", (status) => finish(status?.code ? new Error(status.details ?? "gRPC request failed") : void 0, status?.code ?? 0));
            call.once(import_node_events.errorMonitor, (error) => finish(error));
          }
          return call;
        } catch (error) {
          finish(error);
          throw error;
        }
      };
      Client.prototype[method] = wrapped;
      restores.push(() => {
        if (Client.prototype[method] === wrapped) Client.prototype[method] = original;
      });
    }
    if (typeof Server?.prototype?.addService === "function") {
      const original = Server.prototype.addService;
      const wrapped = function(...serviceArgs) {
        const [service, implementation] = serviceArgs;
        if (!active || !service || !implementation) return original.apply(this, serviceArgs);
        const handlers = Object.create(implementation);
        for (const [name, definition] of Object.entries(service)) {
          const key = typeof implementation[name] === "function" ? name : definition.originalName;
          const handler = implementation[key];
          if (typeof handler !== "function") continue;
          Object.defineProperty(handlers, key, { configurable: true, enumerable: true, value: function(...handlerArgs) {
            const [call, callback] = handlerArgs;
            if (!active) return handler.apply(this === handlers ? implementation : this, handlerArgs);
            let extracted = import_api.ROOT_CONTEXT;
            let span;
            let finish = (_error, _code) => {
            };
            try {
              extracted = import_api.propagation.extract(import_api.ROOT_CONTEXT, call?.metadata, {
                keys: (carrier) => carrier?.getMap ? Object.keys(carrier.getMap()) : [],
                get: (carrier, key2) => {
                  const value = carrier?.get?.(key2)?.[0];
                  return Buffer.isBuffer(value) ? value.toString("utf8") : value;
                }
              });
              const path = definition.path ?? `/${name}`;
              span = import_api.trace.getTracer("@lynktrace/node-grpc").startSpan(
                `grpc.${String(path).replace(/^\//, "")}`,
                { kind: import_api.SpanKind.SERVER, attributes: attributes(path) },
                extracted
              );
              finish = completion(span);
            } catch {
            }
            if (!span) return handler.apply(this === handlers ? implementation : this, handlerArgs);
            const invoke = [...handlerArgs];
            if (typeof callback === "function") invoke[1] = function(error, ...values) {
              finish(error);
              return callback.apply(this, [error, ...values]);
            };
            if (typeof call?.once === "function") {
              call.once("cancelled", () => finish(new Error("gRPC call cancelled"), 1));
              call.once(import_node_events.errorMonitor, (error) => finish(error));
              if (definition.responseStream) {
                call.once("finish", () => finish());
                call.once("close", () => finish(call.cancelled ? new Error("gRPC call cancelled") : void 0, call.cancelled ? 1 : 0));
              }
            }
            try {
              return import_api.context.with(import_api.trace.setSpan(extracted, span), () => handler.apply(this === handlers ? implementation : this, invoke));
            } catch (error) {
              finish(error);
              throw error;
            }
          } });
        }
        return original.apply(this, [service, handlers, ...serviceArgs.slice(2)]);
      };
      Server.prototype.addService = wrapped;
      restores.push(() => {
        if (Server.prototype.addService === wrapped) Server.prototype.addService = original;
      });
    }
    let removed = false;
    unpatch = () => {
      if (removed) return;
      removed = true;
      for (const restore of restores) restore();
      delete globalThis[GRPC_GUARD];
    };
    return unpatch;
  });
  if (!applied) return null;
  return { enable: () => {
    active = true;
  }, disable: () => {
    active = false;
  }, teardown: () => {
    active = false;
    unpatch();
  } };
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  createGrpcInstrumentation
});
