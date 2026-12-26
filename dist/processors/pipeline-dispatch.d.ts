import { Worker } from 'node:worker_threads';
import type { PipelineBatch } from './pipeline-worker.js';
import type { SecurityScrubber } from './security-scrubber.js';
import type { WireFragment } from '../transport/wire-snapshot.js';
type Settings = {
    policy: SecurityScrubber;
    revision: number;
    metadata: NonNullable<PipelineBatch['config']>['metadata'];
    envelopeResource?: Readonly<Record<string, unknown>> | undefined;
};
export declare function pipelineStats(): {
    pending: number;
    completed: number;
    local: number;
};
/** @internal Diagnostic access for the local benchmark harness. */
export declare function getPipelineWorkerForDiagnostics(): Worker | undefined;
export declare function closePipelineWorker(preserveBackoff?: boolean): void;
export declare function warmPipelineWorker(policy: SecurityScrubber, metadata: Settings['metadata']): void;
export declare function dispatchWire(input: {
    event: PipelineBatch['events'][number];
    labels?: object | undefined;
}, metadata: Settings['metadata'], policy: SecurityScrubber, smallOwnedSpan?: boolean, envelopeResource?: Readonly<Record<string, unknown>>): Promise<WireFragment | undefined> | undefined;
export declare function dispatchPipeline(...args: Parameters<typeof dispatchWire>): Promise<string | undefined> | undefined;
export {};
