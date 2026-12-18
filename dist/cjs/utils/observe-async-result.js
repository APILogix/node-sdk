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
  getAsyncHookStats: () => getAsyncHookStats,
  invokeAsyncHook: () => invokeAsyncHook,
  observeAsyncResult: () => observeAsyncResult,
  resetAsyncHooks: () => resetAsyncHooks
});
module.exports = __toCommonJS(observe_async_result_exports);
var import_logger = require("./logger.js");
var import_node_async_hooks = require("node:async_hooks");
const MAX_PENDING_EXTENSION_HOOKS = 4;
const MAX_QUEUED_EXTENSION_HOOKS = 1024;
const MAX_TOTAL_QUEUED_EXTENSION_HOOKS = 4096;
const hookStates = /* @__PURE__ */ new Map();
let overflowCount = 0;
let completedCount = 0;
let queuedCount = 0;
function invokeAsyncHook(hookId, invoke, label, context = {}) {
  let state = hookStates.get(hookId);
  if (!state) {
    state = { pending: 0, queue: [], active: true, warned: false };
    hookStates.set(hookId, state);
  }
  const job = { invoke: import_node_async_hooks.AsyncResource.bind(invoke), label, context };
  if (state.pending >= MAX_PENDING_EXTENSION_HOOKS) {
    if (state.queue.length < MAX_QUEUED_EXTENSION_HOOKS && queuedCount < MAX_TOTAL_QUEUED_EXTENSION_HOOKS) {
      state.queue.push(job);
      queuedCount++;
    } else {
      overflowCount++;
      if (!state.warned) {
        state.warned = true;
        warn("Async extension hook queue is full; callback dropped", {
          hookId,
          maxPending: MAX_PENDING_EXTENSION_HOOKS,
          maxQueued: MAX_QUEUED_EXTENSION_HOOKS,
          overflowCount,
          maxTotalQueued: MAX_TOTAL_QUEUED_EXTENSION_HOOKS
        });
      }
    }
    return;
  }
  startHook(hookId, state, job);
}
function startHook(hookId, state, job) {
  state.pending++;
  const release = () => {
    state.pending--;
    if (!state.active) return;
    completedCount++;
    const next = state.queue.shift();
    if (next) {
      queuedCount--;
      startHook(hookId, state, next);
    } else if (state.pending === 0) hookStates.delete(hookId);
    if (state.queue.length < MAX_QUEUED_EXTENSION_HOOKS) state.warned = false;
  };
  try {
    const result = job.invoke();
    const then = result != null && (typeof result === "object" || typeof result === "function") ? result.then : void 0;
    if (typeof then !== "function") {
      release();
      return;
    }
    void Promise.resolve(result).then(
      () => release(),
      (error) => {
        warn(`${job.label} rejected`, { ...job.context, error });
        release();
      }
    ).catch(() => void 0);
  } catch (error) {
    warn(`${job.label} failed`, { ...job.context, error });
    release();
  }
}
function getAsyncHookStats() {
  let pending = 0;
  let queued = 0;
  for (const state of hookStates.values()) {
    pending += state.pending;
    queued += state.queue.length;
  }
  return { pending, queued, completed: completedCount, overflow: overflowCount };
}
function resetAsyncHooks() {
  for (const state of hookStates.values()) {
    state.active = false;
    state.queue.length = 0;
  }
  hookStates.clear();
  overflowCount = 0;
  completedCount = 0;
  queuedCount = 0;
}
function observeAsyncResult(result, label, context = {}) {
  if (result === null || typeof result !== "object" && typeof result !== "function") return;
  try {
    if (typeof result.then !== "function") return;
    void Promise.resolve(result).catch((error) => warn(`${label} rejected`, { ...context, error }));
  } catch (error) {
    warn(`${label} result could not be observed`, { ...context, error });
  }
}
function warn(message, context) {
  try {
    (0, import_logger.getLogger)().warn(message, context);
  } catch {
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  getAsyncHookStats,
  invokeAsyncHook,
  observeAsyncResult,
  resetAsyncHooks
});
