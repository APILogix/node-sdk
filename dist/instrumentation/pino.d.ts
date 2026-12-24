/**
 * Pino Logging Integration for LynkTrace Telemetry.
 *
 * Provides:
 * 1. `createPinoHooks()`: Captures structured arguments before serialization.
 * 2. `createPinoStream()`: Compatibility destination for serialized Pino output.
 * 3. `pinoTraceMixin()`: Canonical trace and span ID correlation.
 *
 * Usage:
 *   import pino from 'pino'
 *   import { createPinoHooks, pinoTraceMixin } from '@lynktrace/node'
 *
 *   const logger = pino({
 *     mixin: pinoTraceMixin,
 *     hooks: createPinoHooks(),
 *   })
 *
 * Choose hooks or the telemetry destination for a logger to avoid double capture.
 */
import { Writable } from 'node:stream';
export interface LynkTracePinoOptions {
    /** Minimum severity level to ingest */
    level?: string;
}
/**
 * Pino mixin function for automatic trace correlation.
 * Injects `trace_id` and `span_id` directly into Pino structured log records.
 */
export declare function pinoTraceMixin(): Record<string, string>;
export interface LynkTracePinoHooks {
    logMethod(this: any, args: any[], method: (...args: any[]) => any, level: number): any;
}
/** Pino's supported logMethod hook avoids JSON serialization/reparse for SDK capture. */
export declare function createPinoHooks(options?: LynkTracePinoOptions): LynkTracePinoHooks;
export declare class LynkTracePinoStream extends Writable {
    private readonly minimum;
    constructor(options?: LynkTracePinoOptions);
    _write(chunk: any, _encoding: BufferEncoding, callback: (error?: Error | null) => void): void;
}
export declare function createPinoStream(options?: LynkTracePinoOptions): LynkTracePinoStream;
