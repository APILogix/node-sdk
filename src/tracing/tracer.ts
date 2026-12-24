/**
 * LynkTrace SDK Tracer — enterprise-grade distributed tracing built on OpenTelemetry.
 *
 * Architecture (v3.0):
 *   LynkTraceTracer → OTel NodeTracerProvider → AggregatorSpanProcessor → SDK EventPipeline
 *
 * Design principles:
 *   - OTel owns: span lifecycle, context propagation, sampling, instrumentation
 *   - SDK owns: span export → event pipeline, transport, batching, enrichment
 *   - LynkTraceSpan is a THIN wrapper — zero duplicated state
 *   - All enrichment (tenant, session, SDK metadata) happens in the exporter,
 *     not in LynkTraceSpan or at span creation time
 *   - Centralized SDK name/version constants (no hardcoded strings)
 */

import {
    trace as otelTrace,
    type Tracer,
    type Span,
    type SpanOptions as OTelSpanOptions,
    SpanKind,
    type Attributes,
    type Context,
    context as otelContext,
    propagation,
    ROOT_CONTEXT,
    INVALID_SPAN_CONTEXT,
} from '@opentelemetry/api'
import {
    computeExclusiveDuration,
    spanDurationTracker,
} from './span-duration.js'
import { getTraceAggregator, resetTraceAggregator, SPAN_RETAINED_BYTES } from './trace-aggregator.js'
import { createRequire } from 'node:module'
import type { NodeTracerProvider } from '@opentelemetry/sdk-trace-node'
import type { ReadableSpan, SpanProcessor } from '@opentelemetry/sdk-trace-base'
import { resourceFromAttributes } from '@opentelemetry/resources'
import {
    ATTR_SERVICE_NAME,
    ATTR_SERVICE_VERSION,
    ATTR_DEPLOYMENT_ENVIRONMENT_NAME,
} from '@opentelemetry/semantic-conventions'
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks'
import { EventEmitter } from 'node:events'
import { otelBoundEmitters } from '../instrumentation/event-emitter-patch.js'
import type { SdkIdentityConfig } from '../types/config.js'
import {
    W3CTraceContextPropagator,
    CompositePropagator,
    W3CBaggagePropagator,
} from '@opentelemetry/core'
import { TRACING_DEFAULTS } from '../constants/internal-defaults.js'
import { LynkTraceSpan, boundSpanAttributes, type SpanOptions, type SpanLink, type SpanKindName } from './span.js'
import { runtimeModules } from '../core/runtime-modules.js'
import { getLogger } from '../utils/logger.js'
import { generateId } from '../utils/uuid.js'
import type { RemoteConfigResponse, SDKInitOptions } from '../types/config.js'
import { processFinishedSpan, drainPendingEventProcessing, getPipelineHeadroom, rememberSpanAttributes } from '../core/event-pipeline.js'
import {
    getRequestContext,
    LYNKTRACE_CONTEXT_ATTRIBUTES,
    PULSE_CONTEXT_ATTRIBUTES,
    createContextStore,
    withContext,
} from '../core/context.js'
import { costGovernor } from '../utils/cost-governor.js'
import { loadShedder } from '../transport/load-shedder.js'
import type { ResourceAttributes } from '../utils/resource-detector.js'
import { sanitizeResourceAttributes } from '../utils/resource-context.js'
import { ConfigManager } from '../core/config-manager.js'
import { SamplingEngine } from '../core/sampling-engine.js'
import { SecurityScrubber } from '../processors/security-scrubber.js'
import { EntitlementGate } from '../core/entitlement-gate.js'
import { LEGACY_TO_STABLE_ATTRIBUTE } from './semantic-attributes.js'
const EMPTY_SPAN_ITEMS: readonly never[] = Object.freeze([])
import os from 'node:os'

import { SDK_NAME, SDK_VERSION } from '../constants/version.js'

// ─── State ──────────────────────────────────────────────────────────────────

let provider: NodeTracerProvider | null = null
let tracer: Tracer | null = null
const noopTracer: Tracer | null = null
let initialized = false
let ownsProvider = false
let attachedProcessors: SpanProcessor[] = []
let localTailSamplingActive = true

/** True when TracerProvider is retaining unsampled spans locally for tail sampling. */
export function isLocalTailSamplingEnabled(): boolean {
    return localTailSamplingActive
}
const TRACER_PROVIDER_SYMBOL = Symbol.for('lynktrace.otel.tracer-provider')
const LEGACY_TRACER_PROVIDER_SYMBOL = Symbol.for('pulse-sdk.otel.tracer-provider')

function getExistingGlobalProvider(): any | null {
    const tp = otelTrace.getTracerProvider()
    if (!tp) return null
    const delegate = typeof (tp as any).getDelegate === 'function' ? (tp as any).getDelegate() : tp
    if (!delegate || delegate.constructor?.name === 'NoopTracerProvider') {
        return null
    }
    return delegate
}

/**
 * Build a non-recording LynkTraceSpan. Used when the tracer is not initialized,
 * when span creation fails, and when the `customSpans` entitlement is
 * revoked — in every case the caller gets a span object it can safely call
 * `end()` / `setAttribute()` on, but nothing is recorded or exported.
 */
function createNoopSpan(_name?: string): LynkTraceSpan {
    return new LynkTraceSpan(otelTrace.wrapSpanContext(INVALID_SPAN_CONTEXT))
}

/**
 * Custom developer spans are gated by the `customSpans` entitlement.
 * Revoked ⇒ every custom span API returns a non-recording noop span.
 * Automatic instrumentation is unaffected (it uses the OTel tracer
 * directly, not these developer-facing wrappers).
 */
function areCustomSpansAllowed(): boolean {
    return EntitlementGate.isAllowed('customSpans')
}

// ─── Span Exporter → SDK Event Pipeline ─────────────────────────────────────

/**
 * Span processor that routes finished spans through the SDK's
 * event processing pipeline.
 *
 * This is where ALL Pulse-specific enrichment happens:
 * - SDK metadata (name, version, service, environment)
 * - Tenant/session correlation from request context
 * - Cost governance (span-per-trace limits)
 * - Span → event transformation
 *
 * The OTel ReadableSpan is the SINGLE SOURCE OF TRUTH.
 */
// Only the resource built from our own static provider labels can be reused.
// External providers may supply mutable or asynchronously resolved attributes.
let sdkResource: ReadableSpan['resource'] | undefined
let cachedLabels: { policy: SecurityScrubber | null; revision: number; labels: ReturnType<typeof sanitizeResourceAttributes> } | undefined

function spanLabels(span: ReadableSpan) {
    const resource = span.resource
    if (!resource) return undefined
    if (resource !== sdkResource) return sanitizeResourceAttributes(resource.attributes)
    const policy = SecurityScrubber.getInstance()
    const revision = policy?.policyRevision ?? 0
    if (!cachedLabels || cachedLabels.policy !== policy || cachedLabels.revision !== revision) {
        cachedLabels = { policy, revision, labels: Object.freeze(sanitizeResourceAttributes(resource.attributes, policy)) }
    }
    return cachedLabels.labels
}

function runBound(fn: Function, receiver: unknown, args: IArguments): unknown {
    switch (args.length) {
        case 0: return fn.call(receiver)
        case 1: return fn.call(receiver, args[0])
        case 2: return fn.call(receiver, args[0], args[1])
        case 3: return fn.call(receiver, args[0], args[1], args[2])
        default: return fn.apply(receiver, args)
    }
}

function invokeBound(manager: TracingContextManager, context: Context, fn: Function, receiver: unknown, args: IArguments): unknown {
    if (manager.active() === context) return runBound(fn, receiver, args)
    return manager.with(context, runBound, undefined, fn, receiver, args)
}

export class TracingContextManager extends AsyncLocalStorageContextManager {
    override bind<T>(context: Context, target: T): T {
        // HTTP instrumentation binds many short callbacks per socket read.
        // Matching function signatures preserve listener arity without defining
        // a new length property on every wrapper, and module-level dispatchers
        // avoid allocating per-bind and per-invocation closures.
        if (typeof target === 'function') {
            const manager = this
            const fn = target
            switch (fn.length) {
                case 0: return function (this: unknown) { return invokeBound(manager, context, fn, this, arguments) } as T
                case 1: return function (this: unknown, _a: unknown) { return invokeBound(manager, context, fn, this, arguments) } as T
                case 2: return function (this: unknown, _a: unknown, _b: unknown) { return invokeBound(manager, context, fn, this, arguments) } as T
                case 3: return function (this: unknown, _a: unknown, _b: unknown, _c: unknown) { return invokeBound(manager, context, fn, this, arguments) } as T
            }
        }
        const bound = super.bind(context, target)
        if (target instanceof EventEmitter) otelBoundEmitters.add(target)
        return bound
    }
}

