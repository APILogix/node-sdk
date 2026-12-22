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
var http_lifecycle_guard_exports = {};
__export(http_lifecycle_guard_exports, {
  installHttpLifecycleGuard: () => installHttpLifecycleGuard,
  isOtelInstrumentationError: () => isOtelInstrumentationError,
  uninstallHttpLifecycleGuard: () => uninstallHttpLifecycleGuard
});
module.exports = __toCommonJS(http_lifecycle_guard_exports);
var import_node_http = __toESM(require("node:http"), 1);
var import_logger = require("../utils/logger.js");
const GUARD_SYMBOL = /* @__PURE__ */ Symbol.for("lynktrace.http-lifecycle-guard.installed");
const GUARD_SYMBOL_LEGACY = /* @__PURE__ */ Symbol.for("pulse-sdk.http-lifecycle-guard.installed");
const ORIGINAL_EMIT = /* @__PURE__ */ Symbol.for("lynktrace.http-lifecycle-guard.original-emit");
const ORIGINAL_EMIT_LEGACY = /* @__PURE__ */ Symbol.for("pulse-sdk.http-lifecycle-guard.original-emit");
function isOtelInstrumentationError(err) {
  if (!(err instanceof TypeError)) return false;
  const message = err.message || "";
  const isNullPropertyError = message.includes("Cannot read properties of null") || message.includes("Cannot read property") || message.includes("of null") || message.includes("of undefined");
  if (!isNullPropertyError) {
    return false;
  }
  const stack = err.stack || "";
  const hasOtelHttpFrame = stack.includes("@opentelemetry/instrumentation-http") || stack.includes("instrumentation-http") || stack.includes("HttpInstrumentation");
  if (!hasOtelHttpFrame) {
    return false;
  }
  const stackLines = stack.split("\n");
  let throwSiteFrame = null;
  for (let i = 1; i < stackLines.length; i++) {
    const line = stackLines[i].trim();
    if (!line.startsWith("at ")) continue;
    if (line.includes("(node:events") || line.includes("node:internal/process") || line.includes("node:internal/task_queues")) {
      continue;
    }
    throwSiteFrame = line;
    break;
  }
  if (throwSiteFrame) {
    const isThrowInOtel = throwSiteFrame.includes("@opentelemetry/instrumentation-http") || throwSiteFrame.includes("instrumentation-http") || throwSiteFrame.includes("HttpInstrumentation");
    if (!isThrowInOtel) {
      return false;
    }
  }
  const hasOtelMethod = stack.includes("getIncomingRequestAttributes") || stack.includes("getOutgoingRequestAttributes") || stack.includes("_traceClientRequest") || stack.includes("_onServerResponseFinish") || stack.includes("_closeHttpSpan") || stack.includes("setSpanWithError") || stack.includes("HttpInstrumentation");
  const hasOtelProperty = message.includes("reading 'res'") || message.includes("reading 'statusCode'") || message.includes("reading 'socket'") || message.includes("reading 'remoteAddress'") || message.includes("reading 'headers'") || message.includes("reading 'encrypted'");
  return hasOtelMethod && hasOtelProperty;
}
function installHttpLifecycleGuard() {
  const g = globalThis;
  if (g[GUARD_SYMBOL] || g[GUARD_SYMBOL_LEGACY]) return;
  g[GUARD_SYMBOL] = true;
  g[GUARD_SYMBOL_LEGACY] = true;
  const originalEmit = import_node_http.default.ClientRequest.prototype.emit;
  g[ORIGINAL_EMIT] = originalEmit;
  g[ORIGINAL_EMIT_LEGACY] = originalEmit;
  import_node_http.default.ClientRequest.prototype.emit = function(...args) {
    const event = args[0];
    if (event === "close" || event === "error") {
      try {
        return Reflect.apply(originalEmit, this, args);
      } catch (err) {
        if (err instanceof Error && isOtelInstrumentationError(err)) {
          return true;
        }
        throw err;
      }
    }
    return Reflect.apply(originalEmit, this, args);
  };
  (0, import_logger.getLogger)().debug("HTTP lifecycle guard installed (ClientRequest.emit patched)");
}
function uninstallHttpLifecycleGuard() {
  const g = globalThis;
  if (!g[GUARD_SYMBOL] && !g[GUARD_SYMBOL_LEGACY]) return;
  const originalEmit = g[ORIGINAL_EMIT] ?? g[ORIGINAL_EMIT_LEGACY];
  if (originalEmit) {
    import_node_http.default.ClientRequest.prototype.emit = originalEmit;
  }
  delete g[GUARD_SYMBOL];
  delete g[GUARD_SYMBOL_LEGACY];
  delete g[ORIGINAL_EMIT];
  delete g[ORIGINAL_EMIT_LEGACY];
  (0, import_logger.getLogger)().debug("HTTP lifecycle guard removed (ClientRequest.emit restored)");
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  installHttpLifecycleGuard,
  isOtelInstrumentationError,
  uninstallHttpLifecycleGuard
});
