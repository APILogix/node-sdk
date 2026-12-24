import { PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics';
import type { SDKInitOptions } from '../types/config.js';
export declare function createOtlpMetricReader(options: NonNullable<SDKInitOptions['otlpMetrics']>): PeriodicExportingMetricReader;