function convertSpanEvent(span: ReadableSpan, ctx: ReturnType<ReadableSpan['spanContext']>): Record<string, unknown> | null {
    if (!costGovernor.canCreateSpan(ctx.traceId) || !costGovernor.canContinueTrace(ctx.traceId)) {
        getTraceAggregator().recordTruncatedSpan()
        return null
    }

    const parentSpanId = span.parentSpanContext?.spanId
    const start = hrTimeToMs(span.startTime)
    const end = hrTimeToMs(span.endTime)
    if (parentSpanId && !getTraceAggregator().isFinalized(ctx.traceId)) {
        spanDurationTracker.recordChildInterval(
            ctx.traceId,
            parentSpanId,
            start,
            end,
        )
    }

    return spanToEvent(span, ctx, start, end)
}

// Span aggregation and standalone export share the conversion made at onEnd.
// The transport already batches by route. A second 512-span queue here used
// to retain ReadableSpans and flood the pending event limit on flush.
// Reentrancy guard prevents recursive standalone export without cloning the
// active OTel BaseContext/AsyncContextFrame on every span. Outbound transport
// fetches suppress tracing per batch inside BatchManager.sendBatch().
let exportingStandalone = false
function exportStandalone(span: ReadableSpan, event: Record<string, unknown>, isLate = false): void {
    if (exportingStandalone || !event.isSampled) return
    if (!isLate && SamplingEngine.getInstance()?.standaloneSpansDisabled()) return
    exportingStandalone = true
    try {
        if (isLate) getTraceAggregator().recordLateSpanEmitted()
        event.eventId = generateId()
        event.resource = spanLabels(span)
        processFinishedSpan(event, isLate)
    } finally {
        exportingStandalone = false
    }
}

let cachedSpanSnapshot: ReturnType<typeof createSpanSnapshot> | undefined
function spanSnapshot(sdk: SdkIdentityConfig): object {
    const cached = cachedSpanSnapshot
    if (cached && cached.projectId === sdk.projectId && cached.environment === sdk.environment &&
        cached.applicationName === (sdk.service ?? sdk.projectId) && cached.release === sdk.release) return cached
    return cachedSpanSnapshot = createSpanSnapshot(sdk)
}

function createSpanSnapshot(sdk: SdkIdentityConfig) {
    return Object.freeze({
        sdkName: SDK_NAME,
        sdkVersion: SDK_VERSION,
        applicationName: sdk.service ?? sdk.projectId,
        applicationVersion: sdk.release,
        projectId: sdk.projectId,
        environment: sdk.environment,
        release: sdk.release,
    })
}

/**
 * Transform an OTel ReadableSpan into a LynkTrace SDK event.
 *
 * The ReadableSpan is the single source of truth — we read:
 * - spanContext() → traceId, spanId, traceFlags
 * - parentSpanId → from ReadableSpan directly (NOT from PulseSpan)
 * - name, attributes, status, events, links, duration
 * - resource → service metadata
 *
 * We ENRICH with:
 * - SDK metadata (centralized constants)
 * - Tenant/session from current request context
 * - Service/environment from resolved SDK config
 *
 * tracing.capture.* security gates:
 * - headers: false → strip http.request.header.* and http.response.header.*
 * - body: false → strip http.request.body and http.response.body
 * - query: false → strip http.url query params
 * - cookies: false → strip http.request.header.cookie
 */
function spanToEvent(span: ReadableSpan, ctx: ReturnType<ReadableSpan['spanContext']>,
    startTimeMs: number, endTimeMs: number, skipDurationTracker = false): Record<string, unknown> {
    const attrs = span.attributes
    const status = span.status
    const rawDurationMs = hrTimeToMs(span.duration)

    const parentSpanId = span.parentSpanContext?.spanId

    const statusLabel = status.code === 0 ? 'unset' : status.code === 1 ? 'ok' : 'error'

    // Read one immutable snapshot for all policy applied to this span.
    const activeConfig = ConfigManager.getInstance().getConfig()
    const capture = activeConfig.privacy.capture
    const filteredAttrs: Record<string, unknown> = Object.create(null)
    const maxAttrs = activeConfig.limits.maxSpanAttributes
    let count = 0
    let scalarSize = 0
    let longest = 0
    const isNullProtoAttrs = Object.getPrototypeOf(attrs) === null
    for (const key in attrs) {
        if (!isNullProtoAttrs && !Object.prototype.hasOwnProperty.call(attrs, key)) continue
        let value = attrs[key]
        if (value === undefined) continue
        if (!capture.headers && (key.startsWith('http.request.header.') || key.startsWith('http.response.header.'))) continue
        if (!capture.body && (key === 'http.request.body' || key === 'http.response.body')) continue
        if (!capture.response && key === 'http.response.body') continue
        if (!capture.cookies && (key === 'http.request.header.cookie' || key === 'http.request.header.set-cookie' || key === 'http.response.header.set-cookie')) continue
        if (!capture.query && (key === 'url.query' || key === 'http.query')) continue
        if (!capture.query && typeof value === 'string' && (key === 'http.url' || key === 'http.target' || key === 'url.full')) {
            const query = value.indexOf('?')
            if (query >= 0) value = value.slice(0, query)
        }
        if (++count <= maxAttrs) {
            filteredAttrs[key] = value
            if (typeof value === 'string') {
                scalarSize += key.length + value.length
                if (value.length > longest) longest = value.length
            } else if (typeof value === 'number' || typeof value === 'boolean') {
                scalarSize += key.length + 8
            } else {
                scalarSize = Infinity
            }
            const stable = LEGACY_TO_STABLE_ATTRIBUTE[key]
            if (stable && count < maxAttrs && attrs[stable] === undefined && filteredAttrs[stable] === undefined) {
                filteredAttrs[stable] = value
                count++
                if (typeof value === 'string') scalarSize += stable.length + value.length
                else if (typeof value === 'number' || typeof value === 'boolean') scalarSize += stable.length + 8
                else scalarSize = Infinity
            }
        }
    }
    if (count > maxAttrs) {
        const keys = Object.keys(filteredAttrs)
        for (let i = Math.max(0, maxAttrs - 2); i < keys.length; i++) delete filteredAttrs[keys[i]!]
        if (maxAttrs >= 1) {
            filteredAttrs['lynktrace.attributes_truncated'] = true
            filteredAttrs['pulse.attributes_truncated'] = true
        }
        if (maxAttrs >= 2) {
            filteredAttrs['lynktrace.original_attribute_count'] = count
            filteredAttrs['pulse.original_attribute_count'] = count
        }
    } else if (count <= 100 && scalarSize <= 8192) {
        rememberSpanAttributes(filteredAttrs, count, longest)
    }

    const durationMs = rawDurationMs
    const exclusiveDuration = skipDurationTracker
        ? durationMs
        : computeExclusiveDuration(startTimeMs, endTimeMs, spanDurationTracker.getChildIntervals(ctx.traceId, ctx.spanId), span.name).exclusiveDuration

    // Embedded nodes have no event ID or resource. Unsampled spans may be
    // promoted later, after the ReadableSpan has been released.
    const isSampled = (ctx.traceFlags & 1) === 1

    return {
        [SPAN_RETAINED_BYTES]: span.events.length === 0 && span.links.length === 0
            ? 1024 + scalarSize * 2 + count * 64 + span.name.length * 2 + (status.message?.length ?? 0) * 2
            : Infinity,
        type: 'span',
        eventId: undefined,
        spanId: ctx.spanId,
        traceId: ctx.traceId,
        parentSpanId,
        parentIsRemote: Boolean(span.parentSpanContext?.isRemote),
        name: span.name,
        kind: spanKindToString(span.kind),
        startTime: startTimeMs,
        endTime: endTimeMs,
        duration: durationMs,
        exclusiveDuration,
        status: statusLabel,
        statusMessage: status.message,
        attributes: filteredAttrs,
        resource: isSampled ? undefined : spanLabels(span),
        isSampled,
        traceFlags: ctx.traceFlags,
        events: span.events.length === 0 ? EMPTY_SPAN_ITEMS : span.events.map(e => ({
            name: e.name,
            timestamp: hrTimeToMs(e.time),
            attributes: e.attributes,
        })),
        links: span.links.length === 0 ? EMPTY_SPAN_ITEMS : span.links.map(l => ({
            traceId: l.context.traceId,
            spanId: l.context.spanId,
            attributes: l.attributes,
        })),
        // Pulse-specific enrichment. The event pipeline replaces this
        // snapshot with the canonical immutable client metadata before send.
        metadata: spanSnapshot(activeConfig.sdk),
        // Internal marker allows shutdown force-flush to route finished spans
        // while rejecting new user-captured events. Stripped by event pipeline.
        __lynktraceInternal: true,
        __pulseInternal: true,
        requestId: toAttrString(attrs[LYNKTRACE_CONTEXT_ATTRIBUTES.requestId]) ?? toAttrString(attrs[PULSE_CONTEXT_ATTRIBUTES.requestId]),
        sessionId: toAttrString(attrs[LYNKTRACE_CONTEXT_ATTRIBUTES.sessionId]) ?? toAttrString(attrs[PULSE_CONTEXT_ATTRIBUTES.sessionId]),
        userId: toAttrString(attrs[LYNKTRACE_CONTEXT_ATTRIBUTES.userId]) ?? toAttrString(attrs[PULSE_CONTEXT_ATTRIBUTES.userId]),
        tenantId: toAttrString(attrs[LYNKTRACE_CONTEXT_ATTRIBUTES.tenantId]) ?? toAttrString(attrs[PULSE_CONTEXT_ATTRIBUTES.tenantId]),
    }
}

