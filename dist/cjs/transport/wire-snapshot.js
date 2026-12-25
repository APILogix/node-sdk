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
  canCompactEnvelope: () => canCompactEnvelope,
  compactEventForWire: () => compactEventForWire,
  encodeScrubbedBatch: () => encodeScrubbedBatch,
  encodeWire: () => encodeWire,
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
function asText(value) {
  return typeof value === "string" ? value : Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString("utf8");
}
function receiveWorkerEvent(source, policy, json) {
  if (typeof json !== "string" && json.length > MAX_SNAPSHOT_CHARS) json = asText(json);
  if (!source.eventId || json.length > MAX_SNAPSHOT_CHARS || source.type !== "request" && source.type !== "span" && source.type !== "trace") {
    return JSON.parse(asText(json));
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
  return packed.has(event) ? JSON.parse(asText(snapshots.get(event).json)) : event;
}
function restoreEvent(event) {
  if (packed.has(event)) {
    const value = JSON.parse(asText(snapshots.get(event).json));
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
function canCompactEnvelope(envelopeResource) {
  return Boolean(
    envelopeResource && (typeof envelopeResource["service.name"] === "string" || typeof envelopeResource["telemetry.sdk.name"] === "string")
  );
}
function resourceCoveredByEnvelope(evResource, envelopeResource) {
  if (!evResource || typeof evResource !== "object" || Array.isArray(evResource)) return false;
  const rec = evResource;
  const keys = Object.keys(rec);
  if (keys.length === 0) return true;
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (rec[k] !== envelopeResource[k]) return false;
  }
  return true;
}
function metadataCoveredByEnvelope(event, envelopeResource, canonicalMetadata) {
  const rawMeta = event["metadata"];
  if (!rawMeta || typeof rawMeta !== "object" || Array.isArray(rawMeta)) return false;
  const meta = rawMeta;
  if (canonicalMetadata && rawMeta !== canonicalMetadata) {
    for (const k of Object.keys(meta)) {
      if (meta[k] !== canonicalMetadata[k]) return false;
    }
  }
  const hasExplicitEnv = typeof event["environment"] === "string" && event["environment"].length > 0;
  if (!hasExplicitEnv && meta["environment"] !== envelopeResource["deployment.environment.name"]) return false;
  if (meta["serviceName"] !== void 0 && meta["serviceName"] !== envelopeResource["service.name"]) return false;
  if (meta["release"] !== void 0 && meta["release"] !== envelopeResource["service.version"]) return false;
  if (meta["serverName"] && meta["serverName"] !== envelopeResource["host.name"]) return false;
  if (meta["sdkName"] !== void 0 && meta["sdkName"] !== envelopeResource["telemetry.sdk.name"]) return false;
  if (meta["sdkVersion"] !== void 0 && meta["sdkVersion"] !== envelopeResource["telemetry.sdk.version"]) return false;
  const appName = meta["applicationName"];
  if (typeof appName === "string" && appName && appName !== "unknown-application" && appName !== envelopeResource["application.name"] && appName !== envelopeResource["service.name"]) return false;
  const appVersion = meta["applicationVersion"];
  if (typeof appVersion === "string" && appVersion && appVersion !== "0.0.0-unknown" && appVersion !== envelopeResource["application.version"] && appVersion !== envelopeResource["service.version"]) return false;
  if (meta["region"] && meta["region"] !== envelopeResource["cloud.region"]) return false;
  if (meta["cloudProvider"] && meta["cloudProvider"] !== envelopeResource["cloud.provider"]) return false;
  return true;
}
function compactEventForWire(event, envelopeResource, canonicalMetadata) {
  if (!event || typeof event !== "object" || !canCompactEnvelope(envelopeResource)) return event;
  const rec = event;
  const dropMeta = "metadata" in rec && metadataCoveredByEnvelope(rec, envelopeResource, canonicalMetadata);
  const dropResource = "resource" in rec && resourceCoveredByEnvelope(rec["resource"], envelopeResource);
  if (!dropMeta && !dropResource) return event;
  const out = { ...rec };
  if (dropMeta) delete out["metadata"];
  if (dropResource) delete out["resource"];
  return out;
}
function rememberScrubbed(event, policy, envelopeResource, canonicalMetadata) {
  if (event.type !== "request" && event.type !== "trace" && event.type !== "span") return;
  try {
    const wire = compactEventForWire(event, envelopeResource, canonicalMetadata);
    const json = JSON.stringify(wire);
    if (json && json.length <= MAX_SNAPSHOT_CHARS) snapshots.set(event, { policy, revision: policy.policyRevision, json });
  } catch {
  }
}
function snapshotBytes(event) {
  const json = snapshots.get(event)?.json;
  return typeof json === "string" ? json.length * 2 : json?.byteLength ?? 0;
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
  return '{"events":[' + parts.map(asText).join(",") + "]," + envelope.slice(1);
}
function encodeWire(batch) {
  const { parts, envelope } = batch;
  if (parts.length < 2 || batch.chars < 8192) return Buffer.from(assembleWire(batch));
  const start = '{"events":[';
  const end = "]," + envelope.slice(1);
  let size = start.length + parts.length - 1 + Buffer.byteLength(end);
  for (const part of parts) size += Buffer.byteLength(part);
  const bytes = Buffer.allocUnsafe(size);
  let offset = bytes.write(start);
  for (let i = 0; i < parts.length; i++) {
    if (i) bytes[offset++] = 44;
    const part = parts[i];
    if (typeof part === "string") offset += bytes.write(part, offset);
    else {
      bytes.set(part, offset);
      offset += part.length;
    }
  }
  offset += bytes.write(end, offset);
  if (offset !== size) throw new Error("Incomplete batch encoding");
  return bytes;
}
function encodeScrubbedBatch(events, policy, route, resource) {
  const prepared = prepareScrubbedBatch(events, policy, route, resource);
  return prepared && encodeWire(prepared);
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  assembleWire,
  canCompactEnvelope,
  compactEventForWire,
  encodeScrubbedBatch,
  encodeWire,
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
