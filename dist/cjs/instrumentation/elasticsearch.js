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
  (0, import_safe_wrapper.applyIdempotentPatch)(ES_GUARD, () => {
    Client.prototype.search = function pulseEsSearch(params, ...args) {
      if (!active) return origSearch.apply(this, [params, ...args]);
      const tracer = import_api.trace.getTracer("@lynktrace/node-elasticsearch");
      const indexName = params?.index ? String(params.index) : "_all";
      const span = tracer.startSpan("elasticsearch.search", {
        kind: import_api.SpanKind.CLIENT,
        attributes: {
          "db.system": "elasticsearch",
          "db.operation": "search",
          "elasticsearch.index": indexName
        }
      });
      if (options?.captureQueries !== false && captureConfig?.body && params?.body) {
        try {
          span.setAttribute("elasticsearch.query_dsl", JSON.stringify(params.body).slice(0, 1024));
        } catch {
        }
      }
      const promise = origSearch.apply(this, [params, ...args]);
      if (promise && typeof promise.then === "function") {
        return promise.then(
          (response) => {
            try {
              const body = response?.body ?? response;
              if (body?.took != null) {
                span.setAttribute("elasticsearch.took_ms", body.took);
              }
              const hits = body?.hits?.total?.value ?? (typeof body?.hits?.total === "number" ? body.hits.total : void 0);
              if (hits != null) {
                span.setAttribute("elasticsearch.hits_total", hits);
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
      span.end();
      return promise;
    };
    if (typeof origIndex === "function") {
      Client.prototype.index = function pulseEsIndex(params, ...args) {
        if (!active) return origIndex.apply(this, [params, ...args]);
        const tracer = import_api.trace.getTracer("@lynktrace/node-elasticsearch");
        const span = tracer.startSpan("elasticsearch.index", {
          kind: import_api.SpanKind.CLIENT,
          attributes: {
            "db.system": "elasticsearch",
            "db.operation": "index",
            "elasticsearch.index": params?.index ? String(params.index) : void 0
          }
        });
        const promise = origIndex.apply(this, [params, ...args]);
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
    }
    if (typeof origBulk === "function") {
      Client.prototype.bulk = function pulseEsBulk(params, ...args) {
        if (!active) return origBulk.apply(this, [params, ...args]);
        const tracer = import_api.trace.getTracer("@lynktrace/node-elasticsearch");
        const span = tracer.startSpan("elasticsearch.bulk", {
          kind: import_api.SpanKind.CLIENT,
          attributes: {
            "db.system": "elasticsearch",
            "db.operation": "bulk",
            "elasticsearch.index": params?.index ? String(params.index) : void 0
          }
        });
        const promise = origBulk.apply(this, [params, ...args]);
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
    }
    return () => {
      Client.prototype.search = origSearch;
      if (typeof origIndex === "function") Client.prototype.index = origIndex;
      if (typeof origBulk === "function") Client.prototype.bulk = origBulk;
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
      Client.prototype.search = origSearch;
      if (typeof origIndex === "function") Client.prototype.index = origIndex;
      if (typeof origBulk === "function") Client.prototype.bulk = origBulk;
    }
  };
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  createElasticsearchInstrumentation
});
