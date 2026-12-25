/**
 * Pulse Metric Reader — custom MetricReader that exports OTel metrics
 * through the SDK's event processing pipeline.
 *
 * Separated from otel-adapter.ts for clean separation of concerns:
 * - This module: metric reading, transformation, export formatting
 * - otel-adapter.ts: OTel MeterProvider lifecycle, SDK compatibility wrappers
 */
import { MetricReader } from '@opentelemetry/sdk-metrics';
export interface AggregatedHistogramPoint {
    name: string;
    metricType: string;
    unit?: string | undefined;
    labels: Record<string, string>;
    timestamp: number;
    temporality?: 'delta' | 'cumulative' | undefined;
    isMonotonic?: boolean | undefined;
    resource?: Record<string, unknown> | undefined;
    count: number;
    sum: number;
    min: number;
    max: number;
    avg: number;
    buckets?: {
        scale: number;
        offset: number;
        positiveCounts: number[];
        negativeCounts?: number[];
        negativeOffset?: number;
        zeroThreshold?: number;
        zeroCount: number;
        boundaries?: number[];
    } | undefined;
}
/**
 * Custom MetricReader that collects metrics from the OTel MeterProvider
 * and routes them through the SDK's event processing pipeline.
 *
 * This ensures metrics get the same sanitization, plugin processing,
 * and transport resilience as all other SDK events.
 */
export declare class LynkTraceMetricReader extends MetricReader {
    private totalCollected;
    private totalDropped;
    private readonly omitResource;
    constructor(options?: {
        percentiles?: number[];
        omitResource?: boolean;
    });
    protected onForceFlush(): Promise<void>;
    protected onShutdown(): Promise<void>;
    /**
     * Collect metrics from the SDK and export through the event pipeline.
     */
    collectAndExport(internalTelemetry?: boolean): Promise<void>;
    private processMetricData;
    private dataPointToEvent;
    getStats(): {
        totalCollected: number;
        totalDropped: number;
    };
}
export declare function extractLabels(attributes: Record<string, unknown> | undefined): Record<string, string>;
