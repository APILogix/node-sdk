"use strict";
const { pathToFileURL } = require('node:url');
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
var otel_suppress_exports = {};
__export(otel_suppress_exports, {
  withTracingSuppressed: () => withTracingSuppressed
});
module.exports = __toCommonJS(otel_suppress_exports);
var import_node_module = require("node:module");
var import_api = require("@opentelemetry/api");
var import_client = require("../core/client.js");
const import_meta = { url: pathToFileURL(__filename).href };
let cachedSuppressTracing = null;
function getSuppressTracing() {
  if (import_client.client.options?.mode === "light") return null;
  if (cachedSuppressTracing) return cachedSuppressTracing;
  try {
    const req = (0, import_node_module.createRequire)(import_meta.url);
    const core = req("@opentelemetry/core");
    cachedSuppressTracing = core.suppressTracing;
  } catch {
    return null;
  }
  return cachedSuppressTracing;
}
function withTracingSuppressed(fn) {
  const suppress = getSuppressTracing();
  if (!suppress) return fn();
  return import_api.context.with(suppress(import_api.context.active()), fn);
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  withTracingSuppressed
});
