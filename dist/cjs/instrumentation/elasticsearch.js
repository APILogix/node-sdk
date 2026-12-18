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
var elasticsearch_exports = {};
__export(elasticsearch_exports, {
  createElasticsearchInstrumentation: () => createElasticsearchInstrumentation
});
module.exports = __toCommonJS(elasticsearch_exports);
var import_api = require("@opentelemetry/api");
var import_safe_wrapper = require("./safe-wrapper.js");
const ES_GUARD = /* @__PURE__ */ Symbol.for("pulse-sdk.patch.elasticsearch");
function createElasticsearchInstrumentation(enabled, options, captureConfig) {
  if (!enabled) return null;
  const esModule = (0, import_safe_wrapper.resolveModuleSafe)("@elastic/elasticsearch") || (0, import_safe_wrapper.resolveModuleSafe)("@opensearch-project/opensearch");
  if (!esModule) return null;
  const Client = esModule.Client ?? esModule.default?.Client;
  if (!Client || !Client.prototype || typeof Client.prototype.search !== "function") {
    return null;
  }
  const origSearch = Client.prototype.search;
  const origIndex = Client.prototype.index;
  const origBulk = Client.prototype.bulk;
  let active = true;
  let unpatch = () => {
  };
  const applied = (0, import_safe_wrapper.applyIdempotentPatch)(ES_GUARD, () => {
    const wrapMethod = (op, origFn, extraAttrs) => {
      return function pulseEsOp(params, ...args) {
        if (!active) return origFn.apply(this, [params, ...args]);
        let span;
        try {
          const tracer = import_api.trace.getTracer("@lynktrace/node-elasticsearch");
          const indexName = params?.index ? String(params.index) : op === "search" ? "_all" : void 0;
          span = tracer.startSpan(`elasticsearch.${op}`, {
            kind: import_api.SpanKind.CLIENT,
            attributes: {
              "db.system": "elasticsearch",
              "db.operation": op,
              ...indexName ? { "elasticsearch.index": indexName } : {}
            }
          });
          extraAttrs?.(params, span);
        } catch {
        }
        const maybeCb = args[args.length - 1];
        if (typeof maybeCb === "function") {
          const cbArgs = [...args];
          cbArgs[cbArgs.length - 1] = function(...resArgs) {
            const [err] = resArgs;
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
            return maybeCb.apply(this, resArgs);
          };
          try {
            return origFn.apply(this, [params, ...cbArgs]);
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
          promise = origFn.apply(this, [params, ...args]);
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
                if (op === "search") {
                  const body = response?.body ?? response;
                  if (body?.took != null) span.setAttribute("elasticsearch.took_ms", body.took);
                  const hits = body?.hits?.total?.value ?? (typeof body?.hits?.total === "number" ? body.hits.total : void 0);
                  if (hits != null) span.setAttribute("elasticsearch.hits_total", hits);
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
                span.setStatus({ code: import_api.SpanStatusCode.ERROR, message: error?.message ?? String(error) });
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
    };
    const wrappedSearch = wrapMethod("search", origSearch, (params, span) => {
      if (options?.captureQueries !== false && captureConfig?.body && params?.body) {
        try {
          span.setAttribute("elasticsearch.query_dsl", JSON.stringify(params.body).slice(0, 1024));
        } catch {
        }
      }
    });
    Client.prototype.search = wrappedSearch;
    const wrappedIndex = typeof origIndex === "function" ? wrapMethod("index", origIndex) : void 0;
    if (wrappedIndex) Client.prototype.index = wrappedIndex;
    const wrappedBulk = typeof origBulk === "function" ? wrapMethod("bulk", origBulk) : void 0;
    if (wrappedBulk) Client.prototype.bulk = wrappedBulk;
    let removed = false;
    unpatch = () => {
      if (removed) return;
      removed = true;
      if (Client.prototype.search === wrappedSearch) Client.prototype.search = origSearch;
      if (wrappedIndex && Client.prototype.index === wrappedIndex) Client.prototype.index = origIndex;
      if (wrappedBulk && Client.prototype.bulk === wrappedBulk) Client.prototype.bulk = origBulk;
      delete globalThis[ES_GUARD];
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
  createElasticsearchInstrumentation
});
