export declare function startCompressionDiagnostics(): void;
export declare function compressionStarted(): number | undefined;
export declare function compressionCompleted(start: number | undefined): void;
export declare function stopCompressionDiagnostics(): {
    batches: number;
    p50Ms: number;
    p95Ms: number;
    p99Ms: number;
    maxMs: number;
} | undefined;
