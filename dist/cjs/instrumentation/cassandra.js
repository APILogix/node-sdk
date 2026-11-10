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
var cassandra_exports = {};
__export(cassandra_exports, {
  createCassandraInstrumentation: () => createCassandraInstrumentation
});
module.exports = __toCommonJS(cassandra_exports);
var import_api = require("@opentelemetry/api");
var import_safe_wrapper = require("./safe-wrapper.js");
const CASSANDRA_GUARD = /* @__PURE__ */ Symbol.for("pulse-sdk.patch.cassandra");
function createCassandraInstrumentation(enabled, options, _captureConfig) {
  if (!enabled) return null;
  const cassandraModule = (0, import_safe_wrapper.resolveModuleSafe)("cassandra-driver");
  if (!cassandraModule) return null;
  const Client = cassandraModule.Client ?? cassandraModule.default?.Client;
  if (!Client || !Client.prototype || typeof Client.prototype.execute !== "function") {
    return null;
  }
  const origExecute = Client.prototype.execute;
  const origBatch = Client.prototype.batch;
  let active = true;
  (0, import_safe_wrapper.applyIdempotentPatch)(CASSANDRA_GUARD, () => {
    Client.prototype.execute = function pulseCassandraExecute(query, params, execOptions, callback) {
      if (!active) {
        return origExecute.apply(this, [query, params, execOptions, callback]);
      }
      const tracer = import_api.trace.getTracer("@lynktrace/node-cassandra");
      const keyspace = this.keyspace ?? execOptions?.keyspace ?? "system";
      const statement = (0, import_safe_wrapper.sanitizeQueryStatement)(query, 2048);
      const span = tracer.startSpan("cassandra.execute", {
        kind: import_api.SpanKind.CLIENT,
        attributes: {
          "db.system": "cassandra",
          "db.cassandra.keyspace": keyspace,
          "db.statement": options?.captureQueries !== false ? statement : void 0,
          "db.cassandra.consistency_level": execOptions?.consistency != null ? String(execOptions.consistency) : void 0
        }
      });
      const actualCallback = typeof execOptions === "function" ? execOptions : callback;
      if (typeof actualCallback === "function") {
        const wrappedCb = (err, result) => {
          try {
            if (err) {
              span.recordException(err instanceof Error ? err : new Error(String(err)));
              span.setStatus({ code: import_api.SpanStatusCode.ERROR, message: err.message });
            } else {
              if (result?.info?.queriedHost) {
                span.setAttribute("db.cassandra.coordinator.ip", String(result.info.queriedHost));
              }
              if (result?.rowLength != null) {
                span.setAttribute("db.cassandra.rows_count", result.rowLength);
              }
              span.setStatus({ code: import_api.SpanStatusCode.OK });
            }
            span.end();
          } catch {
          }
          actualCallback(err, result);
        };
        if (typeof execOptions === "function") {
          return origExecute.call(this, query, params, wrappedCb);
        }
        return origExecute.call(this, query, params, execOptions, wrappedCb);
      }
      const promise = origExecute.apply(this, [query, params, execOptions]);
      if (promise && typeof promise.then === "function") {
        return promise.then(
          (result) => {
            try {
              if (result?.info?.queriedHost) {
                span.setAttribute("db.cassandra.coordinator.ip", String(result.info.queriedHost));
              }
              if (result?.rowLength != null) {
                span.setAttribute("db.cassandra.rows_count", result.rowLength);
              }
              span.setStatus({ code: import_api.SpanStatusCode.OK });
              span.end();
            } catch {
            }
            return result;
          },
          (err) => {
            try {
              span.recordException(err instanceof Error ? err : new Error(String(err)));
              span.setStatus({ code: import_api.SpanStatusCode.ERROR, message: err.message });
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
    if (typeof origBatch === "function") {
      Client.prototype.batch = function pulseCassandraBatch(queries, batchOptions, callback) {
        if (!active) {
          return origBatch.apply(this, [queries, batchOptions, callback]);
        }
        const tracer = import_api.trace.getTracer("@lynktrace/node-cassandra");
        const span = tracer.startSpan("cassandra.batch", {
          kind: import_api.SpanKind.CLIENT,
          attributes: {
            "db.system": "cassandra",
            "db.cassandra.keyspace": this.keyspace ?? "system",
            "db.cassandra.batch_size": Array.isArray(queries) ? queries.length : 0
          }
        });
        const actualCallback = typeof batchOptions === "function" ? batchOptions : callback;
        if (typeof actualCallback === "function") {
          const wrappedCb = (err, result) => {
            try {
              if (err) {
                span.recordException(err instanceof Error ? err : new Error(String(err)));
                span.setStatus({ code: import_api.SpanStatusCode.ERROR, message: err.message });
              } else {
                span.setStatus({ code: import_api.SpanStatusCode.OK });
              }
              span.end();
            } catch {
            }
            actualCallback(err, result);
          };
          if (typeof batchOptions === "function") {
            return origBatch.call(this, queries, wrappedCb);
          }
          return origBatch.call(this, queries, batchOptions, wrappedCb);
        }
        const promise = origBatch.apply(this, [queries, batchOptions]);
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
                span.setStatus({ code: import_api.SpanStatusCode.ERROR, message: err.message });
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
    }
    return () => {
      Client.prototype.execute = origExecute;
      if (typeof origBatch === "function") {
        Client.prototype.batch = origBatch;
      }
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
      Client.prototype.execute = origExecute;
      if (typeof origBatch === "function") {
        Client.prototype.batch = origBatch;
      }
    }
  };
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  createCassandraInstrumentation
});
