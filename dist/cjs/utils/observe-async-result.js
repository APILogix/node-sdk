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
var observe_async_result_exports = {};
__export(observe_async_result_exports, {
  canInvokeAsyncHook: () => canInvokeAsyncHook,
  observeAsyncResult: () => observeAsyncResult
});
module.exports = __toCommonJS(observe_async_result_exports);
var import_logger = require("./logger.js");
const MAX_PENDING_EXTENSION_HOOKS = 4;
const pendingHookCalls = /* @__PURE__ */ new Map();
const warnedHookIds = /* @__PURE__ */ new Set();
function canInvokeAsyncHook(hookId) {
  const pending = pendingHookCalls.get(hookId) ?? 0;
  if (pending < MAX_PENDING_EXTENSION_HOOKS) return true;
  if (!warnedHookIds.has(hookId)) {
    warnedHookIds.add(hookId);
    (0, import_logger.getLogger)().warn("Skipping async extension hook because its pending-call limit was reached", {
      hookId,
      maxPending: MAX_PENDING_EXTENSION_HOOKS
    });
  }
  return false;
}
function observeAsyncResult(result, label, context = {}, hookId) {
  if (result === null || typeof result !== "object" && typeof result !== "function") return;
  let counted = false;
  try {
    const then = result.then;
    if (typeof then !== "function") return;
    if (hookId) {
      pendingHookCalls.set(hookId, (pendingHookCalls.get(hookId) ?? 0) + 1);
      counted = true;
    }
    const release = () => {
      if (!counted || !hookId) return;
      counted = false;
      const pending = pendingHookCalls.get(hookId) ?? 0;
      if (pending <= 1) {
        pendingHookCalls.delete(hookId);
        warnedHookIds.delete(hookId);
      } else {
        pendingHookCalls.set(hookId, pending - 1);
      }
    };
    void Promise.resolve(result).then(
      () => release(),
      (error) => {
        try {
          (0, import_logger.getLogger)().warn(`${label} rejected`, { ...context, error });
        } finally {
          release();
        }
      }
    ).catch(() => void 0);
  } catch (error) {
    if (counted && hookId) {
      const pending = pendingHookCalls.get(hookId) ?? 0;
      if (pending <= 1) {
        pendingHookCalls.delete(hookId);
        warnedHookIds.delete(hookId);
      } else {
        pendingHookCalls.set(hookId, pending - 1);
      }
    }
    try {
      (0, import_logger.getLogger)().warn(`${label} result could not be observed`, { ...context, error });
    } catch {
    }
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  canInvokeAsyncHook,
  observeAsyncResult
});
