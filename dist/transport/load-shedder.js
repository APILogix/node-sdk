/**
 * Adaptive Load Shedder & Correlation Group Admission Controller.
 *
 * Requirements:
 * 1. Priority-aware admission: P0 (never drop), P1 (errors + correlated context), P2 (requests/spans), P3 (low-value).
 * 2. Correlation-Group Admission: Makes admission decisions at the correlation-group level (traceId/requestId).
 *    Never produces orphan errors or broken traces (request without spans, span without parent).
 * 3. 5-State Pressure Integration: HEALTHY, ELEVATED, PRESSURED, CRITICAL, RECOVERING.
 * 4. Deterministic Group-Level Sampling: If sampling is applied under pressure, all events in a trace/request
 *    share the same group hash and survive or shed as a unified diagnostic unit.
 * 5. Degradation Metadata: Explicitly tags degraded telemetry so backend/UI distinguishes intentional shedding.
 * 6. Operational Metrics: Exposes full counters for admissions, shedding, priority drops, and group decisions.
 */
import { adaptivePressure } from '../utils/adaptive-pressure.js';
import { getLogger } from '../utils/logger.js';
export const CRITICAL_P2_GROUP_KEEP_RATE = 0.10;
export const PRESSURED_INFO_LOG_KEEP_RATE = 0.25;
export const CRITICAL_INFO_LOG_KEEP_RATE = 0.05;
export const MAX_PRESSURE_METRIC_SERIES = 1_000;
export const DEFAULT_PRESSURE_METRIC_FLUSH_INTERVAL_MS = 10_000;
/**
 * Bounded-memory aggregator for counters, histograms, and gauges under pressure.
 * - Counters add (value += delta)
 * - Histograms merge (count, sum, min, max)
 * - Gauges keep the latest value
 * Flushes at a fixed interval in EVERY pressure state and on shutdown.
 * Excess distinct series beyond maxSeries are counted in droppedSeries.
 */
export class PressureMetricAggregator {
    maxSeries;
    series = new Map();
    timer = null;
    flushCallback = null;
    droppedSeries = 0;
    constructor(maxSeries = MAX_PRESSURE_METRIC_SERIES) {
        this.maxSeries = maxSeries;
    }
    makeKey(name, tags) {
        const keys = Object.keys(tags).sort();
        let key = name;
        for (const k of keys)
            key += `\0${k}=${tags[k]}`;
        return key;
    }
    recordCounter(name, value, tags = {}, timestamp = Date.now(), unit) {
        const key = `c\0${this.makeKey(name, tags)}`;
        const existing = this.series.get(key);
        if (existing && existing.kind === 'counter') {
            existing.value += value;
            existing.count++;
            existing.lastTimestamp = timestamp;
            return true;
        }
        if (this.series.size >= this.maxSeries) {
            this.droppedSeries++;
            return false;
        }
        this.series.set(key, { kind: 'counter', name, tags: { ...tags }, ...(unit ? { unit } : {}), value, count: 1, lastTimestamp: timestamp });
        return true;
    }
    recordHistogram(name, value, tags = {}, timestamp = Date.now(), unit, count = 1, sum = value, min = value, max = value) {
        const key = `h\0${this.makeKey(name, tags)}`;
        const existing = this.series.get(key);
        if (existing && existing.kind === 'histogram') {
            existing.count += count;
            existing.sum += sum;
            if (min < existing.min)
                existing.min = min;
            if (max > existing.max)
                existing.max = max;
            existing.lastTimestamp = timestamp;
            return true;
        }
        if (this.series.size >= this.maxSeries) {
            this.droppedSeries++;
            return false;
        }
        this.series.set(key, {
            kind: 'histogram', name, tags: { ...tags }, ...(unit ? { unit } : {}), count, sum, min, max, lastTimestamp: timestamp,
        });
        return true;
    }
    recordGauge(name, value, tags = {}, timestamp = Date.now(), unit) {
        const key = `g\0${this.makeKey(name, tags)}`;
        const existing = this.series.get(key);
        if (existing && existing.kind === 'gauge') {
            existing.value = value;
            existing.lastTimestamp = timestamp;
            return true;
        }
        if (this.series.size >= this.maxSeries) {
            this.droppedSeries++;
            return false;
        }
        this.series.set(key, { kind: 'gauge', name, tags: { ...tags }, ...(unit ? { unit } : {}), value, lastTimestamp: timestamp });
        return true;
    }
    /** Start fixed-interval flushing (runs in EVERY pressure state). */
    start(flushCallback, intervalMs = DEFAULT_PRESSURE_METRIC_FLUSH_INTERVAL_MS) {
        this.stop();
        this.flushCallback = flushCallback;
        this.timer = setInterval(() => {
            try {
                this.flushNow();
            }
            catch { }
        }, intervalMs);
        if (typeof this.timer.unref === 'function')
            this.timer.unref();
    }
    /** Flush all currently buffered aggregated metrics immediately. */
    flushNow() {
        if (this.series.size === 0 || !this.flushCallback)
            return 0;
        const drained = this.drain();
        if (drained.length > 0)
            this.flushCallback(drained);
        return drained.length;
    }
    stop() {
        if (this.timer) {
            clearInterval(this.timer);
            this.timer = null;
        }
    }
    get size() {
        return this.series.size;
    }
    drain() {
        const out = [...this.series.values()];
        this.series.clear();
        return out;
    }
    clear() {
        this.series.clear();
        this.droppedSeries = 0;
    }
}
export const pressureMetricAggregator = new PressureMetricAggregator();
/** Convert drained aggregated metrics into wire-ready MetricEvent records. */
export function toAggregatedMetricEvents(drained, generateId, metadata) {
    return drained.map(entry => {
        const base = {
            type: 'metric',
            eventId: generateId(),
            metricName: entry.name,
            metricType: entry.kind,
            timestamp: entry.lastTimestamp,
            tags: entry.tags,
            ...(entry.unit ? { unit: entry.unit } : {}),
            ...(metadata ? { metadata } : {}),
            telemetry_degraded: true,
            sampling_reason: 'pressure_aggregated',
        };
        if (entry.kind === 'counter') {
            base['value'] = entry.value;
            base['count'] = entry.count;
        }
        else if (entry.kind === 'histogram') {
            base['value'] = entry.count > 0 ? entry.sum / entry.count : 0;
            base['count'] = entry.count;
            base['sum'] = entry.sum;
            base['min'] = entry.min;
            base['max'] = entry.max;
        }
        else {
            base['value'] = entry.value;
        }
        return base;
    });
}
/**
 * Bounded tracker for Correlation Groups (tracks error/diagnostic promotion).
 */