/**
 * Synchronous SpanProcessor that hooks every span start and end in real time.
 * Participates directly in TraceAggregator lifecycle:
 *   - onStart: registers span with trace, tracking activeSpanCount
 *   - onEnd: records child interval, converts span to event, buffers in aggregator,
 *            and triggers state transitions (ROOT_ENDED -> QUIESCING -> FINALIZED)
 */
class AggregatorSpanProcessor implements SpanProcessor {
    onStart(span: Span, _parentContext: Context): void {
        try {
            const ctx = span.spanContext()
            if (ctx?.traceId && ctx?.spanId) {
                getTraceAggregator().onSpanStart(ctx.traceId, ctx.spanId)
            }
        } catch (err) {
            getLogger().debug('AggregatorSpanProcessor.onStart failed', { error: err })
        }
    }

    onEnd(span: ReadableSpan): void {
        try {
            const ctx = span.spanContext()
            if (!ctx?.traceId || !ctx?.spanId) return

            // A server span continuing an upstream traceparent has a remote parent,
            // making it the authoritative local root for this service/process.
            const isRoot = !span.parentSpanContext?.spanId || span.parentSpanContext?.isRemote === true
            const isErrorSpan = span.status?.code === 2
            const aggregator = getTraceAggregator()

            // Fail open before spanToEvent / generateId / pipeline allocation under CRITICAL pressure.
            if (loadShedder.shouldShedEarlySpan(ctx.traceId, isErrorSpan)) {
                aggregator.onSpanEnd(ctx.traceId, ctx.spanId, isRoot)
                return
            }

            const traceEvent = convertSpanEvent(span, ctx)
            const isLate = traceEvent ? aggregator.addSpan(traceEvent, true) === 'late' : false
            // Always decrement activeSpanCount even if costGovernor blocked the span payload
            aggregator.onSpanEnd(ctx.traceId, ctx.spanId, isRoot)
            if (traceEvent) exportStandalone(span, traceEvent, isLate)
        } catch (err) {
            getLogger().debug('AggregatorSpanProcessor.onEnd failed', { error: err })
        }
    }

    shutdown(): Promise<void> {
        return Promise.resolve()
    }

    forceFlush(): Promise<void> {
        return Promise.resolve()
    }
}

/**
 * Flat-span processor used when tailSampling is disabled and OTLP is not configured.
 * Sends sampled spans directly to /api/v1/spans (where pulse-go materializes
 * events_traces server-side), completely bypassing TraceAggregator, span duration
 * tracking, debounce wheel timers, and in-process trace deduplication.
 */
class FlatSpanProcessor implements SpanProcessor {
    onStart(_span: Span, _parentContext: Context): void {}

    onEnd(span: ReadableSpan): void {
        try {
            const ctx = span.spanContext()
            if (!ctx?.traceId || !ctx?.spanId || !(ctx.traceFlags & 1)) return
            const isErrorSpan = span.status?.code === 2
            if (loadShedder.shouldShedEarlySpan(ctx.traceId, isErrorSpan)) return
            if (!costGovernor.canCreateSpan(ctx.traceId) || !costGovernor.canContinueTrace(ctx.traceId)) return

            const start = hrTimeToMs(span.startTime)
            const end = hrTimeToMs(span.endTime)
            const event = spanToEvent(span, ctx, start, end, true)
            event.eventId = generateId()
            event.resource = spanLabels(span)
            processFinishedSpan(event, true)
        } catch (err) {
            getLogger().debug('FlatSpanProcessor.onEnd failed', { error: err })
        }
    }

    shutdown(): Promise<void> {
        return Promise.resolve()
    }

    forceFlush(): Promise<void> {
        return Promise.resolve()
    }
}

// ─── Initialization ─────────────────────────────────────────────────────────

/**
 * Initialize the OpenTelemetry tracer provider.
 * Called during SDK init when `enableTracing: true`.
 *
 * Idempotent — safe to call multiple times.
 */
export function initTracer(config: Readonly<RemoteConfigResponse>, customResources?: ResourceAttributes,
    tailSampling = true, otlpTraces?: SDKInitOptions['otlpTraces']): void {
    if (initialized) return

    const logger = getLogger()

    try {
        const globalState = globalThis as typeof globalThis & {
            [TRACER_PROVIDER_SYMBOL]?: true
            [LEGACY_TRACER_PROVIDER_SYMBOL]?: true
        }

        const load = createRequire(import.meta.url)
        const { ParentBasedSampler, AlwaysOffSampler } =
            load('@opentelemetry/sdk-trace-base') as typeof import('@opentelemetry/sdk-trace-base')
        const localTailSampling = tailSampling && !otlpTraces
        localTailSamplingActive = localTailSampling
        const createProcessor = (): SpanProcessor => {
            if (otlpTraces) {
                const { createOtlpSpanProcessor } = load('./otlp-processor.js') as typeof import('./otlp-processor.js')
                return createOtlpSpanProcessor(otlpTraces)
            }
            return localTailSampling ? new AggregatorSpanProcessor() : new FlatSpanProcessor()
        }
        const existingProvider = getExistingGlobalProvider()
        if (existingProvider && existingProvider !== provider) {
            ownsProvider = false
            const sdkProcessors: SpanProcessor[] = [
                createProcessor(),
            ]
            let attached = false
            if (typeof existingProvider.addSpanProcessor === 'function') {
                for (const proc of sdkProcessors) {
                    existingProvider.addSpanProcessor(proc)
                }
                attached = true
            } else if (existingProvider._activeSpanProcessor && Array.isArray(existingProvider._activeSpanProcessor._spanProcessors)) {
                for (const proc of sdkProcessors) {
                    existingProvider._activeSpanProcessor._spanProcessors.push(proc)
                }
                attached = true
            }
            attachedProcessors = sdkProcessors

            if (attached) {
                logger.info('OpenTelemetry tracer provider already registered; attached SDK span processors to existing provider')
            } else {
                logger.warn('OpenTelemetry tracer provider already registered by host; SDK tracing degraded gracefully (cannot attach processors)')
            }

            tracer = otelTrace.getTracer(SDK_NAME, SDK_VERSION)
            initialized = true
            globalState[TRACER_PROVIDER_SYMBOL] = true
            globalState[LEGACY_TRACER_PROVIDER_SYMBOL] = true
            if (localTailSampling) getTraceAggregator().start()
            return
        }

        if (globalState[TRACER_PROVIDER_SYMBOL] || globalState[LEGACY_TRACER_PROVIDER_SYMBOL]) {
            tracer = otelTrace.getTracer(SDK_NAME, SDK_VERSION)
            initialized = true
            ownsProvider = false
            logger.info('OpenTelemetry tracer provider already registered by APM telemetry; reusing global provider')
            return
        }
        // Build resource descriptor
        const resource = resourceFromAttributes({
            [ATTR_SERVICE_NAME]: config.sdk.service ?? config.sdk.projectId,
            [ATTR_SERVICE_VERSION]: config.sdk.release,
            [ATTR_DEPLOYMENT_ENVIRONMENT_NAME]: config.sdk.environment,
            'host.name': os.hostname(),
            'host.arch': os.arch(),
            'os.type': os.type(),
            'os.version': os.release(),
            'process.pid': process.pid,
            'process.runtime.name': 'node',
            'process.runtime.version': process.version,
            'telemetry.sdk.name': SDK_NAME,
            'telemetry.sdk.version': SDK_VERSION,
            'telemetry.sdk.language': 'nodejs',
            ...(customResources ?? {}),
        })

        sdkResource = resource
        cachedLabels = undefined
        // Create provider with resource
        // Use RemoteConfigSampler for deterministic FNV-1a sampling with route overrides
        const { NodeTracerProvider } = load('@opentelemetry/sdk-trace-node') as typeof import('@opentelemetry/sdk-trace-node')
        const { RemoteConfigSampler, LocalRecordSampler, PressureAwareSampledSampler } =
            load('./remote-config-sampler.js') as typeof import('./remote-config-sampler.js')
        const remoteConfigSampler = new RemoteConfigSampler(localTailSampling)
        provider = new NodeTracerProvider({
            resource,
            sampler: new ParentBasedSampler({
                root: remoteConfigSampler as any, // RemoteConfigSampler implements shouldSample
                localParentSampled: new PressureAwareSampledSampler(),
                localParentNotSampled: localTailSampling ? new LocalRecordSampler() : new AlwaysOffSampler(),
                remoteParentSampled: new PressureAwareSampledSampler(),
                remoteParentNotSampled: new AlwaysOffSampler(),
            }),
            spanProcessors: [
                createProcessor(),
            ],
        })

        // Register context manager for async propagation
        const contextManager = new TracingContextManager()
        contextManager.enable()

        // Build composite propagator for W3C TraceContext + optional Baggage.
        // Without this, OTel's HttpInstrumentation and UndiciInstrumentation
        // will NOT inject traceparent headers into outgoing requests, which
        // breaks distributed tracing across service boundaries.
        const propagators: import('@opentelemetry/api').TextMapPropagator[] = [
            new W3CTraceContextPropagator(),
        ]
        if (TRACING_DEFAULTS.propagation.baggage) {
            propagators.push(new W3CBaggagePropagator())
        }
        const propagator = new CompositePropagator({ propagators })

        provider.register({ contextManager, propagator })
        globalState[TRACER_PROVIDER_SYMBOL] = true
        globalState[LEGACY_TRACER_PROVIDER_SYMBOL] = true
        ownsProvider = true

        // Get the tracer instance
        tracer = otelTrace.getTracer(SDK_NAME, SDK_VERSION)

        initialized = true

        // Start the trace aggregator's background sweep timer.
        // This must happen AFTER the tracer is initialized so exported
        // spans can flow through the aggregator.
        if (localTailSampling) getTraceAggregator().start()

        logger.info('OpenTelemetry tracer initialized', {
            service: config.sdk.service ?? config.sdk.projectId,
            environment: config.sdk.environment,
            release: config.sdk.release,
        })
    } catch (err) {
        logger.error('Failed to initialize OpenTelemetry tracer', { error: err })
        // Tracing failure should never block SDK init
    }
}

