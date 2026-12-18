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
var failover_exports = {};
__export(failover_exports, {
  sendWithFallback: () => sendWithFallback,
  validFallback: () => validFallback
});
module.exports = __toCommonJS(failover_exports);
var import_proxy = require("../utils/proxy.js");
function validFallback(primary, secondary) {
  try {
    const from = new URL(primary);
    const to = new URL(secondary);
    return !to.username && !to.password && !to.search && !to.hash && to.origin !== from.origin && to.pathname === from.pathname && (to.protocol === "https:" || from.protocol === "http:" && to.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(to.hostname));
  } catch {
    return false;
  }
}
async function sendWithFallback(send, primary, secondary, init, signal, budgetMs, expected) {
  if (!validFallback(primary, secondary)) throw new Error("Invalid fallback route");
  const first = new AbortController();
  const timer = setTimeout(() => first.abort(), Math.max(1, Math.floor(budgetMs * 0.6)));
  timer.unref?.();
  let response;
  try {
    response = await send(primary, { ...init, signal: AbortSignal.any([signal, first.signal]), redirect: "manual" });
  } catch (error) {
    if (signal.aborted) throw error;
  } finally {
    clearTimeout(timer);
  }
  if (!response || response.status === 408 || response.status >= 500) {
    if (response?.headers.has("retry-after")) return response;
    void response?.body?.cancel().catch(() => {
    });
    signal.throwIfAborted();
    const dispatcher = (0, import_proxy.getProxyDispatcher)(secondary);
    response = await send(secondary, {
      method: init.method,
      headers: init.headers,
      body: init.body,
      signal,
      redirect: "manual",
      ...dispatcher ? { dispatcher } : {}
    });
  }
  if (expected !== void 0 && response.ok && (response.status !== 202 || response.headers.get("x-lynktrace-queued") !== String(expected))) {
    void response.body?.cancel().catch(() => {
    });
    throw new Error("Incomplete durable ingestion receipt");
  }
  return response;
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  sendWithFallback,
  validFallback
});
