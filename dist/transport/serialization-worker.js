import { parentPort } from 'worker_threads';
import { gzipSync, brotliCompressSync, constants as zlibConstants } from 'zlib';
import { SecurityScrubber } from '../processors/security-scrubber.js';
import { sanitizeEvent } from '../processors/sanitizer.js';
import { safeJsonStringify } from '../utils/safe-json.js';
import { sanitizeResourceAttributes } from '../utils/resource-context.js';
import { compactEventForWire, encodeWire } from './wire-snapshot.js';
let workerScrubber = null;
let currentPrivacyConfigJson = '';
function getOrCreateScrubber(config) {
    if (!config)
        return workerScrubber;
    try {
        const configJson = JSON.stringify(config);
        if (!workerScrubber || configJson !== currentPrivacyConfigJson) {
            currentPrivacyConfigJson = configJson;
            workerScrubber = SecurityScrubber.initialize(config);
        }
    }
    catch {
        if (!workerScrubber) {
            workerScrubber = SecurityScrubber.getInstance();
        }
    }
    return workerScrubber;
}
if (parentPort) {
    parentPort.on('message', (message) => {
        if (message?.type === 'close') {
            process.exit(0);
            return;
        }
        const { id, events, route, timestamp, privacyConfig, compression, maxPayloadBytes, resource, canonicalMetadata } = message;
        try {
            let encoded;
            if (message.type === 'prepared') {
                encoded = encodeWire(message.prepared);
            }
            else {
                let safeEvents = events;
                if (Array.isArray(events)) {
                    const scrubber = getOrCreateScrubber(privacyConfig);
                    if (scrubber) {
                        safeEvents = scrubber.scrubBatch(events);
                    }
                    else {
                        safeEvents = events.map(e => sanitizeEvent(e));
                    }
                }
                const cleanResource = resource ? sanitizeResourceAttributes(resource, workerScrubber) : undefined;
                const wireEvents = cleanResource && Array.isArray(safeEvents)
                    ? safeEvents.map(e => compactEventForWire(e, cleanResource, canonicalMetadata))
                    : safeEvents;
                const payload = route
                    ? { events: wireEvents, route, timestamp: timestamp ?? Date.now(), ...(cleanResource ? { resource: cleanResource } : {}) }
                    : wireEvents;
                encoded = safeJsonStringify(payload);
            }
            const originalSize = Buffer.byteLength(encoded);
            if (typeof maxPayloadBytes === 'number' && maxPayloadBytes > 0 && originalSize > maxPayloadBytes) {
                try {
                    parentPort.postMessage({ id, tooLarge: true, originalSize });
                }
                catch { }
                return;
            }
            let buffer = typeof encoded === 'string' ? Buffer.from(encoded, 'utf8') : encoded;
            let algorithm = 'none';
            let compressedSize = originalSize;
            if (compression === 'gzip') {
                buffer = gzipSync(buffer, { level: 1 });
                algorithm = 'gzip';
                compressedSize = buffer.length;
            }
            else if (compression === 'brotli') {
                buffer = brotliCompressSync(buffer, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 1 } });
                algorithm = 'brotli';
                compressedSize = buffer.length;
            }
            // Transfer unpooled ArrayBuffers directly; copy pooled slices or SharedArrayBuffers.
            const ab = buffer.buffer instanceof ArrayBuffer && buffer.byteOffset === 0 && buffer.byteLength === buffer.buffer.byteLength
                ? buffer.buffer
                : Uint8Array.from(buffer).buffer;
            try {
                parentPort.postMessage({ id, buffer: Buffer.from(ab), algorithm, originalSize, compressedSize }, [ab]);
            }
            catch (postErr) {
                try {
                    parentPort.postMessage({ id, error: postErr instanceof Error ? postErr.message : String(postErr) });
                }
                catch { }
            }
        }
        catch (err) {
            try {
                parentPort.postMessage({ id, error: err instanceof Error ? err.message : String(err) });
            }
            catch { }
        }
    });
}