// ─── Span Creation ──────────────────────────────────────────────────────────

/**
 * Snapshot the spanId of the currently-active span, if any.
 *
 * Used by every span-creating helper to capture the *parent* before opening
 * a new active scope. We can't do this lookup inside `tracer.startActiveSpan`'s
 * callback because by then the new span is already installed as active, and
 * `otelTrace.getActiveSpan()` would return the new span itself.
 */
function snapshotActiveSpanId(): string | undefined {
    try {
        return otelTrace.getActiveSpan()?.spanContext().spanId
    } catch {
        return undefined
    }
}

/**
 * Start a new span and return a `LynkTraceSpan` wrapper.
 *
 * ⚠️  IMPORTANT — context semantics:
 *
 * This function does NOT install the new span as the *active* span in the
 * AsyncLocalStorage context. Code that runs after `startSpan(...)` returns
 * still sees the previous active span (or no active span). That means:
 *
 *   1. Any OTel auto-instrumentation that runs after this call (Prisma,
 *      Redis, MongoDB, the next outbound HTTP request, etc.) will create
 *      its span as a child of the *previous* active span, NOT this one.
 *
 *   2. `withSpan(...)` calls inside the same scope will be siblings of
 *      this span, not children.
 *
 * This is the standard OTel `tracer.startSpan` semantics — for a span
 * that needs to act as the active parent across an async boundary, use
 * `withSpan(name, fn)` (callback form) or `startActiveSpan(name, fn)`.
 *
 * Use `startSpan` for short, manually-managed spans where the caller
 * explicitly attaches children (or accepts that there are no children).
 * The caller MUST call `span.end()` exactly once. There is no auto-close.
 *
 * @param name - Span name (e.g. 'HTTP GET /api/users', 'db.query', 'cache.get')
 * @param options - Optional span configuration
 * @returns LynkTraceSpan instance (or a no-op span if tracing is not initialized)
 */
export function startSpan(name: string, options?: SpanOptions): LynkTraceSpan {
    const logger = getLogger()

    if (!areCustomSpansAllowed()) {
        logger.debug('startSpan called but customSpans entitlement is revoked — returning no-op span', { name })
        return createNoopSpan(name)
    }

    if (!tracer) {
        logger.debug('startSpan called but tracer is not initialized — returning no-op span', { name })
        return createNoopSpan(name)
    }

    try {
        const otelOptions = toOtelSpanOptions(options)
        const parentContext = resolveParentContext(options?.parent)
        const parentSpanId = resolveParentSpanId(options, parentContext)
        const span = parentContext
            ? tracer.startSpan(boundSpanName(name), otelOptions, parentContext)
            : tracer.startSpan(boundSpanName(name), otelOptions)
        return new LynkTraceSpan(span, parentSpanId)
    } catch (err) {
        logger.warn('Failed to start span', { name, error: err })
        return createNoopSpan(name)
    }
}

/**
 * Execute an async function within a new span context.
 *
 * The span is installed as the *active* span in the OTel context for the
 * lifetime of the callback (and all async work it spawns), then ended
 * automatically when the callback resolves, rejects, or hits its timeout.
 *
 * This is the canonical way to create user spans — child spans created by
 * any code inside `fn` (whether by `withSpan`, by `startSpan`, or by OTel
 * auto-instrumentation like `HttpInstrumentation` / `PrismaInstrumentation`)
 * will be linked as children of this span via `AsyncLocalStorage`
 * propagation.
 *
 * Lifecycle guarantees:
 *   - The span is always ended exactly once (the `_ended` guard makes
 *     `pulseSpan.end()` idempotent — both the timeout timer and the finally
 *     block call it; only the first one wins).
 *   - The span ends with status `ok` if the callback resolves cleanly,
 *     `error` if it throws (the original exception is recorded as a span
 *     event and re-thrown unmodified).
 *   - If `options.timeoutMs` is set, the span force-ends with status
 *     `error` after the deadline. The user's promise is NOT cancelled —
 *     the SDK never aborts user work. A `pulse.span.timeout` event is
 *     attached so the trace UI can show the deadline overrun.
 *   - CPU profiling is started on the *root* span only and stopped in the
 *     same `finally` block. Profiling failures are logged and never block
 *     span lifecycle.
 *
 * Parent attribution:
 *   The active span at *call time* (snapshotted before we open the new
 *   active scope) is recorded as the parent of this span. This is what
 *   `pulseSpan.parentSpanId` returns and what flows into the exported
 *   span event via OTel's own `parentSpanContext`.
 */
export async function withSpan<T>(
    name: string,
    fnOrOptions: ((span: LynkTraceSpan) => T | Promise<T>) | SpanOptions,
    optionsOrFn?: SpanOptions | ((span: LynkTraceSpan) => T | Promise<T>)
): Promise<T> {
    const { fn, options } = resolveWithSpanArgs(fnOrOptions, optionsOrFn)
    if (!tracer || !areCustomSpansAllowed()) {
        const span = startSpan(name, options)
        try {
            const result = await fn(span)
            span.setStatus('ok')
            return result
        } catch (err) {
            if (err instanceof Error) {
                span.recordError(err)
            }
            span.setStatus('error', err instanceof Error ? err.message : String(err))
            throw err
        } finally {
            span.end()
        }
    }

    const otelOptions = toOtelSpanOptions(options)
    const parentContext = resolveParentContext(options?.parent)
    const parentSpanId = resolveParentSpanId(options, parentContext)
    const isRoot = parentSpanId === undefined

    const runCallback = async (span: Span) => {
        const pulseSpan = new LynkTraceSpan(span, parentSpanId)
        const logger = getLogger()

        if (isRoot) {
            try {
                const subsystem = runtimeModules.profiling?.getInstance()
                if (subsystem) void subsystem.startCpuProfile(pulseSpan.traceId, pulseSpan.spanId)
            } catch (err) {
                logger.warn('Failed to start CPU profile for root span', { error: err })
            }
        }

        // Timeout guard: if timeoutMs is set, create a timer that force-ends
        // the span with TIMEOUT status but does NOT reject the user's promise.
        // This is fail-open — the operation continues, only the span is ended.
        let timeoutTimer: NodeJS.Timeout | undefined
        if (options?.timeoutMs && options.timeoutMs > 0) {
            const timeoutMs = options.timeoutMs
            timeoutTimer = setTimeout(() => {
                if (!pulseSpan.isEnded) {
                    pulseSpan.addEvent('lynktrace.span.timeout', {
                        'lynktrace.timeout_ms': timeoutMs,
                        'pulse.timeout_ms': timeoutMs,
                    })
                    pulseSpan.addEvent('pulse.span.timeout', {
                        'lynktrace.timeout_ms': timeoutMs,
                        'pulse.timeout_ms': timeoutMs,
                    })
                    pulseSpan.setStatus('error', `Span timed out after ${timeoutMs}ms`)
                    pulseSpan.end()
                    logger.warn('Span force-ended due to timeout', {
                        name,
                        timeoutMs,
                        traceId: pulseSpan.traceId,
                        spanId: pulseSpan.spanId,
                    })
                }
            }, timeoutMs)
            timeoutTimer.unref() // Don't keep event loop alive
        }

        try {
            const result = await fn(pulseSpan)
            if (!pulseSpan.isEnded) {
                pulseSpan.setStatus('ok')
            }
            return result
        } catch (err) {
            if (!pulseSpan.isEnded) {
                if (err instanceof Error) {
                    pulseSpan.recordError(err)
                }
                pulseSpan.setStatus('error', err instanceof Error ? err.message : String(err))
            }
            throw err
        } finally {
            if (timeoutTimer) clearTimeout(timeoutTimer)
            if (isRoot) {
                try {
                    const subsystem = runtimeModules.profiling?.getInstance()
                    if (subsystem) void subsystem.stopCpuProfile(pulseSpan.traceId)
                } catch (err) {
                    logger.warn('Failed to stop CPU profile for root span', { error: err })
                }
            }
            pulseSpan.end() // Idempotent — safe if timeout already ended it
        }
    }

    return parentContext
        ? tracer.startActiveSpan(boundSpanName(name), otelOptions, parentContext, runCallback)
        : tracer.startActiveSpan(boundSpanName(name), otelOptions, runCallback)
}

