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
  dispatchWire: () => dispatchWire,
  getPipelineWorkerForDiagnostics: () => getPipelineWorkerForDiagnostics,
  pipelineStats: () => pipelineStats,
  warmPipelineWorker: () => warmPipelineWorker
});
module.exports = __toCommonJS(pipeline_dispatch_exports);
var import_node_worker_threads = require("node:worker_threads");
const import_meta = { url: pathToFileURL(__filename).href };
const inflight = /* @__PURE__ */ new Map();
let sent;
let queued;
let scheduled;
let worker;
let replies;
let sequence = 0;
let retryAt = 0;
let pending = 0;
let reserved = 0;
const MAX_GENERAL_JOBS = 1024;
const MAX_SMALL_SPANS = 512;
const COALESCE_MS = 4;
const IDLE_WORKER_TTL_MS = 3e4;
let idleTimer;
let completed = 0;
let local = 0;
function pipelineStats() {
  return { pending, completed, local };
}
function getPipelineWorkerForDiagnostics() {
  return worker;
}
function closePipelineWorker(preserveBackoff = false) {
  if (!preserveBackoff) retryAt = 0;
  clearIdleTimer();
  const current = worker;
  worker = void 0;
  replies?.close();
  replies = void 0;
  sent = void 0;
  if (current) void current.terminate().catch(() => {
  });
  const group = queued;
  queued = void 0;
  if (scheduled) clearTimeout(scheduled);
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
  if (!pending) releaseIdleWorker();
}
function clearIdleTimer() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = void 0;
}
function releaseIdleWorker() {
  const idleWorker = worker;
  if (!idleWorker || idleTimer) return;
  idleWorker.unref();
  idleTimer = setTimeout(() => {
    idleTimer = void 0;
    if (worker === idleWorker && pending === 0) closePipelineWorker();
  }, IDLE_WORKER_TTL_MS);
  idleTimer.unref();
}
function settle(id, results) {
  const batch = inflight.get(id);
  if (!batch) return;
  clearTimeout(batch.timer);
  inflight.delete(id);
  finish(batch, results);
}
function receive({ id, results, bytes }) {
  if (!bytes) return settle(id, results);
  const batch = inflight.get(id);
  if (!batch) return;
  const lines = [];
  let start2 = 0;
  for (let i = 0; i < batch.callbacks.length; i++) {
    const next = bytes.indexOf(10, start2);
    if (next === -1 !== (i === batch.callbacks.length - 1)) return settle(id);
    const end = next === -1 ? bytes.length : next;
    lines.push(end === start2 ? null : bytes.slice(start2, end));
    start2 = end + 1;
  }
  settle(id, lines);
}
function collectReadyBatch() {
  if (!replies) return;
  const ready = (0, import_node_worker_threads.receiveMessageOnPort)(replies);
  if (ready) receive(ready.message);
}
function start() {
  const { port1, port2 } = new import_node_worker_threads.MessageChannel();
  let instance;
  try {
    instance = new import_node_worker_threads.Worker(new URL("./pipeline-worker.js", import_meta.url), {
      execArgv: [],
      workerData: { replies: port2 },
      transferList: [port2]
    });
  } catch (err) {
    port1.close();
    port2.close();
    throw err;
  }
  replies = port1;
  port1.on("message", receive);
  port1.unref();
  const fail = () => {
    if (instance !== worker) return;
    retryAt = Date.now() + 3e4;
    closePipelineWorker(true);
  };
  instance.on("error", fail);
  instance.once("exit", fail);
  return instance;
}
function warmPipelineWorker(policy, metadata) {
  if (worker || Date.now() < retryAt) return;
  try {
    worker = start();
    releaseIdleWorker();
    worker.postMessage({
      id: 0,
      config: { privacy: policy.getPrivacyConfig(), metadata },
      events: []
    });
    if (Object.isFrozen(metadata)) sent = { policy, revision: policy.policyRevision, metadata };
  } catch {
    closePipelineWorker();
  }
}
function send(group) {
  if (queued !== group) return;
  queued = void 0;
  if (scheduled) clearTimeout(scheduled);
  scheduled = void 0;
  const { policy, revision, metadata, envelopeResource, events, labels, sharedLabel, callbacks } = group;
  if (policy.policyRevision !== revision) return finish(group);
  const id = ++sequence;
  const timer = setTimeout(() => {
    retryAt = Date.now() + 3e4;
    closePipelineWorker(true);
  }, 5e3);
  inflight.set(id, { callbacks, timer, reserved: group.reserved });
  try {
    worker ??= start();
    worker.ref();
    const config = sent?.policy === policy && sent.revision === revision && sent.metadata === metadata && sent.envelopeResource === envelopeResource && Object.isFrozen(metadata) ? void 0 : { privacy: policy.getPrivacyConfig(), metadata, ...envelopeResource ? { envelopeResource } : {} };
    const message = labels ? { id, config, events, labels } : sharedLabel ? { id, config, events, sharedLabel } : { id, config, events };
    worker.postMessage(message);
    if (config) sent = { policy, revision, metadata, envelopeResource };
  } catch {
    if (!worker) retryAt = Date.now() + 3e4;
    settle(id);
  }
}
function dispatchWire(input, metadata, policy, smallOwnedSpan = false, envelopeResource) {
  if (pending >= 256 && (!queued || pending - reserved >= MAX_GENERAL_JOBS)) collectReadyBatch();
  const useReserve = smallOwnedSpan && input.event.type === "span" && reserved < MAX_SMALL_SPANS;
  if (!useReserve && pending - reserved >= MAX_GENERAL_JOBS || Date.now() < retryAt) {
    local++;
    return;
  }
  if (queued && (queued.policy !== policy || queued.revision !== policy.policyRevision || queued.metadata !== metadata || queued.envelopeResource !== envelopeResource)) send(queued);
  if (!queued) {
    const group2 = { policy, revision: policy.policyRevision, metadata, envelopeResource, events: [], labels: void 0, sharedLabel: void 0, hasLabels: false, callbacks: [], reserved: 0 };
    queued = group2;
    scheduled = setTimeout(() => send(group2), COALESCE_MS);
  }
  const group = queued;
  clearIdleTimer();
  pending++;
  if (useReserve) {
    reserved++;
    group.reserved++;
  }
  return new Promise((resolve) => {
    const count = group.events.length;
    group.events.push(input.event);
    const label = input.labels;
    if (group.labels) {
      group.labels.push(label);
    } else if (count === 0) {
      if (label !== void 0) {
        group.hasLabels = true;
        group.sharedLabel = label;
      }
    } else if (label !== group.sharedLabel || label !== void 0 !== group.hasLabels) {
      const mixed = new Array(count);
      if (group.hasLabels) mixed.fill(group.sharedLabel);
      mixed.push(label);
      group.labels = mixed;
      group.sharedLabel = void 0;
    }
    group.callbacks.push(resolve);
    if (group.events.length === 64) send(group);
  });
}
function dispatchPipeline(...args) {
  return dispatchWire(...args)?.then((value) => value instanceof Uint8Array ? Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString("utf8") : value);
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  closePipelineWorker,
  dispatchPipeline,
  dispatchWire,
  getPipelineWorkerForDiagnostics,
  pipelineStats,
  warmPipelineWorker
});
