import type { SeverityLevel } from './severity.js';
import type { Breadcrumb } from './breadcrumb.js';
import type { ErrorClassification, ErrorMechanism } from './error.js';
export interface StackFrame {
    readonly filename: string;
    readonly function: string;
    readonly lineno?: number | undefined;
    readonly colno?: number | undefined;
    readonly inApp: boolean;
    readonly module?: string | undefined;
    readonly sourceContext?: {
        readonly pre: readonly string[];
        readonly line: string;
        readonly post: readonly string[];
    } | undefined;
}
/** Metadata attached to every event automatically by the SDK. */
export interface EventMetadata {
    readonly sdkName: string;
    readonly sdkVersion: string;
    /** Consuming application's package.json name (or an explicit override). */
    readonly applicationName: string;
    /** Consuming application's package.json version (or an explicit override). */
    readonly applicationVersion: string;
    /** Backend project identity. Sourced exclusively from `config.sdk.projectId`. */
    readonly projectId: string;
    readonly environment: string;
    /** Deployment release; retained separately from applicationVersion for compatibility. */
    readonly release: string;
    readonly serverName?: string;
    readonly region?: string | undefined;
    readonly cloudProvider?: string | undefined;
    readonly serviceName?: string | undefined;
    readonly serviceVersion?: string | undefined;
}
export interface RequestEvent {
    readonly type: 'request';
    eventId?: string;
    readonly requestId: string;
    readonly url: string;
    readonly method: string;
    readonly statusCode: number;
    readonly latency: number;
    readonly timestamp: number;
    readonly headers?: Readonly<Record<string, unknown>> | undefined;
    readonly query?: Readonly<Record<string, unknown>> | undefined;
    readonly body?: Readonly<Record<string, unknown>> | undefined;
    readonly bodySize?: number | undefined;
    readonly responseSize?: number | undefined;
    readonly userId?: string | null | undefined;
    readonly tenantId?: string | undefined;
    readonly sessionId?: string | undefined;
    readonly clientIp?: string | undefined;
    readonly userAgent?: string | undefined;
    readonly referer?: string | undefined;
    readonly route?: string | undefined;
    readonly traceId?: string | undefined;
    readonly spanId?: string | undefined;
    readonly metadata?: EventMetadata | undefined;
}
export interface ErrorEvent {
    readonly type: 'error';
    eventId?: string;
    readonly requestId?: string | undefined;
    readonly message: string;
    readonly name: string;
    readonly stack: readonly StackFrame[];
    readonly fingerprint: string;
    readonly timestamp: number;
    readonly severity: SeverityLevel;
    readonly statusCode?: number | undefined;
    readonly statusText?: string | undefined;
    readonly handled?: boolean | undefined;
    readonly method?: string | undefined;
    readonly route?: string | undefined;
    readonly url?: string | undefined;
    readonly context: Readonly<Record<string, unknown>>;
    readonly breadcrumbs?: readonly Breadcrumb[] | undefined;
    readonly traceId?: string | undefined;
    readonly spanId?: string | undefined;
    /**
     * How the error was captured — e.g. 'uncaughtException',
     * 'unhandledRejection', 'console.error', or 'manual' (developer API).
     * Lets the backend distinguish crash-path errors from explicit captures.
     */
    readonly mechanism?: ErrorMechanism | string | undefined;
    /**
     * Derived error classification flags for fast lookup and alerting rules.
     */
    readonly classification?: ErrorClassification | undefined;
    readonly occurrenceCount?: number | undefined;
    readonly metadata?: EventMetadata | undefined;
}
export interface MessageEvent {
    readonly type: 'message';
    eventId?: string;
    readonly message: string;
    readonly severity: SeverityLevel;
    readonly timestamp: number;
    readonly context?: Readonly<Record<string, unknown>> | undefined;
    readonly breadcrumbs?: readonly Breadcrumb[] | undefined;
    readonly traceId?: string | undefined;
    readonly spanId?: string | undefined;
    readonly metadata?: EventMetadata | undefined;
}
export type MetricType = 'counter' | 'gauge' | 'histogram';
export interface MetricEvent {
    readonly type: 'metric';
    eventId?: string;
    readonly metricName: string;
    readonly metricType: MetricType;
    readonly value: number;
    readonly unit?: string | undefined;
    readonly tags?: Readonly<Record<string, string>> | undefined;
    readonly timestamp: number;
    readonly metadata?: EventMetadata | undefined;
    readonly resource?: Readonly<Record<string, unknown>> | undefined;
    readonly temporality?: 'delta' | 'cumulative' | undefined;
    readonly isMonotonic?: boolean | undefined;
    readonly buckets?: unknown | undefined;
    readonly count?: number | undefined;
    readonly sum?: number | undefined;
    readonly min?: number | undefined;
    readonly max?: number | undefined;
    readonly p50?: number | undefined;
    readonly p75?: number | undefined;
    readonly p90?: number | undefined;
    readonly p95?: number | undefined;
    readonly p99?: number | undefined;
    readonly avg?: number | undefined;
    readonly rate?: number | undefined;
}
export interface SpanEventItem {
    readonly name: string;
    readonly timestamp: number;
    readonly attributes?: Readonly<Record<string, unknown>> | undefined;
}
export interface SpanLink {
    readonly traceId: string;
    readonly spanId: string;
}
export interface SpanEvent {
    readonly type: 'span';
    readonly tailSampled?: boolean | undefined;
    eventId?: string;
    readonly timestamp?: number;
    readonly requestId?: string | undefined;
    readonly sessionId?: string | undefined;
    readonly userId?: string | undefined;
    readonly tenantId?: string | undefined;
    readonly spanId: string;
    readonly traceId: string;
    readonly parentSpanId?: string | undefined;
    readonly name: string;
    readonly kind?: 'internal' | 'server' | 'client' | 'producer' | 'consumer' | undefined;
    readonly startTime: number;
    readonly endTime: number;
    readonly duration: number;
    /** Wall-clock time in this span's own code, excluding child spans. */
    readonly exclusiveDuration?: number | undefined;
    readonly status: 'ok' | 'error' | 'unset';
    readonly statusMessage?: string | undefined;
    readonly attributes?: Readonly<Record<string, unknown>> | undefined;
    readonly events?: readonly SpanEventItem[] | undefined;
    readonly links?: readonly SpanLink[] | undefined;
    readonly metadata?: EventMetadata | undefined;
    readonly resource?: Readonly<Record<string, unknown>> | undefined;
    /** Internal flag used by the SDK pipeline for shutdown drains. */
    readonly __lynktraceInternal?: boolean | undefined;
    /** @deprecated Legacy internal flag kept for backward compatibility */
    readonly __pulseInternal?: boolean | undefined;
}
/** Log event captured from console interception or explicit API. */
export interface LogEvent {
    readonly type: 'log';
    eventId?: string;
    readonly level: string;
    readonly message: string;
    readonly timestamp: number;
    readonly args?: readonly unknown[] | undefined;
    readonly requestId?: string | undefined;
    readonly traceId?: string | undefined;
    readonly spanId?: string | undefined;
    readonly metadata?: EventMetadata | undefined;
    /** Logger source name (e.g. 'console', 'winston', 'pino', 'custom') */
    readonly logger?: string | undefined;
    /** OpenTelemetry-compliant severity number (1-24) */
    readonly severityNumber?: number | undefined;
    /** Structured key-value attributes */
    readonly attributes?: Readonly<Record<string, unknown>> | undefined;
}
/** Profiling event containing CPU or heap profile data. */
export interface ProfileEvent {
    readonly type: 'profile';
    eventId?: string;
    readonly profileType: 'cpu' | 'heap';
    readonly requestId?: string | undefined;
    readonly traceId?: string | undefined;
    readonly spanId?: string | undefined;
    readonly startTime: number;
    readonly endTime: number;
    readonly duration: number;
    readonly profile: unknown;
    readonly timestamp: number;
    readonly metadata?: EventMetadata | undefined;
    readonly isContinuous?: boolean | undefined;
    readonly sampleRateHz?: number | undefined;
    readonly activeTraceIds?: readonly string[] | undefined;
}
/** Cron check-in event for monitoring scheduled jobs. */
export interface CronCheckInEvent {
    readonly type: 'cron_checkin';
    eventId?: string;
    readonly monitorSlug: string;
    readonly status: 'ok' | 'error' | 'in_progress';
    readonly timestamp: number;
    /** UTC ISO 8601 timestamp string for server clock drift reconciliation. */
    readonly timestampIso?: string | undefined;
    /** Client timestamp in UTC ISO 8601 (alias for clock reconciliation). */
    readonly clientTimestamp?: string | undefined;
    readonly duration?: number | undefined;
    readonly environment?: string | undefined;
    readonly metadata?: EventMetadata | undefined;
}
/** Aggregated span with reconstructed children hierarchy. */
export interface AggregatedSpanEvent {
    readonly spanId: string;
    readonly parentSpanId?: string | undefined;
    readonly name: string;
    readonly kind?: string | undefined;
    readonly startTime: number;
    readonly endTime: number;
    readonly duration: number;
    readonly exclusiveDuration?: number | undefined;
    readonly status: string;
    readonly statusMessage?: string | undefined;
    readonly attributes?: Readonly<Record<string, unknown>> | undefined;
    readonly events?: readonly SpanEventItem[] | undefined;
    readonly links?: readonly SpanLink[] | undefined;
    readonly children: readonly AggregatedSpanEvent[];
}
/**
 * Complete trace document with embedded span tree.
 * Emitted by the TraceAggregator when a root span arrives,
 * allowing the backend to receive ready-to-display trace waterfalls.
 */
