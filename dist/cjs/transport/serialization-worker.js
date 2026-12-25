"use strict";
var import_worker_threads = require("worker_threads");
var import_zlib = require("zlib");
var import_security_scrubber = require("../processors/security-scrubber.js");
var import_sanitizer = require("../processors/sanitizer.js");
var import_safe_json = require("../utils/safe-json.js");
var import_resource_context = require("../utils/resource-context.js");
var import_wire_snapshot = require("./wire-snapshot.js");
let workerScrubber = null;
let currentPrivacyConfigJson = "";
function getOrCreateScrubber(config) {
  if (!config) return workerScrubber;
  try {
    const configJson = JSON.stringify(config);
    if (!workerScrubber || configJson !== currentPrivacyConfigJson) {
      currentPrivacyConfigJson = configJson;
      workerScrubber = import_security_scrubber.SecurityScrubber.initialize(config);
    }
  } catch {
    if (!workerScrubber) {
      workerScrubber = import_security_scrubber.SecurityScrubber.getInstance();
    }
  }
  return workerScrubber;
}
if (import_worker_threads.parentPort) {
  import_worker_threads.parentPort.on("message", (message) => {
    if (message?.type === "close") {
      process.exit(0);
      return;
    }
    const { id, events, route, timestamp, privacyConfig, compression, maxPayloadBytes, resource, canonicalMetadata } = message;
    try {
      let encoded;
      if (message.type === "prepared") {
        encoded = (0, import_wire_snapshot.encodeWire)(message.prepared);
      } else {
        let safeEvents = events;
        if (Array.isArray(events)) {
          const scrubber = getOrCreateScrubber(privacyConfig);
          if (scrubber) {
            safeEvents = scrubber.scrubBatch(events);
          } else {
            safeEvents = events.map((e) => (0, import_sanitizer.sanitizeEvent)(e));
          }
        }
        const cleanResource = resource ? (0, import_resource_context.sanitizeResourceAttributes)(resource, workerScrubber) : void 0;
        const wireEvents = cleanResource && Array.isArray(safeEvents) ? safeEvents.map((e) => (0, import_wire_snapshot.compactEventForWire)(e, cleanResource, canonicalMetadata)) : safeEvents;
        const payload = route ? { events: wireEvents, route, timestamp: timestamp ?? Date.now(), ...cleanResource ? { resource: cleanResource } : {} } : wireEvents;
        encoded = (0, import_safe_json.safeJsonStringify)(payload);
      }
      const originalSize = Buffer.byteLength(encoded);
      if (typeof maxPayloadBytes === "number" && maxPayloadBytes > 0 && originalSize > maxPayloadBytes) {
        try {
          import_worker_threads.parentPort.postMessage({ id, tooLarge: true, originalSize });
        } catch {
        }
        return;
      }
      let buffer = typeof encoded === "string" ? Buffer.from(encoded, "utf8") : encoded;
      let algorithm = "none";
      let compressedSize = originalSize;
      if (compression === "gzip") {
        buffer = (0, import_zlib.gzipSync)(buffer, { level: 1 });
        algorithm = "gzip";
        compressedSize = buffer.length;
      } else if (compression === "brotli") {
        buffer = (0, import_zlib.brotliCompressSync)(buffer, { params: { [import_zlib.constants.BROTLI_PARAM_QUALITY]: 1 } });
        algorithm = "brotli";
        compressedSize = buffer.length;
      }
      const ab = buffer.buffer instanceof ArrayBuffer && buffer.byteOffset === 0 && buffer.byteLength === buffer.buffer.byteLength ? buffer.buffer : Uint8Array.from(buffer).buffer;
      try {
        import_worker_threads.parentPort.postMessage(
          { id, buffer: Buffer.from(ab), algorithm, originalSize, compressedSize },
          [ab]
        );
      } catch (postErr) {
        try {
          import_worker_threads.parentPort.postMessage({ id, error: postErr instanceof Error ? postErr.message : String(postErr) });
        } catch {
        }
      }
    } catch (err) {
      try {
        import_worker_threads.parentPort.postMessage({ id, error: err instanceof Error ? err.message : String(err) });
      } catch {
      }
    }
  });
}