/**
 * Synchronous version of `withSpan`. Same contract, except `fn` may not
 * return a Promise. The span is ended synchronously when `fn` returns or
 * throws. Use this only when you genuinely need synchronous span ownership;
 * `withSpan` is preferred everywhere else.
 */
export function withSpanSync<T>(
    name: string,
    fnOrOptions: ((span: LynkTraceSpan) => T) | SpanOptions,
    optionsOrFn?: SpanOptions | ((span: LynkTraceSpan) => T)
): T {
    const { fn, options } = resolveWithSpanSyncArgs(fnOrOptions, optionsOrFn)
    if (!tracer || !areCustomSpansAllowed()) {
        const span = startSpan(name, options)
        try {
            const result = fn(span)
            span.setStatus('ok')
            return result
        } catch (err) {
            if (err instanceof Error) {
                span.recordError(err)
            }
            span.setStatus('error', err instanceof Error ? err.message : String(err))
            throw err
        } finally {
            span.end()
        }
    }

    const otelOptions = toOtelSpanOptions(options)
    const parentContext = resolveParentContext(options?.parent)
    const parentSpanId = resolveParentSpanId(options, parentContext)
    const isRoot = parentSpanId === undefined

    const runCallback = (span: Span) => {
        const pulseSpan = new LynkTraceSpan(span, parentSpanId)

        if (isRoot) {
            try {
                const subsystem = runtimeModules.profiling?.getInstance()
                if (subsystem) void subsystem.startCpuProfile(pulseSpan.traceId, pulseSpan.spanId)
            } catch (err) {
                getLogger().warn('Failed to start CPU profile for root span', { error: err })
            }
        }

        try {
            const result = fn(pulseSpan)
            pulseSpan.setStatus('ok')
            return result
        } catch (err) {
            if (err instanceof Error) {
                pulseSpan.recordError(err)
            }
            pulseSpan.setStatus('error', err instanceof Error ? err.message : String(err))
            throw err
        } finally {
            if (isRoot) {
                try {
                    const subsystem = runtimeModules.profiling?.getInstance()
                    if (subsystem) void subsystem.stopCpuProfile(pulseSpan.traceId)
                } catch (err) {
                    getLogger().warn('Failed to stop CPU profile for root span', { error: err })
                }
            }
            pulseSpan.end()
        }
    }

    return parentContext
        ? tracer.startActiveSpan(boundSpanName(name), otelOptions, parentContext, runCallback)
        : tracer.startActiveSpan(boundSpanName(name), otelOptions, runCallback)
}


/**
 * Execute a synchronous or asynchronous function within an active span.
 * Automatically detects whether the callback returns a Promise and tracks
 * the full asynchronous or synchronous duration.
 *
 * @example
 * ```ts
 * // Async usage
 * const user = await trace('db.getUser', () => UserModel.findById(id))
 *
 * // Sync usage
 * const hash = trace('crypto.hash', () => computeHash(data))
 * ```
 */
export function trace<T>(
    name: string,
    fnOrOptions: ((span: LynkTraceSpan) => T | Promise<T>) | SpanOptions,
    optionsOrFn?: SpanOptions | ((span: LynkTraceSpan) => T | Promise<T>)
): T | Promise<T> {
    const { fn, options } = resolveWithSpanArgs<T>(fnOrOptions as any, optionsOrFn as any)

    if (!tracer || !areCustomSpansAllowed()) {
        const span = startSpan(name, options)
        try {
            const result = fn(span)
            if (result && typeof (result as any).then === 'function') {
                return (result as Promise<any>).then(
                    (val) => {
                        span.setStatus('ok')
                        span.end()
                        return val
                    },
                    (err) => {
                        if (err instanceof Error) span.recordError(err)
                        span.setStatus('error', err instanceof Error ? err.message : String(err))
                        span.end()
                        throw err
                    }
                ) as Promise<T>
            }
            span.setStatus('ok')
            span.end()
            return result
        } catch (err) {
            if (err instanceof Error) span.recordError(err)
            span.setStatus('error', err instanceof Error ? err.message : String(err))
            span.end()
            throw err
        }
    }

    const otelOptions = toOtelSpanOptions(options)
    const parentContext = resolveParentContext(options?.parent)
    const parentSpanId = resolveParentSpanId(options, parentContext)
    const isRoot = parentSpanId === undefined

    const runCallback = (span: Span): T | Promise<T> => {
        const pulseSpan = new LynkTraceSpan(span, parentSpanId)
        if (isRoot) {
            try {
                const subsystem = runtimeModules.profiling?.getInstance()
                if (subsystem) void subsystem.startCpuProfile(pulseSpan.traceId, pulseSpan.spanId)
            } catch (err) {
                getLogger().warn('Failed to start CPU profile for root span', { error: err })
            }
        }

        try {
            const result = fn(pulseSpan)
            if (result && typeof (result as any).then === 'function') {
                return (result as Promise<any>).then(
                    (val) => {
                        pulseSpan.setStatus('ok')
                        if (isRoot) {
                            try {
                                const subsystem = runtimeModules.profiling?.getInstance()
                                if (subsystem) void subsystem.stopCpuProfile(pulseSpan.traceId)
                            } catch (err) {
                                getLogger().warn('Failed to stop CPU profile for root span', { error: err })
                            }
                        }
                        pulseSpan.end()
                        return val
                    },
                    (err) => {
                        if (err instanceof Error) pulseSpan.recordError(err)
                        pulseSpan.setStatus('error', err instanceof Error ? err.message : String(err))
                        if (isRoot) {
                            try {
                                const subsystem = runtimeModules.profiling?.getInstance()
                                if (subsystem) void subsystem.stopCpuProfile(pulseSpan.traceId)
                            } catch (e) {
                                getLogger().warn('Failed to stop CPU profile for root span', { error: e })
                            }
                        }
                        pulseSpan.end()
                        throw err
                    }
                ) as Promise<T>
            }

            pulseSpan.setStatus('ok')
            if (isRoot) {
                try {
                    const subsystem = runtimeModules.profiling?.getInstance()
                    if (subsystem) void subsystem.stopCpuProfile(pulseSpan.traceId)
                } catch (err) {
                    getLogger().warn('Failed to stop CPU profile for root span', { error: err })
                }
            }
            pulseSpan.end()
            return result
        } catch (err) {
            if (err instanceof Error) pulseSpan.recordError(err)
            pulseSpan.setStatus('error', err instanceof Error ? err.message : String(err))
            if (isRoot) {
                try {
                    const subsystem = runtimeModules.profiling?.getInstance()
                    if (subsystem) void subsystem.stopCpuProfile(pulseSpan.traceId)
                } catch (e) {
                    getLogger().warn('Failed to stop CPU profile for root span', { error: e })
                }
            }
            pulseSpan.end()
            throw err
        }
    }

    return (parentContext
        ? tracer.startActiveSpan(boundSpanName(name), otelOptions, parentContext, runCallback)
        : tracer.startActiveSpan(boundSpanName(name), otelOptions, runCallback)) as T | Promise<T>
}

/**
 * Wrap a function so every invocation runs within an active span.
 * Works seamlessly for both synchronous and asynchronous functions, preserving
 * the original function's parameters, return type, and `this` context.
 *
 * @example
 * ```ts
 * const hashPassword = wrap('auth.hash', (password: string) => {
 *   return bcrypt.hash(password, 10)
 * })
 *
 * // Call anywhere - automatically traces:
 * const hashed = await hashPassword('secret')
 * ```
 */
