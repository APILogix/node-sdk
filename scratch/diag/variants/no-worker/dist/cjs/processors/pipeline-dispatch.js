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
var pipeline_dispatch_exports = {};
__export(pipeline_dispatch_exports, {
  closePipelineWorker: () => closePipelineWorker,
  dispatchPipeline: () => dispatchPipeline,
  pipelineStats: () => pipelineStats
});
module.exports = __toCommonJS(pipeline_dispatch_exports);
var import_node_worker_threads = require("node:worker_threads");
const import_meta = { url: pathToFileURL(__filename).href };
const inflight = /* @__PURE__ */ new Map();
let sent;
let queued;
let scheduled;
let worker;
let sequence = 0;
let retryAt = 0;
let pending = 0;
let reserved = 0;
const MAX_GENERAL_JOBS = 1024;
const MAX_SMALL_SPANS = 512;
let completed = 0;
let local = 0;
function pipelineStats() {
  return { pending, completed, local };
}
function closePipelineWorker() {
  const current = worker;
  worker = void 0;
  sent = void 0;
  if (current) void current.terminate().catch(() => {
  });
  const group = queued;
  queued = void 0;
  if (scheduled) clearImmediate(scheduled);
  scheduled = void 0;
  if (group) finish(group);
  for (const id of inflight.keys()) settle(id);
}
function finish(batch, results) {
  const { callbacks } = batch;
  reserved -= batch.reserved;
  pending -= callbacks.length;
  for (let i = 0; i < callbacks.length; i++) {
    const result = results?.[i] ?? void 0;
    if (result) completed++;
    else local++;
    callbacks[i](result);
  }
  if (!pending) worker?.unref();
}
function settle(id, results) {
  const batch = inflight.get(id);
  if (!batch) return;
  clearTimeout(batch.timer);
  inflight.delete(id);
  finish(batch, results);
}
function start() {
  const instance = new import_node_worker_threads.Worker(new URL("./pipeline-worker.js", import_meta.url), { execArgv: [] });
  const fail = () => {
    if (instance !== worker) return;
    retryAt = Date.now() + 3e4;
    closePipelineWorker();
  };
  instance.on("error", fail);
  instance.once("exit", fail);
  instance.on("message", ({ id, results }) => settle(id, results));
  return instance;
}
function send(group) {
  if (queued !== group) return;
  queued = void 0;
  if (scheduled) clearImmediate(scheduled);
  scheduled = void 0;
  const { policy, revision, metadata, events, labels, callbacks } = group;
  if (policy.policyRevision !== revision) return finish(group);
  const id = ++sequence;
  const timer = setTimeout(() => {
    retryAt = Date.now() + 3e4;
    closePipelineWorker();
  }, 5e3);
  inflight.set(id, { callbacks, timer, reserved: group.reserved });
  try {
    worker ??= start();
    worker.ref();
    const config = sent?.policy === policy && sent.revision === revision && sent.metadata === metadata && Object.isFrozen(metadata) ? void 0 : { privacy: policy.getPrivacyConfig(), metadata };
    worker.postMessage({ id, config, events, labels });
    if (config) sent = { policy, revision, metadata };
  } catch {
    if (!worker) retryAt = Date.now() + 3e4;
    settle(id);
  }
}
function dispatchPipeline(input, metadata, policy, smallOwnedSpan = false) {
  const useReserve = smallOwnedSpan && input.event.type === "span" && reserved < MAX_SMALL_SPANS;
  if (!useReserve && pending - reserved >= MAX_GENERAL_JOBS || Date.now() < retryAt) {
    local++;
    return;
  }
  if (queued && (queued.policy !== policy || queued.revision !== policy.policyRevision || queued.metadata !== metadata)) send(queued);
  if (!queued) {
    const group2 = { policy, revision: policy.policyRevision, metadata, events: [], labels: [], callbacks: [], reserved: 0 };
    queued = group2;
    scheduled = setImmediate(() => send(group2));
  }
  const group = queued;
  pending++;
  if (useReserve) {
    reserved++;
    group.reserved++;
  }
  return new Promise((resolve) => {
    group.events.push(input.event);
    group.labels.push(input.labels);
    group.callbacks.push(resolve);
    if (group.events.length === 64) send(group);
  });
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  closePipelineWorker,
  dispatchPipeline,
  pipelineStats
});
