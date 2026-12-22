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
var import_core = require("@opentelemetry/core");
var import_config_manager = require("../core/config-manager.js");
var import_defaults = require("../constants/defaults.js");
var import_safe_wrapper = require("./safe-wrapper.js");
const DNS_GUARD = /* @__PURE__ */ Symbol.for("pulse-sdk.patch.dns");
function internalHostname(hostname) {
  const host = String(hostname).toLowerCase().replace(/\.$/, "");
  const matches = (value) => {
    try {
      return Boolean(value && new URL(value).hostname.toLowerCase() === host);
    } catch {
      return false;
    }
  };
  if ([import_defaults.BACKEND_BASE_URL, process.env.SDK_BASE_URL, process.env.LYNKTRACE_ENDPOINT, process.env.LYNKTRACE_BASE_URL].some(matches)) return true;
  const routes = import_config_manager.ConfigManager.getCurrent()?.getConfigOrNull()?.transport.routes;
  return routes ? Object.values(routes).some((route) => matches(route.url)) : false;
}
function finish(span, error, value, family) {
  try {
    if (error) {
      span.recordException(error instanceof Error ? error : new Error(String(error)));
      span.setStatus({ code: import_api.SpanStatusCode.ERROR, message: error?.message ?? String(error) });
    } else {
      const values = Array.isArray(value) ? value : [value];
      const addresses = values.slice(0, 100).map((item) => typeof item === "object" && item !== null ? item.address ?? item.exchange ?? "" : item).filter((item) => item != null && item !== "");
      if (addresses.length) span.setAttribute("dns.address", addresses.map((item) => String(item).slice(0, 256)).join(","));
      if (family != null) span.setAttribute("dns.family", Number(family));
      else if (Array.isArray(value)) {
        const families = [...new Set(value.map((item) => item?.family).filter((item) => typeof item === "number"))];
        if (families.length) span.setAttribute("dns.family", families);
      }
      span.setStatus({ code: import_api.SpanStatusCode.OK });
    }
    span.end();
  } catch {
  }
}
function createDNSInstrumentation(enabled) {
  if (!enabled) return null;
  let active = true;
  let unpatch = () => {
  };
  const applied = (0, import_safe_wrapper.applyIdempotentPatch)(DNS_GUARD, () => {
    const unpatches = [];
    const bypass = (hostname) => !active || (0, import_core.isTracingSuppressed)(import_api.context.active()) || internalHostname(hostname);
    const start = (method, hostname) => import_api.trace.getTracer("@lynktrace/node-dns").startSpan(`dns.${method} ${hostname}`, {
      kind: import_api.SpanKind.CLIENT,
      attributes: { "dns.hostname": hostname, "dns.operation": method }
    });
    for (const method of ["lookup", "resolve", "resolve4", "resolve6"]) {
      const original = import_node_dns.default[method];
      const wrapped = function(hostname, ...args) {
        const callback = args[args.length - 1];
        if (bypass(hostname) || typeof callback !== "function") return original.apply(this, [hostname, ...args]);
        const span = start(method, hostname);
        const started = process.hrtime.bigint();
        args[args.length - 1] = function(...results) {
          const [error, value, family] = results;
          try {
            span.setAttribute("dns.duration_ms", Number(process.hrtime.bigint() - started) / 1e6);
          } catch {
          }
          finish(span, error, value, family);
          return callback.apply(this, results);
        };
        try {
          return original.apply(this, [hostname, ...args]);
        } catch (error) {
          finish(span, error);
          throw error;
        }
      };
      import_node_dns.default[method] = wrapped;
      unpatches.push(() => {
        if (import_node_dns.default[method] === wrapped) import_node_dns.default[method] = original;
      });
      const promises = import_node_dns.default.promises;
      const promiseOriginal = promises[method];
      if (typeof promiseOriginal === "function") {
        const promiseWrapped = function(hostname, ...args) {
          if (bypass(hostname)) return promiseOriginal.apply(this, [hostname, ...args]);
          const span = start(method, hostname);
          const started = process.hrtime.bigint();
          try {
            return Promise.resolve(promiseOriginal.apply(this, [hostname, ...args])).then((value) => {
              try {
                span.setAttribute("dns.duration_ms", Number(process.hrtime.bigint() - started) / 1e6);
              } catch {
              }
              finish(span, null, value?.address ?? value, value?.family);
              return value;
            }, (error) => {
              finish(span, error);
              throw error;
            });
          } catch (error) {
            finish(span, error);
            throw error;
          }
        };
        promises[method] = promiseWrapped;
        unpatches.push(() => {
          if (promises[method] === promiseWrapped) promises[method] = promiseOriginal;
        });
      }
    }
    let removed = false;
    unpatch = () => {
      if (removed) return;
      removed = true;
      for (const restore of unpatches) restore();
      delete globalThis[DNS_GUARD];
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
  createDNSInstrumentation
});
