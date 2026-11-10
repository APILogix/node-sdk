"use strict";
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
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
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);
var dns_exports = {};
__export(dns_exports, {
  createDNSInstrumentation: () => createDNSInstrumentation
});
module.exports = __toCommonJS(dns_exports);
var import_node_dns = __toESM(require("node:dns"), 1);
var import_api = require("@opentelemetry/api");
var import_safe_wrapper = require("./safe-wrapper.js");
const DNS_GUARD = /* @__PURE__ */ Symbol.for("pulse-sdk.patch.dns");
function createDNSInstrumentation(enabled) {
  if (!enabled) return null;
  const origLookup = import_node_dns.default.lookup;
  let active = true;
  (0, import_safe_wrapper.applyIdempotentPatch)(DNS_GUARD, () => {
    import_node_dns.default.lookup = function pulseDnsLookup(hostname, options, callback) {
      if (!active) {
        return origLookup.apply(this, [hostname, options, callback]);
      }
      const actualCb = typeof options === "function" ? options : callback;
      const actualOpts = typeof options === "function" ? {} : options;
      const tracer = import_api.trace.getTracer("@lynktrace/node-dns");
      const startHr = process.hrtime.bigint();
      const span = tracer.startSpan(`dns.lookup ${hostname}`, {
        kind: import_api.SpanKind.CLIENT,
        attributes: {
          "dns.hostname": hostname
        }
      });
      const wrappedCallback = (err, address, family) => {
        try {
          const endHr = process.hrtime.bigint();
          const durationMs = Number(endHr - startHr) / 1e6;
          span.setAttribute("dns.duration_ms", Math.round(durationMs * 100) / 100);
          if (err) {
            span.recordException(err instanceof Error ? err : new Error(String(err)));
            span.setStatus({ code: import_api.SpanStatusCode.ERROR, message: err.message });
          } else {
            if (address) span.setAttribute("dns.address", String(address));
            if (family) span.setAttribute("dns.family", Number(family));
            span.setStatus({ code: import_api.SpanStatusCode.OK });
          }
          span.end();
        } catch {
        }
        if (typeof actualCb === "function") {
          actualCb(err, address, family);
        }
      };
      if (typeof options === "function") {
        return origLookup.call(this, hostname, wrappedCallback);
      }
      return origLookup.call(this, hostname, actualOpts, wrappedCallback);
    };
    return () => {
      import_node_dns.default.lookup = origLookup;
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
      import_node_dns.default.lookup = origLookup;
    }
  };
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  createDNSInstrumentation
});
