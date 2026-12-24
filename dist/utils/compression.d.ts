export declare function getGzipConcurrencyState(): {
    active: number;
    queued: number;
    max: number;
};
export type CompressionAlgorithm = 'gzip' | 'brotli' | 'none';
/**
 * Compresses a buffer using gzip.
 * Uses Z_BEST_SPEED for minimal latency in hot paths and caps concurrent
 * libuv jobs so telemetry compression cannot starve other threadpool work.
 */
export declare function compressGzip(data: Buffer): Promise<Buffer>;
/**
 * Compresses a buffer using Brotli.
 * Quality 1 (fastest) for real-time use, sharing the bounded libuv slot queue
 * with gzip so concurrent compressions never starve the threadpool.
 */
export declare function compressBrotli(data: Buffer): Promise<Buffer>;
/**
 * Minimum payload size for compression to be worthwhile.
 * Below this threshold, compression overhead exceeds savings.
 */
export declare const MIN_COMPRESSION_BYTES = 1024;
/**
 * Compresses data using the specified algorithm.
 * Returns the original buffer if algorithm is 'none' or payload is too small.
 */
export declare function compress(data: Buffer | string | Uint8Array, algorithm: CompressionAlgorithm): Promise<{
    buffer: Buffer;
    algorithm: CompressionAlgorithm;
    originalSize: number;
    compressedSize: number;
}>;
/**
 * Returns the Content-Encoding header value for the given algorithm.
 */
export declare function contentEncoding(algorithm: CompressionAlgorithm): string | undefined;
/**
 * Standard alias for contentEncoding following get* convention.
 */
export declare const getContentEncoding: typeof contentEncoding;
