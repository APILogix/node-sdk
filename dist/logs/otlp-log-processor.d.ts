import type { SDKInitOptions } from '../types/config.js';
import type { LogEvent } from '../types/event.js';
export interface OtlpLogPipeline {
    emit(event: LogEvent): void;
    forceFlush(): Promise<void>;
    shutdown(): Promise<void>;
}
export declare function createOtlpLogPipeline(options: NonNullable<SDKInitOptions['otlpLogs']>, resourceAttributes: Readonly<Record<string, string | number | boolean>>): OtlpLogPipeline;
