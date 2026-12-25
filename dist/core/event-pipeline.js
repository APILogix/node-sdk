/**
 * Central event processing pipeline — async, non-blocking, priority-governed.
 *
 * Architecture:
 *   Every captured event flows through a deferred async pipeline:
 *     capture → accept → [setImmediate] → normalize → sanitize → enrich →
 *     dedup → scope → plugin processors → beforeSend → route → persist
 *
 * Lifecycle model:
 *   1. `enqueueEvent()` synchronously validates and accepts the event,
 *      returning an `EventReceipt` with `accepted` status and `eventId`.
 *   2. Processing is deferred via `setImmediate()` to avoid blocking the
 *      caller's request lifecycle (critical for low-latency capture).
 *   3. The `receipt.processed` promise resolves when async processing completes.
 *   4. `processEvent()` is a backward-compatible wrapper returning `boolean`.
 *
 * Persistence governance:
 *   Events are persisted selectively via `PersistenceGovernor`:
 *     - critical (errors, crashes): always persisted for crash recovery
 *     - important (spans, requests): persisted unless high memory pressure
 *     - transient (metrics, messages): persisted only under normal pressure
 *   This prevents disk I/O from becoming a throughput bottleneck at scale.
 *
 * Load shedding & Correlation Groups:
 *   The pipeline integrates with `LoadShedder` and `AdaptivePressureMonitor`
 *   to drop low-priority telemetry under system pressure at the correlation-group
 *   level before any expensive processing occurs.
 *
 * Quota Control:
 *   Integrated with `QuotaController` to gracefully suppress billable telemetry
 *   during exhaustion while preserving application execution and SDK runtime.
 *
 * Replay safety:
 *   Persisted events are replayed on SDK restart via `PersistentStorage`.
 *   The `PersistenceGovernor` bounds replay pressure by limiting what gets
 *   persisted in the first place.
 *
 * Each pipeline step is a pure function: (event) => event | null
 * Returning null drops the event from the pipeline.
 */
import { client } from './client.js';
import { getRequestContext, getSpanId, getTraceId } from './context.js';
import { eventQueue } from '../transport/queue.js';
import { normalizeEvent, normalizeOwnedSpan, snapshotEvent, rememberSpanAttributes, getValidatedSpanAttributes, isValidatedSpanAttributes, SPAN_ATTR_LONGEST_MASK, SPAN_ATTR_COUNT_SHIFT, } from '../processors/normalizer.js';
export { rememberSpanAttributes };
import { sanitizeEvent } from '../processors/sanitizer.js';
import { getLogger } from '../utils/logger.js';
import { generateId } from '../utils/uuid.js';
import { epochMs } from '../utils/time.js';
import { runtimeModules } from './runtime-modules.js';
import { errorDeduplicator, traceDeduplicator } from '../processors/deduplicator.js';
import { SecurityScrubber } from '../processors/security-scrubber.js';
import { receiveWorkerEvent, rememberScrubbed } from '../transport/wire-snapshot.js';
import { dispatchWire, closePipelineWorker, pipelineStats } from '../processors/pipeline-dispatch.js';
import { applyScopeToEvent } from './scope.js';
import { loadShedder, pressureMetricAggregator } from '../transport/load-shedder.js';
import { adaptivePressure } from '../utils/adaptive-pressure.js';
import { isSDKShuttingDown } from './lifecycle.js';
import { quotaController } from './quota-controller.js';
import { acceptedReceipt, acceptedSyncReceipt, rejectedReceipt, } from './event-receipt.js';
// ─── Remote Config Engine Imports ───────────────────────────────────────────
import { KillswitchEngine } from './killswitch-engine.js';
import { SamplingEngine } from './sampling-engine.js';
import { EntitlementGate } from './entitlement-gate.js';
import { LimitsEngine } from './limits-engine.js';
import { TransportRouter } from '../transport/transport-router.js';
import { ConfigManager } from './config-manager.js';
import { ERROR_DEFAULTS } from '../constants/internal-defaults.js';
import { peekSessionManager } from '../session/session-manager.js';
import { tenantGovernor } from './tenant-isolation.js';
import { sdkConsoleDebug } from '../utils/console-debug.js';
import { sanitizeResourceAttributes } from '../utils/resource-context.js';
const PLUGIN_TIMEOUT_MS = 50;
const EVENT_PROCESSOR_TIMEOUT_MS = 50;
const DEFAULT_BEFORE_SEND_TIMEOUT_MS = 1_000;
class AsyncWorkTimeoutError extends Error {
    constructor(message) {
        super(message);
        this.name = 'AsyncWorkTimeoutError';
    }
}
/**
 * Source-context attachment reads files from disk — bound it so slow I/O
 * can never stall the pipeline. On timeout the original frames are kept.
 */
const SOURCE_CONTEXT_TIMEOUT_MS = 250;
/**
 * Hard cap on in-flight pipeline tasks. Under sustained load faster than
 * the pipeline drains, an unbounded set would exhaust memory; excess events
 * are rejected instead and counted in `pendingPipelineDrops`.
 */
const MAX_PENDING_PIPELINES = 1_000;
const pendingPipelines = new Set();
let pendingPipelineDrops = 0;
let preInitDrops = 0;
/**
 * Once set, no new event may join the pendingPipelines set — drain becomes
 * monotonic and is guaranteed to complete in finite time. New events arriving
 * after this flag is set are rejected synchronously by enqueueEvent().
 */
let pipelineDraining = false;
// ─── Public API ─────────────────────────────────────────────────────────────
/**
 * Accept an event into the processing pipeline and return an EventReceipt.
 *
 * This is the preferred entry point for event capture. It provides clear
 * async acceptance semantics:
 *
 * - `receipt.accepted` — event entered the pipeline (synchronous)
 * - `receipt.eventId` — assigned event ID for correlation
 * - `receipt.reason` — why the event was rejected (if `accepted === false`)
 * - `receipt.processed` — promise resolving when processing completes
 *
 * The pipeline is intentionally non-blocking. Processing is deferred via
 * `setImmediate()` to avoid blocking the caller's request lifecycle.
 */
