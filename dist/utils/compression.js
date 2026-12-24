import { promisify } from 'util';
import { gzip as gzipCb, brotliCompress as brotliCb, constants } from 'zlib';
const gzipAsync = promisify(gzipCb);
const brotliAsync = promisify(brotliCb);
const MAX_CONCURRENT_COMPRESSIONS = 2;
let activeCompressions = 0;
const compressionWaiters = [];
export function getGzipConcurrencyState() {
    return { active: activeCompressions, queued: compressionWaiters.length, max: MAX_CONCURRENT_COMPRESSIONS };
}
async function withCompressionSlot(fn) {
    if (activeCompressions >= MAX_CONCURRENT_COMPRESSIONS) {
        await new Promise(resolve => {
            compressionWaiters.push(resolve);
        });
    }
    else {
        activeCompressions++;
    }
    try {
        return await fn();
    }
    finally {
        const next = compressionWaiters.shift();
        // Hand the occupied slot directly to the next waiter. A new caller
        // cannot acquire it while the resumed waiter is still a queued microtask.
        if (next)
            next();
        else
            activeCompressions--;
    }
}
/**
 * Compresses a buffer using gzip.
 * Uses Z_BEST_SPEED for minimal latency in hot paths and caps concurrent
 * libuv jobs so telemetry compression cannot starve other threadpool work.
 */
export async function compressGzip(data) {
    return withCompressionSlot(async () => {
        // Each output chunk requires another libuv completion. Allow a typical
        // telemetry batch to finish in one pass even when the loop is busy.
        const chunkSize = Math.max(16_384, Math.min(262_144, Math.ceil(data.length / 4)));
        return await gzipAsync(data, { level: constants.Z_BEST_SPEED, chunkSize });
    });
}
/**
 * Compresses a buffer using Brotli.
 * Quality 1 (fastest) for real-time use, sharing the bounded libuv slot queue
 * with gzip so concurrent compressions never starve the threadpool.
 */
export async function compressBrotli(data) {
    return withCompressionSlot(async () => {
        const chunkSize = Math.max(16_384, Math.min(262_144, Math.ceil(data.length / 4)));
        return await brotliAsync(data, {
            chunkSize,
            params: {
                [constants.BROTLI_PARAM_QUALITY]: 1,
                [constants.BROTLI_PARAM_SIZE_HINT]: data.length,
            },
        });
    });
}
/**
 * Minimum payload size for compression to be worthwhile.
 * Below this threshold, compression overhead exceeds savings.
 */
export const MIN_COMPRESSION_BYTES = 1024;
/**
 * Compresses data using the specified algorithm.
 * Returns the original buffer if algorithm is 'none' or payload is too small.
 */
export async function compress(data, algorithm) {
    let fallbackStr = '';
    if (data != null && typeof data !== 'string' && !Buffer.isBuffer(data) && !(data instanceof Uint8Array)) {
        try {
            fallbackStr = String(data);
        }
        catch {
            fallbackStr = '';
        }
    }
    const buf = Buffer.isBuffer(data)
        ? data
        : typeof data === 'string'
            ? Buffer.from(data, 'utf8')
            : data instanceof Uint8Array
                ? Buffer.from(data.buffer, data.byteOffset, data.byteLength)
                : data == null
                    ? Buffer.alloc(0)
                    : Buffer.from(fallbackStr, 'utf8');
    const originalSize = buf.length;
    if (algorithm === 'none' || originalSize < MIN_COMPRESSION_BYTES) {
        return { buffer: buf, algorithm: 'none', originalSize, compressedSize: originalSize };
    }
    const compressor = algorithm === 'brotli' ? compressBrotli : compressGzip;
    const buffer = await compressor(buf);
    // Only use compression if it actually reduced size
    if (buffer.length >= originalSize) {
        return { buffer: buf, algorithm: 'none', originalSize, compressedSize: originalSize };
    }
    return { buffer, algorithm, originalSize, compressedSize: buffer.length };
}
/**
 * Returns the Content-Encoding header value for the given algorithm.
 */
export function contentEncoding(algorithm) {
    switch (algorithm) {
        case 'gzip':
            return 'gzip';
        case 'brotli':
            return 'br';
        case 'none':
            return undefined;
    }
}
/**
 * Standard alias for contentEncoding following get* convention.
 */
export const getContentEncoding = contentEncoding;
