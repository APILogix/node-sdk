"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);
var pipeline_worker_exports = {};
module.exports = __toCommonJS(pipeline_worker_exports);
var import_node_worker_threads = require("node:worker_threads");
var import_normalizer = require("./normalizer.js");
var import_security_scrubber = require("./security-scrubber.js");
var import_wire_snapshot = require("../transport/wire-snapshot.js");
let current;
const encoder = new TextEncoder();
const replies = import_node_worker_threads.workerData?.replies ?? import_node_worker_threads.parentPort;
import_node_worker_threads.parentPort?.on("message", ({ id, config, events, labels, sharedLabel }) => {
  if (config) {
    current = {
      policy: import_security_scrubber.SecurityScrubber.createIsolated(config.privacy),
      metadata: config.metadata,
      envelopeResource: config.envelopeResource
    };
  }
  if (!current) throw new Error("Missing pipeline worker configuration");
  const { policy, metadata, envelopeResource } = current;
  const results = events.map((event, index) => {
    try {
      const clean = policy.scrub((0, import_normalizer.normalizeEvent)(event, metadata));
      const resource = sharedLabel ?? labels?.[index];
      if (resource) Object.assign(clean, { resource });
      return JSON.stringify(envelopeResource ? (0, import_wire_snapshot.compactEventForWire)(clean, envelopeResource, metadata) : clean);
    } catch {
      return null;
    }
  });
  let length = 0;
  for (const result of results) length += result?.length ?? 0;
  if (length >= 65536) {
    const bytes = encoder.encode(results.join("\n"));
    replies.postMessage({ id, bytes }, [bytes.buffer]);
  } else {
    replies.postMessage({ id, results });
  }
});
