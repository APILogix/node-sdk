"use strict";
var import_worker_threads = require("worker_threads");
var import_zlib = require("zlib");
var import_security_scrubber = require("../processors/security-scrubber.js");
var import_sanitizer = require("../processors/sanitizer.js");
var import_safe_json = require("../utils/safe-json.js");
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
    const { id, events, route, timestamp, privacyConfig, compression, maxPayloadBytes } = message;
    try {
      let safeEvents = events;
      if (Array.isArray(events)) {
        const scrubber = getOrCreateScrubber(privacyConfig);
        if (scrubber) {
          safeEvents = scrubber.scrubBatch(events);
        } else {
          safeEvents = events.map((e) => (0, import_sanitizer.sanitizeEvent)(e));
        }
      }
      const payload = route ? { events: safeEvents, route, timestamp: timestamp ?? Date.now() } : safeEvents;
      const jsonStr = (0, import_safe_json.safeJsonStringify)(payload);
      const originalSize = Buffer.byteLength(jsonStr, "utf8");
      if (typeof maxPayloadBytes === "number" && maxPayloadBytes > 0 && originalSize > maxPayloadBytes) {
        try {
          import_worker_threads.parentPort.postMessage({ id, tooLarge: true, originalSize });
        } catch {
        }
        return;
      }
      let buffer = Buffer.from(jsonStr, "utf8");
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
      const ab = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
      try {
        import_worker_threads.parentPort.postMessage(
          { id, buffer: Buffer.from(ab), algorithm, originalSize, compressedSize },
          [ab]
        );
      } catch {
      }
    } catch (err) {
      try {
        import_worker_threads.parentPort.postMessage({ id, error: err instanceof Error ? err.message : String(err) });
      } catch {
      }
    }
  });
}