export function wrap<F extends (...args: any[]) => any>(
    name: string,
    fn: F,
    options?: SpanOptions
): F {
    if (typeof fn !== 'function') {
        throw new TypeError('wrap requires a target function')
    }

    const wrapped = function (this: any, ...args: Parameters<F>): ReturnType<F> {
        return trace(name, () => fn.apply(this, args), options) as ReturnType<F>
    }

    Object.defineProperty(wrapped, 'name', {
        value: fn.name ? `lynktraceWrapped_${fn.name}` : `lynktraceWrapped_${name}`,
        configurable: true,
    })
    Object.defineProperty(wrapped, 'length', {
        value: fn.length,
        configurable: true,
    })

    return wrapped as F
}


// ─── Background / Detached Spans ──────────────────────────────────────────

export const MAX_CONCURRENT_BACKGROUND_SPANS = 1000
const MAX_USER_SPAN_LINKS = 32
let activeBackgroundSpans = 0

/**
 * Get the current number of concurrently active background spans.
 */
export function getActiveBackgroundSpanCount(): number {
    return activeBackgroundSpans
}

/**
 * Options for creating detached background spans.
 */
export interface BackgroundSpanOptions {
    /** Custom attributes to attach to the background span. */
    attributes?: Attributes
    /** OpenTelemetry span kind. Defaults to SpanKind.INTERNAL. */
    kind?: SpanKindName
    /**
     * Originating parent or span to link to.
     * Defaults to the currently active span when withBackgroundSpan is invoked.
     */
    originatingSpan?: LynkTraceSpan | Span | { traceId: string; spanId: string }
    /**
     * Explicit links in addition to the originating span link.
     */
    links?: SpanLink[]
    /**
     * Hard timeout for the background span in milliseconds.
     *
     * If the operation exceeds this deadline, the span is force-ended with an
     * ERROR status and a `pulse.span.timeout` event. User execution continues
     * uninterrupted (fail-open).
     */
    timeoutMs?: number
    /** ISO timestamp to use as span start time. */
    startTime?: import('@opentelemetry/api').TimeInput
}

function resolveWithBackgroundSpanArgs<T>(
    fnOrOptions: ((span: LynkTraceSpan) => T | Promise<T>) | BackgroundSpanOptions,
    optionsOrFn?: BackgroundSpanOptions | ((span: LynkTraceSpan) => T | Promise<T>)
): { fn: (span: LynkTraceSpan) => T | Promise<T>; options: BackgroundSpanOptions | undefined } {
    if (typeof fnOrOptions === 'function') {
        return { fn: fnOrOptions, options: optionsOrFn as BackgroundSpanOptions | undefined }
    }
    if (typeof optionsOrFn === 'function') {
        return { fn: optionsOrFn, options: fnOrOptions }
    }
    throw new TypeError('withBackgroundSpan requires a callback function')
}

/**
 * Execute an asynchronous background task within a new detached root trace,
 * causally linked to the active (originating) span via OpenTelemetry SpanLink.
 *
 * ## Architecture & Motivation
 *
 * In web applications, asynchronous background tasks often outlive the HTTP
 * request lifecycle (e.g. fire-and-forget processing, email dispatch, webhooks,
 * queue publication).
 *
 * In naive implementations, two failure modes occur:
 *   1. If the background work is created as a child of the HTTP request span,
 *      the trace finalizes when the HTTP response ends (250ms safety deadline),
 *      and subsequent background spans are dropped by the anti-resurrection guard.
 *   2. If the HTTP span is kept alive until background work finishes, memory leaks
 *      occur (req/res/sockets held in memory, unbounded buffer growth).
 *
 * `withBackgroundSpan` solves both without compromising safety:
 *   - Starts a NEW independent root trace (`ROOT_CONTEXT`) with a fresh `traceId`.
 *   - Causally links to the originating span via standard OTel `SpanLink` with
 *     attribute `pulse.link.type: 'caused_by'`.
 *   - Sets `pulse.background: true`, `pulse.originating.trace_id`, and
 *     `pulse.originating.span_id` on the background root span.
 *   - Forks the SDK `ContextStore` (isolated breadcrumb buffer while preserving
 *     tenant/user/session correlation).
 *   - Bounded concurrency: capped at `MAX_CONCURRENT_BACKGROUND_SPANS` (1000) to
 *     prevent memory exhaustion under runaway background spawning.
 *   - Independent finalization: the HTTP trace finalizes promptly after `res.end()`,
 *     and the background trace finalizes independently when its own work finishes.
 */
export async function withBackgroundSpan<T>(
    name: string,
    fnOrOptions: ((span: LynkTraceSpan) => T | Promise<T>) | BackgroundSpanOptions,
    optionsOrFn?: BackgroundSpanOptions | ((span: LynkTraceSpan) => T | Promise<T>)
): Promise<T> {
    const { fn, options } = resolveWithBackgroundSpanArgs(fnOrOptions, optionsOrFn)
    const logger = getLogger()

    if (!tracer || !areCustomSpansAllowed()) {
        const span = createNoopSpan(name)
        try {
            const result = await fn(span)
            span.setStatus('ok')
            return result
        } catch (err) {
            if (err instanceof Error) {
                span.recordError(err)
            }
            span.setStatus('error', err instanceof Error ? err.message : String(err))
            throw err
        } finally {
            span.end()
        }
    }

    if (activeBackgroundSpans >= MAX_CONCURRENT_BACKGROUND_SPANS) {
        logger.warn('Max concurrent background spans reached, executing untraced', {
            name,
            active: activeBackgroundSpans,
            limit: MAX_CONCURRENT_BACKGROUND_SPANS,
        })
        const span = createNoopSpan(name)
        return await fn(span)
    }

    // Resolve originating trace/span for causal linking
    let originatingTraceId: string | undefined
    let originatingSpanId: string | undefined

    if (options?.originatingSpan) {
        const orig = options.originatingSpan
        if (typeof (orig as any).traceId === 'string' && typeof (orig as any).spanId === 'string') {
            originatingTraceId = (orig as any).traceId
            originatingSpanId = (orig as any).spanId
        } else if (typeof (orig as any).spanContext === 'function') {
            const sc = (orig as any).spanContext()
            originatingTraceId = sc.traceId
            originatingSpanId = sc.spanId
        }
    } else {
        const activeSpan = otelTrace.getActiveSpan()
        if (activeSpan) {
            const sc = activeSpan.spanContext()
            originatingTraceId = sc.traceId
            originatingSpanId = sc.spanId
        }
    }

    const links: SpanLink[] = []
    if (originatingTraceId && originatingSpanId) {
        links.push({
            traceId: originatingTraceId,
            spanId: originatingSpanId,
            attributes: {
                'lynktrace.link.type': 'caused_by',
                'pulse.link.type': 'caused_by',
            },
        })
    }
    if (options?.links) {
        for (const link of options.links.slice(0, Math.max(0, MAX_USER_SPAN_LINKS - links.length))) {
            links.push(link)
        }
    }

    const attributes: Attributes = {
        ...boundSpanAttributes(options?.attributes),
        'lynktrace.background': true,
        'pulse.background': true,
    }
    if (originatingTraceId) {
        attributes['lynktrace.originating.trace_id'] = originatingTraceId
        attributes['pulse.originating.trace_id'] = originatingTraceId
    }
    if (originatingSpanId) {
        attributes['lynktrace.originating.span_id'] = originatingSpanId
        attributes['pulse.originating.span_id'] = originatingSpanId
    }

    const resolvedKind = (options?.kind ? toOtelSpanKind(options.kind) : undefined) ?? SpanKind.INTERNAL
    const otelOptions: OTelSpanOptions = {
        attributes: withRequestContextAttributes(attributes),
        kind: resolvedKind,
        links: LynkTraceSpan.toOTelLinks(links),
    }
    if (options?.startTime !== undefined) {
        otelOptions.startTime = options.startTime
    }

    const currentStore = getRequestContext()

    const runCallback = async (span: Span) => {
        const pulseSpan = new LynkTraceSpan(span, undefined)

        try {
            const subsystem = runtimeModules.profiling?.getInstance()
            if (subsystem) void subsystem.startCpuProfile(pulseSpan.traceId, pulseSpan.spanId)
        } catch (err) {
            logger.warn('Failed to start CPU profile for background span', { error: err })
        }

        let timeoutTimer: NodeJS.Timeout | undefined
        if (options?.timeoutMs && options.timeoutMs > 0) {
            const timeoutMs = options.timeoutMs
            timeoutTimer = setTimeout(() => {
                if (!pulseSpan.isEnded) {
                    pulseSpan.addEvent('lynktrace.span.timeout', {
                        'lynktrace.timeout_ms': timeoutMs,
                        'pulse.timeout_ms': timeoutMs,
                    })
                    pulseSpan.addEvent('pulse.span.timeout', {
                        'lynktrace.timeout_ms': timeoutMs,
                        'pulse.timeout_ms': timeoutMs,
                    })
                    pulseSpan.setStatus('error', `Background span timed out after ${timeoutMs}ms`)
                    pulseSpan.end()
                    logger.warn('Background span force-ended due to timeout', {
                        name,
                        timeoutMs,
                        traceId: pulseSpan.traceId,
                        spanId: pulseSpan.spanId,
                    })
                }
            }, timeoutMs)
            timeoutTimer.unref()
        }

        const runWork = async () => {
            if (currentStore) {
                const bgStore = createContextStore(
                    `${currentStore.requestId}-bg-${Date.now().toString(36)}`,
                    100,
                    {
                        userId: currentStore.userId,
                        sessionId: currentStore.sessionId,
                        tags: currentStore.tags,
                        extra: currentStore.extra,
                    }
                )
                return withContext(bgStore, () => fn(pulseSpan))
            }
            return fn(pulseSpan)
        }

        try {
            const result = await runWork()
            if (!pulseSpan.isEnded) {
                pulseSpan.setStatus('ok')
            }
            return result
        } catch (err) {
            if (!pulseSpan.isEnded) {
                if (err instanceof Error) {
                    pulseSpan.recordError(err)
                }
                pulseSpan.setStatus('error', err instanceof Error ? err.message : String(err))
            }
            throw err
        } finally {
            if (timeoutTimer) clearTimeout(timeoutTimer)
            try {
                const subsystem = runtimeModules.profiling?.getInstance()
                if (subsystem) void subsystem.stopCpuProfile(pulseSpan.traceId)
            } catch (err) {
                logger.warn('Failed to stop CPU profile for background span', { error: err })
            }
            pulseSpan.end()
        }
    }

    activeBackgroundSpans++
    try {
        return await tracer.startActiveSpan(boundSpanName(name), otelOptions, ROOT_CONTEXT, runCallback)
    } finally {
        activeBackgroundSpans = Math.max(0, activeBackgroundSpans - 1)
    }
}