export interface TraceEvent {
    readonly type: 'trace';
    readonly tailSampled?: boolean | undefined;
    readonly hasError?: boolean | undefined;
    readonly isSlow?: boolean | undefined;
    eventId?: string;
    readonly traceId: string;
    readonly rootSpan: AggregatedSpanEvent;
    readonly spanCount: number;
    readonly totalDuration: number;
    readonly timestamp?: number | undefined;
    /** True if the root span was never received (orphaned children). */
    readonly isPartial: boolean;
    readonly metadata?: EventMetadata | undefined;
    readonly requestId?: string | undefined;
    readonly sessionId?: string | undefined;
    readonly userId?: string | undefined;
    readonly tenantId?: string | undefined;
    /** Internal flag used by the SDK pipeline for shutdown drains. */
    readonly __lynktraceInternal?: boolean | undefined;
    /** @deprecated Legacy internal flag kept for backward compatibility */
    readonly __pulseInternal?: boolean | undefined;
}
/** Discriminated union of all event types. */
export type SDKEvent = RequestEvent | ErrorEvent | MessageEvent | MetricEvent | SpanEvent | TraceEvent | LogEvent | ProfileEvent | CronCheckInEvent;
/**
 * Legacy compat — the old Event type. Use SDKEvent for new code.
 * @deprecated Use SDKEvent instead.
 */
export type Event = SDKEvent | (Record<string, unknown> & {
    eventId?: string;
});