export function enqueueEvent(rawEvent) {
    return admitEvent(rawEvent, false);
}
// The assembler owns the document and has already bounded its tree. Normalize
// it once for both capture and processing. Public input always takes a snapshot.
export function processTraceDocument(document) {
    const tailPromoted = document.type === 'trace' && document.tailSampled === true;
    return admitEvent(document, document.type === 'trace' && client.initialized, undefined, tailPromoted).accepted;
}
// Only called by the OTel processor with a new span object. Linked spans
// and event attributes can carry external references, so keep the public
// bounded snapshot path for those. Never trust a marker from captureEvent.
export function processFinishedSpan(span, bypassSpanSampling = false) {
    if (client.initialized && span.type === 'span' &&
        Array.isArray(span.events) && !span.events.length &&
        Array.isArray(span.links) && !span.links.length &&
        span.resource && typeof span.resource === 'object' && Object.isFrozen(span.resource)) {
        return admitEvent(span, true, span.resource, bypassSpanSampling).accepted;
    }
    return admitEvent(span, false, undefined, bypassSpanSampling).accepted;
}
function admitEvent(rawEvent, normalizedAtCapture, labels, bypassSpanSampling = false) {
    if (!rawEvent || typeof rawEvent !== 'object') {
        return {
            accepted: false,
            eventId: generateId(),
            reason: 'invalid_event',
            processed: Promise.resolve(false),
        };
    }
    const logger = getLogger();
    const rawRecord = rawEvent;
    const rawEventType = rawRecord['type'];
    const eventType = typeof rawEventType === 'string' ? rawEventType.slice(0, 256) : 'unknown';
    const rawEventId = rawEvent['eventId'];
    let eventId = (typeof rawEventId === 'string' && rawEventId.length > 0 && rawEventId.length <= 256)
        ? rawEventId
        : undefined;
    const ensureEventId = () => (eventId ??= generateId());
    const internalTelemetry = isInternalTelemetryEvent(rawEvent);
    const isFatalCrash = rawRecord['type'] === 'error' && (rawRecord['severity'] === 'fatal' ||
        rawRecord['mechanism'] === 'uncaughtException' ||
        (typeof rawRecord['mechanism'] === 'object' && rawRecord['mechanism'] !== null && rawRecord['mechanism']['type'] === 'uncaughtException'));
    sdkConsoleDebug('event accepted', {
        eventType,
        eventId,
        initialized: client.initialized,
        internalTelemetry,
        isFatalCrash,
    });
    // Gate 1: Reject events during shutdown (fatal crash telemetry is exempt)
    if (isSDKShuttingDown() && !internalTelemetry && !isFatalCrash) {
        logger.debug('Event rejected — telemetry is shutting down', { eventType });
        return rejectedReceipt(ensureEventId(), 'sdk_shutting_down');
    }
    // Gate 1.1: Reject new events once the pipeline has begun draining (fatal crash telemetry is exempt)
    if (pipelineDraining && !internalTelemetry && !isFatalCrash) {
        return rejectedReceipt(ensureEventId(), 'pipeline_draining');
    }
    // Gate 1.4: SDK disabled due to invalid configuration
    if (client.getState() === 'disabled') {
        return rejectedReceipt(ensureEventId(), 'sdk_disabled');
    }
    // Gate 1.5: Global killswitch — SDK disabled via remote config
    const killswitchEngine = KillswitchEngine.getInstance();
    if (killswitchEngine?.isSDKDisabled()) {
        return rejectedReceipt(ensureEventId(), 'sdk_disabled_by_killswitch');
    }
    // Reject saturated work before traversing caller-owned event payloads.
    // pendingPipelines already includes jobs waiting on the worker, so do not
    // expand the ceiling by pipelineStats().pending.
    if (client.initialized && pendingPipelines.size >= MAX_PENDING_PIPELINES) {
        pendingPipelineDrops++;
        if (pendingPipelineDrops === 1 || pendingPipelineDrops % 1000 === 0) {
            logger.warn('Event rejected — pipeline overloaded', {
                eventType,
                maxPending: MAX_PENDING_PIPELINES,
                totalDrops: pendingPipelineDrops,
            });
        }
        return rejectedReceipt(ensureEventId(), 'pipeline_overloaded');
    }
    const resolvedEventId = ensureEventId();
    // Synchronously resolve context IDs (traceId, spanId, requestId) so correlation groups are accurate
    const ctx = getRequestContext();
    const traceId = boundedCorrelationId(rawRecord['traceId'])
        ?? boundedCorrelationId(ctx?.traceId)
        ?? boundedCorrelationId(getTraceId());
    const spanId = boundedCorrelationId(rawRecord['spanId'])
        ?? boundedCorrelationId(ctx?.spanId)
        ?? boundedCorrelationId(getSpanId());
    const requestId = boundedCorrelationId(rawRecord['requestId'])
        ?? boundedCorrelationId(ctx?.requestId);
    // Fast shallow candidate for early gate decisions (quota + load shedder)
    // Avoids expensive deep-cloning of payloads that will be shed or dropped.
    const shallowCandidate = normalizedAtCapture &&
        rawRecord.eventId === resolvedEventId && rawRecord.traceId === traceId &&
        rawRecord.spanId === spanId && rawRecord.requestId === requestId ? rawRecord : {
        ...rawRecord,
        eventId: resolvedEventId,
        ...(traceId ? { traceId } : {}),
        ...(spanId ? { spanId } : {}),
        ...(requestId ? { requestId } : {}),
    };
    const priority = loadShedder.classifyEvent(shallowCandidate);
    // Gate 1.8: Quota Controller check
    if (!quotaController.shouldAdmit(priority)) {
        logger.debug('Event rejected — quota exhausted', { eventType, priority });
        return rejectedReceipt(resolvedEventId, 'quota_exhausted');
    }
    // Gate 2: Load shedding under adaptive pressure with correlation groups
    if (loadShedder.shouldShed(shallowCandidate, priority)) {
        logger.debug('Event shed by load shedder', { eventType, priority });
        return rejectedReceipt(resolvedEventId, 'load_shed');
    }
    // Gate 2.1: Aggregate counters, histograms, and gauges under pressure with bounded series.
    if (eventType === 'metric' && client.initialized) {
        const pressureState = adaptivePressure.getState();
        if (pressureState === 'PRESSURED' || pressureState === 'CRITICAL' || pressureState === 'RECOVERING') {
            const mType = rawRecord['metricType'];
            const mName = typeof rawRecord['metricName'] === 'string' ? rawRecord['metricName'] : '';
            const mVal = typeof rawRecord['value'] === 'number' ? rawRecord['value'] : NaN;
            const mTags = (rawRecord['tags'] && typeof rawRecord['tags'] === 'object' && !Array.isArray(rawRecord['tags']))
                ? rawRecord['tags']
                : {};
            const mUnit = typeof rawRecord['unit'] === 'string' ? rawRecord['unit'] : undefined;
            const mTs = typeof rawRecord['timestamp'] === 'number' ? rawRecord['timestamp'] : Date.now();
            if (mName && Number.isFinite(mVal)) {
                if (mType === 'counter') {
                    pressureMetricAggregator.recordCounter(mName, mVal, mTags, mTs, mUnit);
                    return acceptedSyncReceipt(resolvedEventId);
                }
                if (mType === 'histogram') {
                    const mCount = typeof rawRecord['count'] === 'number' && rawRecord['count'] > 0 ? rawRecord['count'] : 1;
                    const mSum = typeof rawRecord['sum'] === 'number' ? rawRecord['sum'] : mVal * mCount;
                    const mMin = typeof rawRecord['min'] === 'number' ? rawRecord['min'] : mVal;
                    const mMax = typeof rawRecord['max'] === 'number' ? rawRecord['max'] : mVal;
                    pressureMetricAggregator.recordHistogram(mName, mVal, mTags, mTs, mUnit, mCount, mSum, mMin, mMax);
                    return acceptedSyncReceipt(resolvedEventId);
                }
                if (mType === 'gauge') {
                    pressureMetricAggregator.recordGauge(mName, mVal, mTags, mTs, mUnit);
                    return acceptedSyncReceipt(resolvedEventId);
                }
            }
        }
    }
    // Deep snapshot caller-owned payloads ONLY after passing shed & quota gates
    const deferOwned = normalizedAtCapture && canDispatch() &&
        (labels ? boundedSpan(rawRecord, true) : boundedTrace(rawRecord.rootSpan));
    const candidateEvent = (deferOwned ? captureOwned(rawRecord) :
        labels ? normalizeOwnedSpan(rawRecord, client.metadata) : normalizedAtCapture
            ? normalizeEvent(rawEvent, client.metadata)
            : snapshotEvent(rawEvent));
    candidateEvent.eventId = resolvedEventId;
    if (traceId)
        candidateEvent.traceId = traceId;
    if (spanId)
        candidateEvent.spanId = spanId;
    if (requestId)
        candidateEvent.requestId = requestId;
    // Gate 4: Pre-init buffering — buffer without async processing
    if (!client.initialized) {
        const event = ensureBaseFields(candidateEvent, resolvedEventId);
        if (!eventQueue.add(event)) {
            preInitDrops++;
            if (preInitDrops === 1 || preInitDrops % 1000 === 0) {
                logger.warn('Pre-init event rejected by queue', {
                    eventType: event.type,
                    eventId: event.eventId,
                    totalDropped: preInitDrops,
                });
            }
            return rejectedReceipt(resolvedEventId, 'pre_init_queue_full');
        }
        logger.debug('Event buffered pre-init', {
            eventType: event.type,
            eventId: event.eventId,
        });
        return acceptedSyncReceipt(resolvedEventId);
    }
    // Accept: defer processing via setImmediate.
    let resolveProcessed;
    const pending = new Promise(resolve => {
        resolveProcessed = resolve;
    });
    pendingPipelines.add(pending);
    // Express requests already have a bounded, private snapshot, ID and start
    // time. Reuse it without two more object spreads in ensureBaseFields.
    const completeRequest = eventType === 'request' && candidateEvent.type === 'request' &&
        typeof candidateEvent.timestamp === 'number' &&
        !('__lynktraceInternal' in candidateEvent || '__pulseInternal' in candidateEvent);
    const schedule = internalTelemetry && eventType === 'span' ? queueMicrotask : setImmediate;
    schedule(() => {
        processAdmitted(candidateEvent, resolvedEventId, normalizedAtCapture && !deferOwned, labels, deferOwned || completeRequest, bypassSpanSampling, priority).then(result => {
            pendingPipelines.delete(pending);
            resolveProcessed(result);
        }, error => {
            pendingPipelines.delete(pending);
            logger.error('Async event pipeline failed', { error });
            resolveProcessed(false);
        });
    });
    return acceptedReceipt(resolvedEventId, pending);
}
/**
 * Process and enqueue an event through the full pipeline.
 *
 * **Backward-compatible wrapper** — returns `true` if the event was accepted
 * into the pipeline, `false` if it was synchronously rejected.
 */
