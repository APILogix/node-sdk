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
  let unpatch = () => {
  };
  const applied = (0, import_safe_wrapper.applyIdempotentPatch)(CASSANDRA_GUARD, () => {
    const wrappedExecute = function pulseCassandraExecute(...allArgs) {
      if (!active) {
        return origExecute.apply(this, allArgs);
      }
      const [query, params, execOptions, callback] = allArgs;
      let span;
      try {
        const tracer = import_api.trace.getTracer("@lynktrace/node-cassandra");
        const keyspace = this?.keyspace ?? execOptions?.keyspace ?? "system";
        const statement = (0, import_safe_wrapper.sanitizeQueryStatement)(query, 2048);
        span = tracer.startSpan("cassandra.execute", {
          kind: import_api.SpanKind.CLIENT,
          attributes: {
            "db.system": "cassandra",
            "db.cassandra.keyspace": keyspace,
            ...options?.captureQueries !== false ? { "db.statement": statement } : {},
            ...execOptions?.consistency != null ? { "db.cassandra.consistency_level": String(execOptions.consistency) } : {}
          }
        });
      } catch {
      }
      const actualCallback = typeof execOptions === "function" ? execOptions : callback;
      if (typeof actualCallback === "function") {
        const wrappedCb = function(...cbArgs2) {
          const [err, result] = cbArgs2;
          try {
            if (err) {
              span?.recordException(err instanceof Error ? err : new Error(String(err)));
              span?.setStatus({ code: import_api.SpanStatusCode.ERROR, message: err?.message ?? String(err) });
            } else {
              if (result?.info?.queriedHost) {
                span?.setAttribute("db.cassandra.coordinator.ip", String(result.info.queriedHost));
              }
              if (result?.rowLength != null) {
                span?.setAttribute("db.cassandra.rows_count", result.rowLength);
              }
              span?.setStatus({ code: import_api.SpanStatusCode.OK });
            }
            span?.end();
          } catch {
          }
          return actualCallback.apply(this, cbArgs2);
        };
        const cbArgs = [...allArgs];
        if (typeof execOptions === "function") cbArgs[2] = wrappedCb;
        else cbArgs[3] = wrappedCb;
        try {
          return origExecute.apply(this, cbArgs);
        } catch (syncErr) {
          try {
            span?.recordException(syncErr instanceof Error ? syncErr : new Error(String(syncErr)));
            span?.setStatus({ code: import_api.SpanStatusCode.ERROR, message: syncErr?.message ?? String(syncErr) });
            span?.end();
          } catch {
          }
          throw syncErr;
        }
      }
      let promise;
      try {
        promise = origExecute.apply(this, allArgs);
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
              span.setStatus({ code: import_api.SpanStatusCode.ERROR, message: err?.message ?? String(err) });
              span.end();
            } catch {
            }
            throw err;
          }
        );
      }
      try {
        span.end();
      } catch {
      }
      return promise;
    };
    Client.prototype.execute = wrappedExecute;
    let wrappedBatch;
    if (typeof origBatch === "function") {
      wrappedBatch = function pulseCassandraBatch(...allArgs) {
        if (!active) {
          return origBatch.apply(this, allArgs);
        }
        const [queries, batchOptions, callback] = allArgs;
        let span;
        try {
          const tracer = import_api.trace.getTracer("@lynktrace/node-cassandra");
          span = tracer.startSpan("cassandra.batch", {
            kind: import_api.SpanKind.CLIENT,
            attributes: {
              "db.system": "cassandra",
              "db.cassandra.keyspace": this?.keyspace ?? "system",
              "db.cassandra.batch_size": Array.isArray(queries) ? queries.length : 0
            }
          });
        } catch {
        }
        const actualCallback = typeof batchOptions === "function" ? batchOptions : callback;
        if (typeof actualCallback === "function") {
          const wrappedCb = function(...cbArgs2) {
            const [err] = cbArgs2;
            try {
              if (err) {
                span?.recordException(err instanceof Error ? err : new Error(String(err)));
                span?.setStatus({ code: import_api.SpanStatusCode.ERROR, message: err?.message ?? String(err) });
              } else {
                span?.setStatus({ code: import_api.SpanStatusCode.OK });
              }
              span?.end();
            } catch {
            }
            return actualCallback.apply(this, cbArgs2);
          };
          const cbArgs = [...allArgs];
          if (typeof batchOptions === "function") cbArgs[1] = wrappedCb;
          else cbArgs[2] = wrappedCb;
          try {
            return origBatch.apply(this, cbArgs);
          } catch (syncErr) {
            try {
              span?.recordException(syncErr instanceof Error ? syncErr : new Error(String(syncErr)));
              span?.setStatus({ code: import_api.SpanStatusCode.ERROR, message: syncErr?.message ?? String(syncErr) });
              span?.end();
            } catch {
            }
            throw syncErr;
          }
        }
        let promise;
        try {
          promise = origBatch.apply(this, allArgs);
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
        try {
          span.end();
        } catch {
        }
        return promise;
      };
      Client.prototype.batch = wrappedBatch;
    }
    let removed = false;
    unpatch = () => {
      if (removed) return;
      removed = true;
      if (Client.prototype.execute === wrappedExecute) Client.prototype.execute = origExecute;
      if (wrappedBatch && typeof origBatch === "function" && Client.prototype.batch === wrappedBatch) {
        Client.prototype.batch = origBatch;
      }
      delete globalThis[CASSANDRA_GUARD];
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
  createCassandraInstrumentation
});