export class CorrelationGroupTracker {
    maxGroups = 5_000;
    errorGroups = new Map();
    markError(groupKey, isFatal = false) {
        if (!groupKey)
            return;
        const existing = this.errorGroups.get(groupKey);
        if (existing) {
            this.errorGroups.delete(groupKey); // Refresh Map insertion order for LRU
        }
        this.errorGroups.set(groupKey, {
            timestamp: Date.now(),
            fatal: Boolean(existing?.fatal || isFatal),
        });
        if (this.errorGroups.size > this.maxGroups) {
            // Evict oldest 500 entries
            const iterator = this.errorGroups.keys();
            for (let i = 0; i < 500; i++) {
                const next = iterator.next();
                if (next.done)
                    break;
                this.errorGroups.delete(next.value);
            }
        }
    }
    hasError(groupKey) {
        if (!groupKey)
            return false;
        const entry = this.errorGroups.get(groupKey);
        if (!entry)
            return false;
        // Retain error promotion for 5 minutes
        if (Date.now() - entry.timestamp > 300_000) {
            this.errorGroups.delete(groupKey);
            return false;
        }
        return true;
    }
    isFatal(groupKey) {
        if (!groupKey)
            return false;
        const entry = this.errorGroups.get(groupKey);
        return Boolean(entry?.fatal);
    }
    clear() {
        this.errorGroups.clear();
    }
}
export class LoadShedder {
    getPressureState;
    droppedCounts = {
        p0_critical: 0,
        p1_error: 0,
        p2_request: 0,
        p3_low: 0,
    };
    admittedCounts = {
        p0_critical: 0,
        p1_error: 0,
        p2_request: 0,
        p3_low: 0,
    };
    droppedByType = {};
    appliedLogSampleRate = 1;
    totalShed = 0;
    totalAdmitted = 0;
    lastWarningAt = -Infinity;
    groupsAdmitted = 0;
    groupsShed = 0;
    seenGroups = new Map();
    groupTracker = new CorrelationGroupTracker();
    pruneSeenGroups() {
        if (this.seenGroups.size > 5_000) {
            const iter = this.seenGroups.keys();
            for (let i = 0; i < 500; i++) {
                const next = iter.next();
                if (next.done)
                    break;
                this.seenGroups.delete(next.value);
            }
        }
    }
    constructor(getPressureState = () => adaptivePressure.getState()) {
        this.getPressureState = getPressureState;
    }
    /**
     * Extract or resolve the stable correlation group key for an event.
     * Priority: traceId > requestId > eventId.
     */
    resolveCorrelationKey(event) {
        const traceId = event['traceId'];
        if (typeof traceId === 'string' && traceId.trim())
            return traceId.trim();
        const requestId = event['requestId'];
        if (typeof requestId === 'string' && requestId.trim())
            return requestId.trim();
        const spanContext = event['spanContext'];
        if (typeof spanContext?.traceId === 'string' && spanContext.traceId.trim()) {
            return spanContext.traceId.trim();
        }
        const eventId = event['eventId'];
        if (typeof eventId === 'string' && eventId.trim())
            return eventId.trim();
        return '';
    }
    /**
     * Classify an event into an enterprise telemetry priority tier.
     */
    classifyEvent(event) {
        const type = event['type'];
        const mechanism = event['mechanism'];
        const severity = event['severity'];
        const level = event['level'];
        const groupKey = this.resolveCorrelationKey(event);
        // P0: Uncaught / Fatal exceptions, process crashes, fatal logs
        if (type === 'error') {
            const mechanismType = typeof mechanism === 'object' && mechanism !== null
                ? mechanism['type']
                : typeof mechanism === 'string' ? mechanism : undefined;
            if (severity === 'fatal' ||
                mechanismType === 'uncaughtException' ||
                mechanismType === 'unhandledRejection' ||
                mechanismType === 'onunhandledrejection' ||
                mechanismType === 'onerror') {
                if (groupKey)
                    this.groupTracker.markError(groupKey, true);
                return 'p0_critical';
            }
            if (groupKey)
                this.groupTracker.markError(groupKey, false);
            return 'p1_error';
        }
        if (type === 'log') {
            if (level === 'fatal')
                return 'p0_critical';
            if (level === 'error') {
                if (groupKey)
                    this.groupTracker.markError(groupKey, false);
                return 'p1_error';
            }
        }
        // Cron check-ins of every status are never dropped by load shedding.
        if (type === 'cron_checkin') {
            return 'p1_error';
        }
        // If this event belongs to a correlation group with an active error/crash,
        // promote requests and spans to P1 so the diagnostic context is preserved!
        if (groupKey && this.groupTracker.hasError(groupKey)) {
            if (type === 'request' || type === 'span' || type === 'trace') {
                return 'p1_error';
            }
        }
        // P2: Normal HTTP requests, distributed traces, and spans
        if (type === 'request' || type === 'span' || type === 'trace') {
            return 'p2_request';
        }
        // P3: Low-value diagnostic telemetry (messages, metrics, breadcrumbs, logs)
        return 'p3_low';
    }
    /**
     * Fast pre-allocation bailout for finished spans under CRITICAL pressure.
     * Avoids running `spanToEvent()`, `generateId()`, and `postMessage()` for
     * non-error spans belonging to traces outside the deterministic keep sample.
     * Returns true if the span should be dropped immediately.
     */
    shouldShedEarlySpan(traceId, isErrorSpan = false) {
        if (isErrorSpan) {
            if (traceId)
                this.groupTracker.markError(traceId, false);
            return false;
        }
        const state = normalizePressureState(this.getPressureState());
        if (state !== 'CRITICAL')
            return false;
        if (traceId && this.groupTracker.hasError(traceId))
            return false;
        if (traceId && shouldKeepDeterministicGroupSample(traceId, CRITICAL_P2_GROUP_KEEP_RATE)) {
            return false;
        }
        this.droppedCounts.p2_request++;
        this.totalShed++;
        if (traceId && !this.seenGroups.has(traceId)) {
            this.seenGroups.set(traceId, false);
            this.groupsShed++;
            this.pruneSeenGroups();
        }
        this.logShed('p2_request', state);
        return true;
    }
    /** Resolve the correlation ID only when a completed request can be shed. */
    shouldShedCompletedRequest(statusCode, resolveGroup) {
        if (normalizePressureState(this.getPressureState()) !== 'CRITICAL')
            return false;
        return this.shouldShedEarlySpan(resolveGroup(), statusCode >= 400);
    }
    /**
     * Determine if an event should be shed based on current system pressure
     * and correlation group semantics.
     * Returns true if the event should be DROPPED.
     */
    shouldShed(event, priorityOverride) {
        const priority = priorityOverride ?? this.classifyEvent(event);
        const rawState = this.getPressureState();
        const state = normalizePressureState(rawState);
        const groupKey = this.resolveCorrelationKey(event);
        const eventType = typeof event['type'] === 'string' ? event['type'] : 'unknown';
        const eventId = typeof event['eventId'] === 'string' && event['eventId'].trim()
            ? event['eventId'].trim()
            : '';
        let shed = false;
        let appliedSampleRate;
        // Metrics are never sampled or dropped by LoadShedder (aggregated under pressure
        // with bounded memory; hard queue/memory limits in TransportEventQueue still apply).
        if (eventType === 'metric' || eventType === 'cron_checkin') {
            shed = false;
        }
        else
            switch (state) {
                case 'HEALTHY':
                    shed = false;
                    break;
                case 'ELEVATED':
                    // Warning state — shed nothing to preserve full fidelity
                    shed = false;
                    break;
                case 'PRESSURED':
                    if (priority === 'p3_low' && eventType === 'log') {
                        appliedSampleRate = PRESSURED_INFO_LOG_KEEP_RATE;
                        shed = !shouldKeepDeterministicGroupSample(eventId || groupKey || stableFallbackKey(event), appliedSampleRate);
                    }
                    else {
                        // Shed other low-priority telemetry (P3); preserve all P0, P1, and correlated P2 groups
                        shed = priority === 'p3_low';
                    }
                    break;
                case 'CRITICAL':
                    // In CRITICAL pressure, protect the application:
                    // 1. P0 (fatal/crash) NEVER dropped.
                    // 2. P1 (errors, cron check-ins + correlated trace context) ALWAYS preserved.
                    // 3. Metrics NEVER sampled (aggregated with bounded memory).
                    // 4. Info/lower logs deterministically sampled by eventId at CRITICAL_INFO_LOG_KEEP_RATE.
                    // 5. Other P3 (messages/breadcrumbs) shed.
                    // 6. P2 (non-error requests/spans) keeps a deterministic group-level sample.
                    if (priority === 'p0_critical' || priority === 'p1_error') {
                        shed = false;
                    }
                    else if (priority === 'p3_low' && eventType === 'log') {
                        appliedSampleRate = CRITICAL_INFO_LOG_KEEP_RATE;
                        shed = !shouldKeepDeterministicGroupSample(eventId || groupKey || stableFallbackKey(event), appliedSampleRate);
                    }
                    else if (priority === 'p3_low') {
                        shed = true;
                    }
                    else if (priority === 'p2_request') {
                        const sampleKey = groupKey || stableFallbackKey(event);
                        const keepGroup = shouldKeepDeterministicGroupSample(sampleKey, CRITICAL_P2_GROUP_KEEP_RATE);
                        shed = !keepGroup;
                    }
                    break;
                case 'RECOVERING':
                    if (priority === 'p3_low' && eventType === 'log') {
                        appliedSampleRate = PRESSURED_INFO_LOG_KEEP_RATE;
                        shed = !shouldKeepDeterministicGroupSample(eventId || groupKey || stableFallbackKey(event), appliedSampleRate);
                    }
                    else {
                        // In RECOVERING state, shed other low-priority (P3) to prevent backlog storm,
                        // but preserve P0, P1, P2.
                        shed = priority === 'p3_low';
                    }
                    break;
            }
        if (appliedSampleRate !== undefined) {
            this.appliedLogSampleRate = appliedSampleRate;
        }
        else if (state === 'HEALTHY' || state === 'ELEVATED') {
            this.appliedLogSampleRate = 1;
        }
        if (shed) {
            this.droppedCounts[priority]++;
            this.droppedByType[eventType] = (this.droppedByType[eventType] ?? 0) + 1;
            this.totalShed++;
            if (groupKey && !this.seenGroups.has(groupKey)) {
                this.seenGroups.set(groupKey, false);
                this.groupsShed++;
                this.pruneSeenGroups();
            }
            this.logShed(priority, state);
        }
        else {
            this.admittedCounts[priority]++;
            this.totalAdmitted++;
            if (groupKey && !this.seenGroups.has(groupKey)) {
                this.seenGroups.set(groupKey, true);
                this.groupsAdmitted++;
                this.pruneSeenGroups();
            }
            // Tag event with degradation metadata if operating under pressure
            if ((state === 'CRITICAL' || state === 'PRESSURED' || state === 'RECOVERING') && Object.isExtensible(event)) {
                event['telemetry_degraded'] = true;
                event['pressure_level'] = state;
                if (appliedSampleRate !== undefined) {
                    event['sampling_reason'] = 'pressure_log_sampled';
                    event['sampling_rate'] = appliedSampleRate;
                }
                else if (priority === 'p2_request' && state === 'CRITICAL') {
                    event['sampling_reason'] = 'pressure_group_sampled';
                }
            }
        }
        return shed;
    }
    getPressureLevel() {
        return adaptivePressure.getLevel();
    }
    logShed(priority, state) {
        const now = Date.now();
        if (now - this.lastWarningAt < 60_000)
            return;
        this.lastWarningAt = now;
        const affected = priority === 'p3_low'
            ? 'info logs are being sampled'
            : 'non-error spans/requests are being sampled';
        getLogger().warn(`High load detected — ${affected} (errors and cron jobs are kept). Reduce app load or check memory/CPU if this continues.`);
        getLogger().debug('Load shedder active', {
            priority, pressureLevel: this.getPressureLevel(), pressureState: state, totalShed: this.totalShed,
        });
    }
    getStats() {
        return {
            droppedByPriority: { ...this.droppedCounts },
            admittedByPriority: { ...this.admittedCounts },
            droppedByType: { ...this.droppedByType },
            currentLevel: this.getPressureLevel(),
            currentState: normalizePressureState(this.getPressureState()),
            appliedLogSampleRate: this.appliedLogSampleRate,
            totalShed: this.totalShed,
            totalAdmitted: this.totalAdmitted,
            groupsAdmitted: this.groupsAdmitted,
            groupsShed: this.groupsShed,
        };
    }
    reset() {
        this.droppedCounts = {
            p0_critical: 0,
            p1_error: 0,
            p2_request: 0,
            p3_low: 0,
        };
        this.admittedCounts = {
            p0_critical: 0,
            p1_error: 0,
            p2_request: 0,
            p3_low: 0,
        };
        this.droppedByType = {};
        this.appliedLogSampleRate = 1;
        this.totalShed = 0;
        this.totalAdmitted = 0;
        this.lastWarningAt = -Infinity;
        this.groupsAdmitted = 0;
        this.groupsShed = 0;
        this.seenGroups.clear();
        this.groupTracker.clear();
    }
}
// ─── Singleton ──────────────────────────────────────────────────────────────
export const loadShedder = new LoadShedder();
// ─── Deterministic Correlation Group Hashing ────────────────────────────────
function shouldKeepDeterministicGroupSample(groupKey, rate) {
    if (rate >= 1)
        return true;
    if (rate <= 0)
        return false;
    return hashToUnitInterval(groupKey) < rate;
}
function stableFallbackKey(event) {
    const type = event['type'];
    const timestamp = event['timestamp'];
    return `${typeof type === 'string' ? type : 'unknown'}:${typeof timestamp === 'number' ? timestamp : Date.now()}`;
}
function hashToUnitInterval(value) {
    let hash = 0x811c9dc5;
    for (let index = 0; index < value.length; index++) {
        hash ^= value.charCodeAt(index);
        hash = Math.imul(hash, 0x01000193);
    }
    // fmix32 avalanche so sequential IDs sharing a prefix distribute evenly instead of clustering.
    hash ^= hash >>> 16;
    hash = Math.imul(hash, 0x85ebca6b);
    hash ^= hash >>> 13;
    hash = Math.imul(hash, 0xc2b2ae35);
    hash ^= hash >>> 16;
    return (hash >>> 0) / 0x100000000;
}
function normalizePressureState(raw) {
    if (raw === 'HEALTHY' || raw === 'normal' || raw === 'healthy')
        return 'HEALTHY';
    if (raw === 'ELEVATED' || raw === 'elevated')
        return 'ELEVATED';
    if (raw === 'PRESSURED' || raw === 'high' || raw === 'pressured')
        return 'PRESSURED';
    if (raw === 'CRITICAL' || raw === 'critical')
        return 'CRITICAL';
    if (raw === 'RECOVERING' || raw === 'recovering')
        return 'RECOVERING';
    return 'HEALTHY';
}