export function processEvent(rawEvent) {
    return enqueueEvent(rawEvent).accepted;
}
/** Remaining slots before MAX_PENDING_PIPELINES rejects incoming events. */
export function getPipelineHeadroom() {
    return Math.max(0, MAX_PENDING_PIPELINES - pendingPipelines.size);
}
/**
 * Drain in-flight pipeline work to completion.
 * @param rejectNew Whether to reject new incoming events while draining (true during shutdown, false during flush).
 */
export async function drainPendingEventProcessing(rejectNew = false) {
    if (rejectNew) {
        pipelineDraining = true;
    }
    try {
        if (!rejectNew) {
            const snapshot = [...pendingPipelines];
            if (snapshot.length > 0) {
                await Promise.allSettled(snapshot);
            }
            return;
        }
        while (pendingPipelines.size > 0) {
            await Promise.allSettled([...pendingPipelines]);
        }
    }
    finally {
        if (rejectNew) {
            pipelineDraining = false;
        }
    }
}
/**
 * Reset the pipeline-draining flag.
 */
export function resetEventPipeline() {
    closePipelineWorker();
    pipelineDraining = false;
    pendingPipelines.clear();
    pendingPipelineDrops = 0;
    preInitDrops = 0;
    traceDeduplicator.reset();
}
/**
 * Async pipeline — processes a single event through all pipeline stages.
 */
