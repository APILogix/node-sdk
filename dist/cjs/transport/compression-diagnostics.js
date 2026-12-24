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
var compression_diagnostics_exports = {};
__export(compression_diagnostics_exports, {
  compressionCompleted: () => compressionCompleted,
  compressionStarted: () => compressionStarted,
  startCompressionDiagnostics: () => startCompressionDiagnostics,
  stopCompressionDiagnostics: () => stopCompressionDiagnostics
});
module.exports = __toCommonJS(compression_diagnostics_exports);
var import_node_perf_hooks = require("node:perf_hooks");
let histogram;
function startCompressionDiagnostics() {
  histogram = (0, import_node_perf_hooks.createHistogram)();
}
function compressionStarted() {
  return histogram ? performance.now() : void 0;
}
function compressionCompleted(start) {
  if (start !== void 0) histogram?.record(Math.max(1, Math.round((performance.now() - start) * 1e6)));
}
function stopCompressionDiagnostics() {
  const current = histogram;
  histogram = void 0;
  if (!current?.count) return void 0;
  return {
    batches: current.count,
    p50Ms: current.percentile(50) / 1e6,
    p95Ms: current.percentile(95) / 1e6,
    p99Ms: current.percentile(99) / 1e6,
    maxMs: current.max / 1e6
  };
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  compressionCompleted,
  compressionStarted,
  startCompressionDiagnostics,
  stopCompressionDiagnostics
});
