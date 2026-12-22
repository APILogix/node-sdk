import type { PipelineBatch } from './pipeline-worker.js';
import type { SecurityScrubber } from './security-scrubber.js';
type Settings = {
    policy: SecurityScrubber;
    revision: number;
    metadata: NonNullable<PipelineBatch['config']>['metadata'];
};
export declare function pipelineStats(): {
    pending: number;
    completed: number;
    local: number;
};
export declare function closePipelineWorker(): void;
export declare function dispatchPipeline(input: {
    event: PipelineBatch['events'][number];
    labels?: object | undefined;
}, metadata: Settings['metadata'], policy: SecurityScrubber, smallOwnedSpan?: boolean): Promise<string | undefined> | undefined;
export {};