export async function processEventAsync(rawEvent, assignedEventId) {
    return processAdmitted(rawEvent, assignedEventId, false);
}
function captureOwned(raw) {
    // Only the OTel processor creates these flat, scalar-only standalone
    // snapshots. Keep a separate top-level record for context enrichment.
    // The aggregate retains the original, including its private markers.
    if (raw.type === 'span') {
        return {
            type: 'span', eventId: raw.eventId, spanId: raw.spanId, traceId: raw.traceId,
            parentSpanId: raw.parentSpanId, parentIsRemote: raw.parentIsRemote,
            name: raw.name, kind: raw.kind, startTime: raw.startTime, endTime: raw.endTime,
            duration: raw.duration, exclusiveDuration: raw.exclusiveDuration,
            status: raw.status, statusMessage: raw.statusMessage, attributes: raw.attributes,
            isSampled: raw.isSampled, traceFlags: raw.traceFlags, events: raw.events, links: raw.links,
            requestId: raw.requestId, sessionId: raw.sessionId, userId: raw.userId, tenantId: raw.tenantId,
            timestamp: epochMs(),
        };
    }
    const { __pulseInternal, __lynktraceInternal, metadata, resource, ...fields } = raw;
    fields.timestamp = epochMs();
    return fields;
}
async function processAdmitted(rawEvent, assignedEventId, normalizedAtCapture, labels, capturedOwned = false, bypassSpanSampling = false, cachedPriority) {
    const logger = getLogger();
    try {
        const killswitch = KillswitchEngine.getInstance();
        if (killswitch?.isSDKDisabled() || client.getState() === 'disabled') {
            return false;
        }
        let event = normalizedAtCapture || capturedOwned ? rawEvent : ensureBaseFields(rawEvent, assignedEventId);
        if (labels && !client.initialized)
            event = { ...event, resource: labels };
        if (!client.initialized) {
            logger.debug('Event buffered pre-init', {
                eventType: event.type,
                eventId: event.eventId,
            });
            if (!eventQueue.add(event)) {
                preInitDrops++;
                if (preInitDrops === 1 || preInitDrops % 1000 === 0) {
                    logger.warn('Pre-init event rejected by queue', {
                        eventType: event.type,
                        eventId: event.eventId,
                        totalDropped: preInitDrops,
                    });
                }
                return false;
            }
            return true;
        }
        const config = ConfigManager.getInstance().getConfig();
        if (!isFeatureEnabled(event, config)) {
            logger.debug('Event dropped — feature disabled by remote configuration', {
                eventType: event.type,
            });
            return false;
        }
        if (!isEntitled(event)) {
            logger.debug('Event dropped — backend entitlement denied', { eventType: event.type });
            return false;
        }
        if (!isSampled(event, bypassSpanSampling)) {
            logger.debug('Event dropped — remote sampling decision', { eventType: event.type });
            return false;
        }
        const tenantId = extractTenantId(event);
        if (!tenantGovernor.admit(tenantId, isHighPriority(event))) {
            return false;
        }
        const limitsEngineAsync = LimitsEngine.getInstance();
        if (limitsEngineAsync && !(capturedOwned && labels && event.type === 'span' &&
            !('tags' in event || 'context' in event) && fitsCurrentLimits(event.attributes, limitsEngineAsync))) {
            event = limitsEngineAsync.enforceAttributeLimits(event);
        }
        const deferred = canDispatch() && (event.type === 'request' || event.type === 'trace' || !!labels);
        let priorityInvalidated = false;
        if (!normalizedAtCapture && !deferred) {
            const prevLevel = event.type === 'log' ? event.level : undefined;
            event = normalizeEvent(event, client.metadata);
            if (event.type === 'log' && event.level !== prevLevel) {
                priorityInvalidated = true;
            }
        }
        const prevTraceId = event.traceId;
        const prevRequestId = event.requestId;
        event = enrichFromContext(event);
        if (event.traceId !== prevTraceId ||
            event.requestId !== prevRequestId) {
            priorityInvalidated = true;
        }
        let errorDedupKey = null;
        // Step 6.5: Error deduplication — suppress duplicate errors within window
        if (event.type === 'error' && 'fingerprint' in event && typeof event.fingerprint === 'string') {
            const eventRecord = event;
            const isFatal = eventRecord['severity'] === 'fatal' ||
                eventRecord['classification']?.fatal === true ||
                eventRecord['mechanism'] === 'uncaughtException' ||
                (eventRecord['handled'] === false && eventRecord['mechanism'] === 'uncaughtException');
            const tenantId = eventRecord['tenantId']
                ?? eventRecord['context']?.['tenantId']
                ?? getRequestContext()?.extra?.['tenantId']
                ?? eventRecord['tags']?.['tenantId']
                ?? 'global';
            const route = eventRecord['route']
                ?? eventRecord['transaction']
                ?? eventRecord['context']?.['route']
                ?? eventRecord['tags']?.['route']
                ?? eventRecord['url']
                ?? 'unknown';
            const statusCode = eventRecord['statusCode'] ?? '';
            const projectId = event.metadata?.projectId ?? client.metadata.projectId;
            const release = event.metadata?.release ?? client.metadata.release;
            const compositeKey = `${event.fingerprint}:${projectId}:${release}:${tenantId}:${route}:${statusCode}`;
            errorDedupKey = compositeKey;
            const dedupResult = errorDeduplicator.checkDuplicate(compositeKey);
            if (!isFatal && dedupResult.isDuplicate) {
                logger.debug('Event dropped — duplicate error within suppression window', {
                    fingerprint: event.fingerprint,
                    eventType: event.type,
                    eventId: event.eventId,
                });
                return false;
            }
            if (dedupResult.occurrenceCount > 1) {
                ;
                event.occurrenceCount = dedupResult.occurrenceCount;
            }
        }
        // Step 6.6: Trace deduplication — suppress identical re-emitted traces within suppression window
        if (event.type === 'trace' && 'traceId' in event && typeof event.traceId === 'string') {
            if (traceDeduplicator.isDuplicate(event.traceId)) {
                logger.debug('Event dropped — duplicate trace within suppression window', {
                    traceId: event.traceId,
                    eventType: event.type,
                    eventId: event.eventId,
                });
                return false;
            }
        }
        event = applyScopeToEvent(event, true);
        // Step 7: Attach source context to error stack frames
        if (event.type === 'error' &&
            'stack' in event &&
            Array.isArray(event.stack)) {
            const frames = event.stack;
            if (config.errors?.attachSourceContext ?? ERROR_DEFAULTS.attachSourceContext) {
                try {
                    const sourceCtx = runtimeModules.sourceContext ?? await import('../processors/source-context.js');
                    const enrichedFrames = await withTimeout(sourceCtx.attachSourceContext(frames), SOURCE_CONTEXT_TIMEOUT_MS, 'attachSourceContext timed out');
                    event = { ...event, stack: enrichedFrames };
                }
                catch {
                    // Best-effort
                }
            }
        }
        // Step 7.5: Sanitize & scrub PII before plugin/user processors observe the event
        let activeScrubber = SecurityScrubber.getInstance();
        const inlineFast = Boolean(deferred && activeScrubber && !('extra' in event || 'contexts' in event) &&
            (labels || !('resource' in event)) &&
            ((capturedOwned && !!labels && event.type === 'span' && smallSpanScope(event)) ||
                (event.type === 'request' && isSimpleRequest(event)) ||
                (event.type === 'trace' && capturedOwned && boundedTrace(event.rootSpan))));
        if (deferred && !inlineFast && activeScrubber && canDispatch() && !('extra' in event || 'contexts' in event) &&
            (labels || !('resource' in event))) {
            const revision = activeScrubber.policyRevision;
            const metadata = client.metadata;
            const base = client.resource;
            const work = dispatchWire({ event, labels: labels ? providerLabels(labels, activeScrubber) : undefined }, metadata, activeScrubber, capturedOwned && !!labels && smallSpanScope(event), base ?? undefined);
            if (work) {
                const json = await work;
                if (KillswitchEngine.getInstance()?.isSDKDisabled() || client.getState() === 'disabled' || !client.initialized)
                    return false;
                const current = SecurityScrubber.getInstance();
                if (json && current === activeScrubber && current.policyRevision === revision &&
                    client.metadata === metadata && base === client.resource && canDispatch()) {
                    return routeProcessed(event, current, json, priorityInvalidated ? undefined : cachedPriority, priorityInvalidated ? cachedPriority : undefined);
                }
                activeScrubber = current;
            }
        }
        if (deferred && !normalizedAtCapture) {
            const prevLevel = event.type === 'log' ? event.level : undefined;
            event = capturedOwned && labels && event.type === 'span'
                ? normalizeOwnedSpan(event, client.metadata)
                : normalizeEvent(event, client.metadata);
            if (event.type === 'log' && event.level !== prevLevel) {
                priorityInvalidated = true;
            }
        }
        const policyRevision = activeScrubber?.policyRevision;
        // Extensions must see the same normalized and scrubbed labels as before.
        const shared = labels && activeScrubber && !client.options?.beforeSend &&
            !client.eventProcessors.length && !client.plugins.length;
        if (labels && !shared)
            event = { ...event, resource: labels };
        event = activeScrubber ? activeScrubber.scrub(event) : sanitizeEvent(event);
        let extensionResultApplied = false;
        // Plugin event processors
        for (const plugin of [...client.plugins]) {
            if (plugin.processEvent) {
                let hookPromise;
                try {
                    hookPromise = Promise.resolve(plugin.processEvent(snapshotEvent(event)));
                    const result = await withTimeout(hookPromise, PLUGIN_TIMEOUT_MS, `Plugin processEvent timed out: ${plugin.meta.name}`);
                    if (result === null) {
                        logger.debug('Event dropped by plugin', {
                            pluginName: plugin.meta.name,
                            eventType: event.type,
                            eventId: event.eventId,
                        });
                        return false;
                    }
                    event = normalizeEvent(result, client.metadata);
                    extensionResultApplied = true;
                }
                catch (pluginError) {
                    if (pluginError instanceof AsyncWorkTimeoutError) {
                        client.unregisterPlugin(plugin);
                        if (hookPromise) {
                            void hookPromise.then(() => plugin.teardown?.(), () => undefined).catch(teardownError => {
                                logger.warn('Timed-out plugin teardown failed', {
                                    pluginName: plugin.meta.name,
                                    error: teardownError,
                                });
                            });
                        }
                    }
                    logger.warn('Plugin processEvent threw', {
                        pluginName: plugin.meta.name,
                        error: pluginError,
                    });
                }
            }
        }
        // User-registered event processors
        for (const processor of [...client.eventProcessors]) {
            let processorPromise;
            try {
                processorPromise = Promise.resolve(processor(snapshotEvent(event)));
                const result = await withTimeout(processorPromise, EVENT_PROCESSOR_TIMEOUT_MS, 'EventProcessor timed out');
                if (result === null) {
                    logger.debug('Event dropped by event processor', {
                        eventType: event.type,
                        eventId: event.eventId,
                    });
                    return false;
                }
                event = normalizeEvent(result, client.metadata);
                extensionResultApplied = true;
            }
            catch (processorError) {
                if (processorError instanceof AsyncWorkTimeoutError) {
                    client.unregisterEventProcessor(processor);
                    if (processorPromise)
                        void processorPromise.then(() => undefined, () => undefined);
                }
                logger.warn('EventProcessor threw', { error: processorError });
            }
        }
        // beforeSend hook (user-provided)
        const beforeSendTimeoutMs = client.options?.beforeSendTimeoutMs ?? DEFAULT_BEFORE_SEND_TIMEOUT_MS;
        const beforeSend = client.options?.beforeSend;
        if (beforeSend && client.isBeforeSendHookDisabled(beforeSend)) {
            // The hook may enforce customer-specific privacy rules. Never bypass it.
            if (errorDedupKey)
                errorDeduplicator.delete(errorDedupKey);
            return false;
        }
        if (beforeSend) {
            let beforeSendPromise;
            try {
                beforeSendPromise = Promise.resolve(beforeSend(snapshotEvent(event)));
                const result = await withTimeout(beforeSendPromise, beforeSendTimeoutMs, 'beforeSend timed out');
                if (result === null) {
                    logger.debug('Event dropped by beforeSend', {
                        eventType: event.type,
                        eventId: event.eventId,
                    });
                    if (errorDedupKey) {
                        errorDeduplicator.delete(errorDedupKey);
                    }
                    return false;
                }
                event = normalizeEvent(result, client.metadata);
                extensionResultApplied = true;
            }
            catch (beforeSendError) {
                if (beforeSendError instanceof AsyncWorkTimeoutError) {
                    client.disableBeforeSendHook(beforeSend, 30_000);
                    logger.error('beforeSend timed out — placed on 30s cooldown before re-enabling (fail-closed for this event)', {
                        error: beforeSendError,
                        cooldownMs: 30_000,
                        timeoutCount: client.getBeforeSendTimeoutCount(),
                    });
                    if (beforeSendPromise)
                        void beforeSendPromise.then(() => undefined, () => undefined);
                }
                else {
                    logger.error('beforeSend threw an unhandled error — dropping event (fail-closed)', { error: beforeSendError });
                }
                if (errorDedupKey) {
                    errorDeduplicator.delete(errorDedupKey);
                }
                return false;
            }
        }
        // Plugin beforeSend hooks
        for (const plugin of [...client.plugins]) {
            if (plugin.beforeSend) {
                let hookPromise;
                try {
                    hookPromise = Promise.resolve(plugin.beforeSend(snapshotEvent(event)));
                    const result = await withTimeout(hookPromise, beforeSendTimeoutMs, `Plugin beforeSend timed out: ${plugin.meta.name}`);
                    if (result === null) {
                        logger.debug('Event dropped by plugin beforeSend', {
                            pluginName: plugin.meta.name,
                            eventType: event.type,
                        });
                        if (errorDedupKey) {
                            errorDeduplicator.delete(errorDedupKey);
                        }
                        return false;
                    }
                    event = normalizeEvent(result, client.metadata);
                    extensionResultApplied = true;
                }
                catch (pluginError) {
                    if (pluginError instanceof AsyncWorkTimeoutError) {
                        client.unregisterPlugin(plugin);
                        if (hookPromise) {
                            void hookPromise.then(() => plugin.teardown?.(), () => undefined).catch(teardownError => {
                                logger.warn('Timed-out plugin teardown failed', {
                                    pluginName: plugin.meta.name,
                                    error: teardownError,
                                });
                            });
                        }
                    }
                    logger.warn('Plugin beforeSend threw or timed out — dropping event (fail-closed)', {
                        pluginName: plugin.meta.name,
                        error: pluginError,
                    });
                    if (errorDedupKey) {
                        errorDeduplicator.delete(errorDedupKey);
                    }
                    return false;
                }
            }
        }
        if (extensionResultApplied) {
            const boundedEvent = normalizeEvent(event, client.metadata);
            event = activeScrubber ? activeScrubber.scrub(boundedEvent) : sanitizeEvent(boundedEvent);
        }
        if (event.metadata !== client.metadata)
            event = { ...event, metadata: client.metadata };
        if (shared && labels && activeScrubber) {
            event = { ...event, resource: providerLabels(labels, activeScrubber) };
        }
        else if ('resource' in event) {
            event = { ...event, resource: mergedLabels(event.resource, activeScrubber) };
        }
        const reusable = activeScrubber && !extensionResultApplied && activeScrubber.policyRevision === policyRevision
            ? activeScrubber : null;
        const invalidated = extensionResultApplied || priorityInvalidated;
        return routeProcessed(event, reusable, undefined, invalidated ? undefined : cachedPriority, invalidated ? cachedPriority : undefined);
    }
    catch (error) {
        logger.error('Event pipeline failed', { error });
        return false;
    }
}
// ─── Internal Helpers ───────────────────────────────────────────────────────
// Worker defaults bypass extension processing only after rechecking that no hooks
// are registered. Only classification reads the source before packing.
function routeProcessed(event, activeScrubber, serialized, cachedPriority, priorPriority) {
    const logger = getLogger();
    // Step 12.5: Quota check before routing (and re-check shedding if priority changed)
    const priority = cachedPriority ?? loadShedder.classifyEvent(event);
    if (priorPriority !== undefined && priority !== priorPriority &&
        loadShedder.shouldShed(event, priority)) {
        logger.debug('Event shed by load shedder after reclassification', {
            eventType: event.type,
            eventId: event.eventId,
            priorPriority,
            priority,
        });
        return false;
    }
    if (!quotaController.shouldAdmit(priority)) {
        logger.debug('Event dropped — quota exhausted', {
            eventType: event.type,
            eventId: event.eventId,
        });
        return false;
    }
    // Step 13: Route to the unified transport owner
    // Never give the router the unsanitized input. Successful worker output
    // is already canonical and can enter the queue without a JSON round trip.
    if (serialized) {
        if (!activeScrubber)
            return false;
        event = receiveWorkerEvent(event, activeScrubber, serialized);
    }
    else if (activeScrubber) {
        rememberScrubbed(event, activeScrubber, client.resource ?? undefined, client.metadata);
    }
    const transportRouter = TransportRouter.getInstance();
    if (!transportRouter || !transportRouter.send(event)) {
        logger.warn('Event rejected by transport router', {
            eventType: event.type,
            eventId: event.eventId,
        });
        return false;
    }
    logger.debug('Event routed', {
        eventType: event.type,
        eventId: event.eventId,
    });
    sdkConsoleDebug('event routed', {
        eventType: event.type,
        eventId: event.eventId,
        metadata: event.metadata,
        traceId: 'traceId' in event ? event.traceId : undefined,
        spanId: 'spanId' in event ? event.spanId : undefined,
        requestId: 'requestId' in event ? event.requestId : undefined,
    });
    return true;
}
// Share only SDK-owned immutable scalar resources. Policy and project
// switches must invalidate both redaction and the merged deployment labels.
const providerCache = new WeakMap();
function providerLabels(labels, policy) {
    const cached = providerCache.get(labels);
    if (cached && cached.policy === policy && cached.revision === policy.policyRevision &&
        cached.base === client.resource)
        return cached.result;
    const result = mergedLabels(policy.scrubValue(labels), policy);
    providerCache.set(labels, { policy, revision: policy.policyRevision, base: client.resource, result });
    return result;
}
// One entry per active policy. Compare actual scalar labels rather than
// assuming that every span comes from the same resource/provider.
const labelCache = new WeakMap();
function mergedLabels(resource, policy) {
    const base = client.resource;
    if (!policy || !resource || typeof resource !== 'object') {
        return sanitizeResourceAttributes({ ...resource, ...base }, policy);
    }
    const input = resource;
    const keys = Object.keys(input);
    const cached = labelCache.get(policy);
    if (cached && cached.base === base && cached.revision === policy.policyRevision &&
        cached.keys.length === keys.length && keys.every((k, i) => cached.keys[i] === k && cached.input[k] === input[k])) {
        return cached.result;
    }
    const result = Object.freeze(sanitizeResourceAttributes({ ...input, ...base }, policy));
    if (keys.length <= 64 && keys.every(k => typeof input[k] === 'boolean' || typeof input[k] === 'number' ||
        (typeof input[k] === 'string' && input[k].length <= 1024))) {
        labelCache.set(policy, { revision: policy.policyRevision, base, keys, input: { ...input }, result });
    }
    return result;
}
function canDispatch() {
    return !client.options?.beforeSend && !client.plugins.length && !client.eventProcessors.length;
}
// Middleware normally adds a framework tag. Count bounded scalar tags in
// the small-span allowance without admitting arbitrary user context.
function isSimpleRequest(event) {
    const rec = event;
    let remaining = 2048;
    let fields = 0;
    // Small scalar payloads are cheaper to normalize and scrub locally than to
    // allocate a job and structured-clone the same object across the worker.
    for (const section of ['headers', 'query', 'body']) {
        const record = rec[section];
        if (record === undefined)
            continue;
        if (!record || typeof record !== 'object' || Array.isArray(record))
            return false;
        const prototype = Object.getPrototypeOf(record);
        if (prototype !== Object.prototype && prototype !== null)
            return false;
        for (const key in record) {
            if (!Object.hasOwn(record, key))
                continue;
            const value = record[key];
            if (++fields > 16)
                return false;
            if (typeof value === 'string')
                remaining -= key.length + value.length;
            else if (typeof value === 'number' || typeof value === 'boolean' || value === null)
                remaining -= key.length + 8;
            else
                return false;
            if (remaining < 0)
                return false;
        }
    }
    return true;
}
function smallSpanScope(event) {
    if ('user' in event)
        return false;
    if (!('tags' in event) || !event.tags)
        return true;
    const tags = event.tags;
    let remaining = 512;
    for (const key in tags) {
        const value = tags[key];
        if (typeof value !== 'string')
            return false;
        remaining -= key.length + value.length;
        if (remaining < 0)
            return false;
    }
    return true;
}
// Only the aggregator creates this tree. Limit the synchronous inspection
// and keep complex, externally referenced values on the snapshot path.
function boundedTrace(root) {
    const stack = [root];
    let count = 0;
    while (stack.length) {
        const node = stack.pop();
        if (!node || ++count > 8 || !Array.isArray(node.children) || node.children.length > 8 ||
            !Array.isArray(node.events) || node.events.length || !Array.isArray(node.links) ||
            node.links.length || !boundedSpan(node))
            return false;
        stack.push(...node.children);
    }
    return true;
}
function fitsCurrentLimits(attrs, engine) {
    const packed = getValidatedSpanAttributes(attrs);
    if (packed === undefined)
        return false;
    const longest = packed & SPAN_ATTR_LONGEST_MASK;
    const count = (packed - longest) / SPAN_ATTR_COUNT_SHIFT;
    return engine.fitsSpanAttributes(count, longest);
}
function boundedSpan(span, owned = false) {
    const attrs = span.attributes;
    if (typeof span.name !== 'string' || span.name.length > 256 ||
        (span.statusMessage !== undefined && (typeof span.statusMessage !== 'string' || span.statusMessage.length > 8192)))
        return false;
    if (!attrs || Object.getPrototypeOf(attrs) !== null)
        return false;
    if (isValidatedSpanAttributes(attrs))
        return true;
    let size = 0;
    let longest = 0;
    let count = 0;
    for (const key in attrs) {
        const value = attrs[key];
        if (++count > 100 || (typeof value !== 'number' && typeof value !== 'string' && typeof value !== 'boolean'))
            return false;
        size += key.length + (typeof value === 'string' ? value.length : 8);
        if (typeof value === 'string' && value.length > longest)
            longest = value.length;
        if (size > 8192)
            return false;
    }
    if (owned)
        rememberSpanAttributes(attrs, count, longest);
    return true;
}
function ensureBaseFields(raw, assignedEventId) {
    const { __lynktraceInternal: _lynkInternal, __pulseInternal: _internal, ...payload } = raw;
    const eventId = assignedEventId
        ?? ((payload.eventId && typeof payload.eventId === 'string') ? payload.eventId : generateId());
    const timestamp = ('timestamp' in payload && typeof payload.timestamp === 'number')
        ? payload.timestamp
        : epochMs();
    return { ...payload, eventId, timestamp };
}
function boundedCorrelationId(value) {
    return typeof value === 'string' && value.length > 0
        ? value.slice(0, 256)
        : undefined;
}
function isInternalTelemetryEvent(raw) {
    const rec = raw;
    return rec['__lynktraceInternal'] === true || rec['__pulseInternal'] === true;
}
function isEntitled(event) {
    switch (event.type) {
        case 'log': return EntitlementGate.isAllowed('logging');
        case 'cron_checkin': return EntitlementGate.isAllowed('crons');
        default: return true;
    }
}
function isSampled(event, bypassSpanSampling = false) {
    const sampling = SamplingEngine.getInstance();
    if (!sampling)
        return true;
    switch (event.type) {
        case 'request': {
            const sampleKey = event.traceId && event.traceId !== '00000000000000000000000000000000'
                ? event.traceId
                : event.requestId;
            return sampling.shouldSampleRequest(sampleKey, event.route ?? event.url).sampled;
        }
        case 'error':
            // Fatal crashes must NEVER be dropped by sampling
            if (event.severity === 'fatal' || event.mechanism === 'uncaughtException') {
                return true;
            }
            return sampling.shouldSampleError(event.eventId ?? event.fingerprint ?? event.message).sampled;
        case 'message':
            return sampling.shouldSampleMessage(event.eventId ?? event.message).sampled;
        case 'metric':
            return sampling.shouldSampleMetric(event.eventId ?? `${event.metricName}:${serializeMetricTags(event.tags)}`).sampled;
        case 'log':
            return sampling.shouldSampleLog(event.eventId ?? `${event.level}:${event.message}`).sampled;
        case 'span':
            if (bypassSpanSampling)
                return true;
            return sampling.shouldSampleSpan(`${event.traceId}:${event.spanId}`, routeFromAttributes(event.attributes)).sampled;
        case 'trace':
            if (bypassSpanSampling)
                return true;
            return sampling.shouldSampleTrace(event.traceId, event.rootSpan.attributes ? routeFromAttributes(event.rootSpan.attributes) : undefined).sampled;
        case 'cron_checkin':
            return sampling.shouldSampleCron(event.eventId ?? event.monitorSlug).sampled;
        default: {
            const legacyEvent = event;
            return sampling.shouldSampleEvent(typeof legacyEvent['eventId'] === 'string' ? legacyEvent['eventId'] : 'unknown-event').sampled;
        }
    }
}
function serializeMetricTags(tags) {
    if (!tags || Object.keys(tags).length === 0)
        return '';
    return Object.entries(tags)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, value]) => `${key}=${value}`)
        .join('&');
}
function routeFromAttributes(attributes) {
    if (!attributes)
        return undefined;
    for (const key of ['http.route', 'http.target', 'http.url', 'url.full', 'url.path']) {
        const value = attributes[key];
        if (typeof value === 'string' && value)
            return value;
    }
    return undefined;
}
function isFeatureEnabled(event, config) {
    const features = config.features;
    const killed = config.killswitches;
    switch (event.type) {
        case 'error':
            return features.errors && !killed.disableErrors;
        case 'request':
            return features.requestCapture && !killed.disableTracing;
        case 'message':
            return !killed.disableSDK;
        case 'metric':
            return features.metrics && !killed.disableMetrics;
        case 'span':
        case 'trace':
            return features.tracing && !killed.disableTracing;
        case 'log':
            return features.logging && !killed.disableLogs;
        case 'cron_checkin':
            return features.crons;
        default:
            return !killed.disableSDK;
    }
}
function enrichFromContext(event) {
    const ctx = getRequestContext();
    const traceId = 'traceId' in event && event.traceId ? undefined : getTraceId();
    const spanId = 'spanId' in event && event.spanId ? undefined : getSpanId();
    // All callers pass the pipeline's fresh top-level snapshot. Mutating that
    // private copy avoids another full event spread for every request and span.
    const enrichment = event;
    if (traceId && !('traceId' in event && event.traceId)) {
        enrichment['traceId'] = traceId;
    }
    if (spanId && !('spanId' in event && event.spanId)) {
        enrichment['spanId'] = spanId;
    }
    if (ctx?.requestId && event.type !== 'request') {
        enrichment['requestId'] = ctx.requestId;
    }
    // Attach breadcrumbs to error and message events
    if ((event.type === 'error' || event.type === 'message') && !event.breadcrumbs) {
        const crumbs = ctx?.breadcrumbs.toArray() ?? [];
        if (crumbs.length > 0) {
            enrichment['breadcrumbs'] = crumbs;
        }
    }
    try {
        const existingSessionId = boundedCorrelationId(enrichment['sessionId']) ?? boundedCorrelationId(ctx?.sessionId);
        if (existingSessionId && !enrichment['sessionId']) {
            enrichment['sessionId'] = existingSessionId;
        }
        const sessionMgr = peekSessionManager();
        if (sessionMgr) {
            if (!enrichment['sessionId']) {
                enrichment['sessionId'] = sessionMgr.getSession().id;
            }
            if (event.type === 'error') {
                sessionMgr.recordError();
            }
            else {
                sessionMgr.recordActivity();
            }
        }
    }
    catch {
        // Session tracking is best-effort
    }
    return event;
}
function extractTenantId(event) {
    const record = event;
    const value = record['tenantId']
        ?? record['context']?.['tenantId']
        ?? record['tags']?.['tenantId']
        ?? getRequestContext()?.extra?.['tenantId'];
    return typeof value === 'string' && value.trim() ? value : undefined;
}
function isHighPriority(event) {
    const type = event.type;
    return type === 'error' || type === 'span';
}
async function withTimeout(promise, timeoutMs, message) {
    let timer;
    try {
        return await Promise.race([
            promise,
            new Promise((_, reject) => {
                timer = setTimeout(() => reject(new AsyncWorkTimeoutError(message)), timeoutMs);
                timer.unref?.();
            }),
        ]);
    }
    finally {
        if (timer)
            clearTimeout(timer);
    }
}