/**
 * Manually start a detached background span.
 * The caller is responsible for calling `span.end()`.
 *
 * Note: To ensure child spans (like DB/HTTP calls) are attached to this
 * background span across async boundaries, `withBackgroundSpan(name, fn)`
 * is strongly recommended instead.
 */
export function startBackgroundSpan(name: string, options?: BackgroundSpanOptions): LynkTraceSpan {
    const logger = getLogger()

    if (!areCustomSpansAllowed()) {
        logger.debug('startBackgroundSpan called but customSpans entitlement is revoked — returning no-op span', { name })
        return createNoopSpan(name)
    }

    if (!tracer) {
        logger.debug('startBackgroundSpan called but tracer is not initialized — returning no-op span', { name })
        return createNoopSpan(name)
    }

    if (activeBackgroundSpans >= MAX_CONCURRENT_BACKGROUND_SPANS) {
        logger.warn('Max concurrent background spans reached, returning no-op span', {
            name,
            active: activeBackgroundSpans,
            limit: MAX_CONCURRENT_BACKGROUND_SPANS,
        })
        return createNoopSpan(name)
    }

    try {
        let originatingTraceId: string | undefined
        let originatingSpanId: string | undefined

        if (options?.originatingSpan) {
            const orig = options.originatingSpan
            if (typeof (orig as any).traceId === 'string' && typeof (orig as any).spanId === 'string') {
                originatingTraceId = (orig as any).traceId
                originatingSpanId = (orig as any).spanId
            } else if (typeof (orig as any).spanContext === 'function') {
                const sc = (orig as any).spanContext()
                originatingTraceId = sc.traceId
                originatingSpanId = sc.spanId
            }
        } else {
            const activeSpan = otelTrace.getActiveSpan()
            if (activeSpan) {
                const sc = activeSpan.spanContext()
                originatingTraceId = sc.traceId
                originatingSpanId = sc.spanId
            }
        }

        const links: SpanLink[] = []
        if (originatingTraceId && originatingSpanId) {
            links.push({
                traceId: originatingTraceId,
                spanId: originatingSpanId,
                attributes: {
                    'lynktrace.link.type': 'caused_by',
                    'pulse.link.type': 'caused_by',
                },
            })
        }
        if (options?.links) {
            for (const link of options.links.slice(0, Math.max(0, MAX_USER_SPAN_LINKS - links.length))) {
                links.push(link)
            }
        }

        const attributes: Attributes = {
            ...boundSpanAttributes(options?.attributes),
            'lynktrace.background': true,
            'pulse.background': true,
        }
        if (originatingTraceId) {
            attributes['lynktrace.originating.trace_id'] = originatingTraceId
            attributes['pulse.originating.trace_id'] = originatingTraceId
        }
        if (originatingSpanId) {
            attributes['lynktrace.originating.span_id'] = originatingSpanId
            attributes['pulse.originating.span_id'] = originatingSpanId
        }

        const resolvedKind = (options?.kind ? toOtelSpanKind(options.kind) : undefined) ?? SpanKind.INTERNAL
        const otelOptions: OTelSpanOptions = {
            attributes: withRequestContextAttributes(attributes),
            kind: resolvedKind,
            links: LynkTraceSpan.toOTelLinks(links),
        }
        if (options?.startTime !== undefined) {
            otelOptions.startTime = options.startTime
        }

        const span = tracer.startSpan(boundSpanName(name), otelOptions, ROOT_CONTEXT)
        activeBackgroundSpans++

        let decremented = false
        const maxLifetimeMs = options?.timeoutMs && options.timeoutMs > 0
            ? options.timeoutMs
            : TRACING_DEFAULTS.maxTraceDurationMs

        const safetyTimer = setTimeout(() => {
            if (!decremented) {
                decremented = true
                activeBackgroundSpans = Math.max(0, activeBackgroundSpans - 1)
            }
        }, maxLifetimeMs)
        safetyTimer.unref?.()

        const origOtelEnd = span.end.bind(span)
        span.end = (...args: Parameters<typeof span.end>) => {
            if (!decremented) {
                decremented = true
                clearTimeout(safetyTimer)
                activeBackgroundSpans = Math.max(0, activeBackgroundSpans - 1)
            }
            return origOtelEnd(...args)
        }

        const pulseSpan = new LynkTraceSpan(span, undefined)
        const origPulseEnd = pulseSpan.end.bind(pulseSpan)
        pulseSpan.end = (endTime) => {
            if (!decremented) {
                decremented = true
                clearTimeout(safetyTimer)
                activeBackgroundSpans = Math.max(0, activeBackgroundSpans - 1)
            }
            origPulseEnd(endTime)
        }

        return pulseSpan
    } catch (err) {
        logger.warn('Failed to start background span', { name, error: err })
        return createNoopSpan(name)
    }
}

// ─── Active Span ────────────────────────────────────────────────────────────

/**
 * Get the currently active span (if any).
 */
export function getActiveSpan(): LynkTraceSpan | null {
    const span = otelTrace.getActiveSpan()
    if (!span) return null
    return new LynkTraceSpan(span)
}

/**
 * Get the internal tracer instance for advanced SDK use.
 * Returns null if tracing is not initialized.
 * @internal
 */
export function getTracer(): Tracer | null {
    return tracer
}

/**
 * Execute a function within a specific OTel context.
 *
 * Prefer `withContext` from `core/context` for user-facing code — that
 * helper additionally propagates the SDK's per-request `ContextStore`
 * (breadcrumbs, requestId, tenantId). This function is the raw OTel
 * primitive for advanced consumers (worker pools, custom propagation).
 *
 * @internal
 */
export function withOtelContext<T>(ctx: Context, fn: () => T): T {
    return otelContext.with(ctx, fn)
}

// ─── Shutdown ───────────────────────────────────────────────────────────────

/**
 * Gracefully shut down the tracer — flushes pending spans and releases the
 * provider/context manager so the next initTracer() can register cleanly.
 *
 * Idempotent: safe to call multiple times. Safe to call before initTracer
 * (no-op).
 */
