import { type SpanProcessor } from '@opentelemetry/sdk-trace-base';
import type { SDKInitOptions } from '../types/config.js';
export declare function createOtlpSpanProcessor(options: NonNullable<SDKInitOptions['otlpTraces']>): SpanProcessor;
