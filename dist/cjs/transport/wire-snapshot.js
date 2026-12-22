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
var wire_snapshot_exports = {};
__export(wire_snapshot_exports, {
  assembleWire: () => assembleWire,
  encodeScrubbedBatch: () => encodeScrubbedBatch,
  packForQueue: () => packForQueue,
  packedBytes: () => packedBytes,
  prepareScrubbedBatch: () => prepareScrubbedBatch,
  receiveWorkerEvent: () => receiveWorkerEvent,
  rememberScrubbed: () => rememberScrubbed,
  restoreEvent: () => restoreEvent,
  snapshotBytes: () => snapshotBytes,
  snapshotEventForExit: () => snapshotEventForExit,
  snapshotJsonLength: () => snapshotJsonLength
});
module.exports = __toCommonJS(wire_snapshot_exports);
const snapshots = /* @__PURE__ */ new WeakMap();
const packed = /* @__PURE__ */ new WeakSet();
const MAX_SNAPSHOT_CHARS = 16384;
function receiveWorkerEvent(source, policy, json) {
  if (!source.eventId || json.length > MAX_SNAPSHOT_CHARS || source.type !== "request" && source.type !== "span" && source.type !== "trace") {
    return JSON.parse(json);
  }
  const record = { type: source.type, eventId: source.eventId };
  snapshots.set(record, { policy, revision: policy.policyRevision, json });
  packed.add(record);
  return record;
}
function packForQueue(event) {
  const snapshot = snapshots.get(event);
  if (!snapshot || !event.eventId || packed.has(event)) return event;
  const record = { type: event.type, eventId: event.eventId };
  snapshots.set(record, snapshot);
  packed.add(record);
  return record;
}
function packedBytes(event) {
  return packed.has(event) ? 256 + snapshotBytes(event) + 2 * (event.eventId?.length ?? 0) : 0;
}
function snapshotEventForExit(event) {
  return packed.has(event) ? JSON.parse(snapshots.get(event).json) : event;
}
function restoreEvent(event) {
  if (packed.has(event)) {
    const value = JSON.parse(snapshots.get(event).json);
    for (const key of Object.keys(value)) {
      if (key !== "__proto__" && key !== "constructor" && key !== "prototype") {
        ;
        event[key] = value[key];
      }
    }
    packed.delete(event);
  }
  return event;
}
function rememberScrubbed(event, policy) {
  if (event.type !== "request" && event.type !== "trace" && event.type !== "span") return;
  try {
    const json = JSON.stringify(event);
    if (json && json.length <= MAX_SNAPSHOT_CHARS) snapshots.set(event, { policy, revision: policy.policyRevision, json });
  } catch {
  }
}
function snapshotBytes(event) {
  return (snapshots.get(event)?.json.length ?? 0) * 2;
}
function snapshotJsonLength(event) {
  return snapshots.get(event)?.json.length ?? 0;
}
function prepareScrubbedBatch(events, policy, route, resource) {
  const parts = [];
  let chars = 0;
  for (const event of events) {
    const snapshot = snapshots.get(event);
    if (!snapshot || snapshot.policy !== policy || snapshot.revision !== policy.policyRevision) return;
    parts.push(snapshot.json);
    chars += snapshot.json.length;
  }
  const envelope = JSON.stringify({ route, timestamp: Date.now(), resource });
  return { parts, envelope, chars };
}
function assembleWire({ parts, envelope }) {
  return '{"events":[' + parts.join(",") + "]," + envelope.slice(1);
}
function encodeScrubbedBatch(events, policy, route, resource) {
  const prepared = prepareScrubbedBatch(events, policy, route, resource);
  return prepared && Buffer.from(assembleWire(prepared));
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  assembleWire,
  encodeScrubbedBatch,
  packForQueue,
  packedBytes,
  prepareScrubbedBatch,
  receiveWorkerEvent,
  rememberScrubbed,
  restoreEvent,
  snapshotBytes,
  snapshotEventForExit,
  snapshotJsonLength
});