export async function shutdownTracer(): Promise<void> {
    const logger = getLogger()

    // Snapshot the provider into a local so concurrent calls or a reentrant
    // initTracer() during shutdown can't see a half-cleared module.
    const localProvider = provider
    const ownsLocal = ownsProvider

    if (!localProvider) {
        // Even with no provider, ensure derived state is reset so a stale
        // `initialized` flag from a partial init doesn't block reinit.
        initialized = false
        tracer = null
        ownsProvider = false
        activeBackgroundSpans = 0

        if (attachedProcessors.length > 0) {
            for (const proc of attachedProcessors) {
                try { await proc.forceFlush() } catch {}
                try { await proc.shutdown() } catch {}
            }
            const existing = getExistingGlobalProvider()
            if (existing?._activeSpanProcessor?._spanProcessors) {
                const list = existing._activeSpanProcessor._spanProcessors
                for (const proc of attachedProcessors) {
                    const idx = list.indexOf(proc)
                    if (idx !== -1) list.splice(idx, 1)
                }
            }
            attachedProcessors = []
        }

        // Clear the global guard if we own it — otherwise leave it for
        // whoever registered the provider externally.
        if (ownsLocal) {
            delete (globalThis as Record<symbol, unknown>)[TRACER_PROVIDER_SYMBOL]
            delete (globalThis as Record<symbol, unknown>)[LEGACY_TRACER_PROVIDER_SYMBOL]
        }
        logger.debug('Tracer shutdown finished — host provider preserved')
        return
    }

    // Pre-clear module state so concurrent shutdown calls don't double-call
    // forceFlush/shutdown on the same provider instance.
    sdkResource = undefined
    cachedLabels = undefined
    provider = null
    tracer = null
    ownsProvider = false
    initialized = false
    activeBackgroundSpans = 0

    try {
        if (localProvider) {
            await localProvider.forceFlush()
        }
        try {
            await flushPendingTracesInChunks()
        } catch {}
    } catch (err) {
        logger.error('Failed to flush tracer during shutdown', { error: err })
    }

    try {
        if (ownsLocal && localProvider) {
            await localProvider.shutdown()
            delete (globalThis as Record<symbol, unknown>)[TRACER_PROVIDER_SYMBOL]
            delete (globalThis as Record<symbol, unknown>)[LEGACY_TRACER_PROVIDER_SYMBOL]
            try {
                otelTrace.disable()
            } catch {}
            try {
                otelContext.disable()
            } catch {}
            try {
                propagation.disable()
            } catch {}
        }
        logger.info('OpenTelemetry tracer shut down')
    } catch (err) {
        logger.error('Failed to shut down OpenTelemetry tracer', { error: err })
    }

    // Flush and reset the trace aggregator so buffered traces are emitted
    // before the SDK exits and the singleton is cleared for reinit.
    try {
        resetTraceAggregator()
    } catch (err) {
        logger.warn('Trace aggregator reset failed during shutdown', { error: err })
    }
    try {
        costGovernor.reset()
    } catch {}
}

/**
 * Force-flush pending spans without shutting down.
 */
async function flushPendingTracesInChunks(): Promise<void> {
    const aggregator = getTraceAggregator()
    while (aggregator.pendingCount > 0) {
        let headroom = getPipelineHeadroom()
        if (headroom <= 0) {
            await drainPendingEventProcessing()
            headroom = getPipelineHeadroom()
        }
        const chunk = Math.min(500, Math.max(1, headroom))
        if (aggregator.flushBatch(chunk) === 0) break
        await drainPendingEventProcessing()
    }
}

export async function flushTracer(): Promise<void> {
    if (!provider) {
        for (const processor of attachedProcessors) await processor.forceFlush()
        return
    }
    try {
        try {
            await flushPendingTracesInChunks()
        } catch {}
        await provider.forceFlush()
        try {
            await flushPendingTracesInChunks()
        } catch {}
        await drainPendingEventProcessing()
    } catch (err) {
        getLogger().error('Failed to flush tracer', { error: err })
    }
}

// ─── Utilities ──────────────────────────────────────────────────────────────

function hrTimeToMs(hrTime: [number, number]): number {
    return hrTime[0] * 1000 + hrTime[1] / 1e6
}

function boundSpanName(name: string): string {
    return name.slice(0, 256)
}

/**
 * Convert OTel SpanKind enum to a human-readable string for the event payload.
 * Critical for waterfall rendering and service map generation — without this,
 * the UI cannot distinguish incoming requests (SERVER) from outgoing calls (CLIENT).
 */
function spanKindToString(kind: SpanKind): 'internal' | 'server' | 'client' | 'producer' | 'consumer' {
    switch (kind) {
        case SpanKind.INTERNAL: return 'internal'
        case SpanKind.SERVER: return 'server'
        case SpanKind.CLIENT: return 'client'
        case SpanKind.PRODUCER: return 'producer'
        case SpanKind.CONSUMER: return 'consumer'
        default: return 'internal'
    }
}

function resolveWithSpanArgs<T>(
    fnOrOptions: ((span: LynkTraceSpan) => T | Promise<T>) | SpanOptions,
    optionsOrFn?: SpanOptions | ((span: LynkTraceSpan) => T | Promise<T>)
): { fn: (span: LynkTraceSpan) => T | Promise<T>; options: SpanOptions | undefined } {
    if (typeof fnOrOptions === 'function') {
        return { fn: fnOrOptions, options: optionsOrFn as SpanOptions | undefined }
    }
    if (typeof optionsOrFn === 'function') {
        return { fn: optionsOrFn, options: fnOrOptions }
    }
    throw new TypeError('withSpan requires a callback function')
}

function resolveWithSpanSyncArgs<T>(
    fnOrOptions: ((span: LynkTraceSpan) => T) | SpanOptions,
    optionsOrFn?: SpanOptions | ((span: LynkTraceSpan) => T)
): { fn: (span: LynkTraceSpan) => T; options: SpanOptions | undefined } {
    if (typeof fnOrOptions === 'function') {
        return { fn: fnOrOptions, options: optionsOrFn as SpanOptions | undefined }
    }
    if (typeof optionsOrFn === 'function') {
        return { fn: optionsOrFn, options: fnOrOptions }
    }
    throw new TypeError('withSpanSync requires a callback function')
}

function toOtelSpanOptions(options?: SpanOptions): OTelSpanOptions {
    const otelOptions: OTelSpanOptions = {}
    otelOptions.attributes = withRequestContextAttributes(boundSpanAttributes(options?.attributes))
    if (options?.kind) {
        const kind = toOtelSpanKind(options.kind)
        if (kind !== undefined) {
            otelOptions.kind = kind
        }
    }
    if (options?.startTime) otelOptions.startTime = options.startTime
    if (options?.links) otelOptions.links = LynkTraceSpan.toOTelLinks(options.links)
    return otelOptions
}

function toOtelSpanKind(kind?: import('./span.js').SpanKindName): SpanKind | undefined {
    switch (kind) {
        case 'internal': return SpanKind.INTERNAL
        case 'server': return SpanKind.SERVER
        case 'client': return SpanKind.CLIENT
        case 'producer': return SpanKind.PRODUCER
        case 'consumer': return SpanKind.CONSUMER
        default: return undefined
    }
}

function resolveParentContext(parent?: import('./span.js').SpanOptions['parent']): Context | undefined {
    if (!parent) return undefined
    if (typeof (parent as any).getValue === 'function' && typeof (parent as any).setValue === 'function') {
        return parent as Context
    }
    if (typeof (parent as any).getOTelSpan === 'function') {
        return otelTrace.setSpan(otelContext.active(), (parent as any).getOTelSpan())
    }
    if ((parent as any).otelSpan) {
        return otelTrace.setSpan(otelContext.active(), (parent as any).otelSpan)
    }
    if (typeof (parent as any).spanContext === 'function') {
        return otelTrace.setSpan(otelContext.active(), parent as Span)
    }
    if (typeof (parent as any).traceId === 'string' && typeof (parent as any).spanId === 'string') {
        const spanContext: import('@opentelemetry/api').SpanContext = {
            traceId: (parent as any).traceId,
            spanId: (parent as any).spanId,
            traceFlags: typeof (parent as any).traceFlags === 'number' ? (parent as any).traceFlags : 1,
            ...(typeof (parent as any).isRemote === 'boolean' ? { isRemote: (parent as any).isRemote } : {}),
            ...((parent as any).traceState ? { traceState: (parent as any).traceState } : {}),
        }
        return otelTrace.setSpanContext(otelContext.active(), spanContext)
    }
    return undefined
}

function resolveParentSpanId(options?: SpanOptions, parentContext?: Context): string | undefined {
    if (options?.parent) {
        const p = options.parent as any
        if (typeof p.spanId === 'string') return p.spanId
        if (typeof p.spanContext === 'function') return p.spanContext().spanId
        if (typeof p.getOTelSpan === 'function') return p.getOTelSpan().spanContext().spanId
    }
    if (parentContext) {
        try {
            const span = otelTrace.getSpan(parentContext)
            if (span) return span.spanContext().spanId
        } catch {}
    }
    return snapshotActiveSpanId()
}

function withRequestContextAttributes(attributes?: Attributes): Attributes {
    const requestCtx = getRequestContext()
    if (!requestCtx) return boundSpanAttributes(attributes)

    const tenantId = requestCtx.extra?.['tenantId']
    const enriched: Attributes = {
        ...boundSpanAttributes(attributes),
        [PULSE_CONTEXT_ATTRIBUTES.requestId]: requestCtx.requestId,
    }

    if (requestCtx.sessionId) enriched[PULSE_CONTEXT_ATTRIBUTES.sessionId] = requestCtx.sessionId
    if (requestCtx.userId) enriched[PULSE_CONTEXT_ATTRIBUTES.userId] = requestCtx.userId
    if (typeof tenantId === 'string' && tenantId) enriched[PULSE_CONTEXT_ATTRIBUTES.tenantId] = tenantId

    return enriched
}

function toAttrString(value: unknown): string | undefined {
    return typeof value === 'string' && value.length > 0 ? value : undefined
}

runtimeModules.tracer = { flushTracer, shutdownTracer }
