import { Worker } from 'worker_threads';
import { type CompressionAlgorithm } from '../utils/compression.js';
import type { PrivacyConfig } from '../types/config.js';
import type { EventMetadata } from '../types/event.js';
import { type WireParts } from './wire-snapshot.js';
export interface SerializeBatchOptions {
    readonly events: readonly unknown[];
    readonly route?: string | undefined;
    readonly timestamp?: number | undefined;
    readonly privacyConfig?: PrivacyConfig | undefined;
    readonly compression: CompressionAlgorithm;
    readonly maxPayloadBytes?: number | undefined;
    readonly resource?: Readonly<Record<string, unknown>> | undefined;
    readonly canonicalMetadata?: Readonly<EventMetadata> | undefined;
}
export interface SerializeBatchResult {
    readonly buffer: Buffer;
    readonly algorithm: CompressionAlgorithm;
    readonly originalSize: number;
    readonly compressedSize: number;
    readonly tooLarge?: boolean;
}
export declare class SerializationPool {
    private readonly poolSize;
    private workers;
    private workerEntries;
    private readyWorkers;
    private roundRobinIndex;
    private pendingRequests;
    private destroyed;
    private static instance;
    private nextId;
    private started;
    constructor(poolSize?: number);
    static readonly WORKER_OFFLOAD_THRESHOLD_BYTES: number;
    private static isLargeBatch;
    private startWorkers;
    private addWorker;
    private handleWorkerCrash;
    static initialize(poolSize?: number): void;
    static getInstance(): SerializationPool | null;
    /** @internal Diagnostic access for the local benchmark harness. */
    getWorkersForDiagnostics(): readonly Worker[];
    serialize(events: unknown, compression: CompressionAlgorithm): Promise<{
        buffer: Buffer;
        algorithm: CompressionAlgorithm;
        originalSize: number;
        compressedSize: number;
    }>;
    tryPrepared(prepared: WireParts, compression: CompressionAlgorithm, maxPayloadBytes: number, allowStartup?: boolean): Promise<SerializeBatchResult | undefined>;
    serializeBatch(options: SerializeBatchOptions): Promise<SerializeBatchResult>;
    private submit;
    private fallbackSerializeBatch;
    shutdown(): Promise<void>;
    static reset(): Promise<void>;
}
