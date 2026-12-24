/**
 * Enterprise Metrics Registry — OTel-native compatibility wrapper.
 *
 * ALL metric aggregation is delegated to the OTel MeterProvider:
 * - Histograms: OTel ExponentialHistogram (O(1) per record)
 * - Counters: OTel Counter
 * - Gauges: OTel Gauge
 * - UpDownCounters: OTel UpDownCounter
 *
 * NO custom percentile computation. Backend computes from raw histogram buckets.
 * This eliminates the previous architecture's 95% p99 error caused by
 * sort-based percentile calculation on small sample windows.
 *
 * Provides:
 * - Same public API as v2 (backward compatible)
 * - Cardinality protection via CardinalityGovernor
 * - Memory-safe bounded instrument count
 * - Auto-flush lifecycle management
 *
 * Architecture:
 *   MetricsRegistry → OtelMetricsManager → MeterProvider → ExponentialHistogramAggregation → LynkTraceMetricReader → EventPipeline
 */
import { getLogger } from '../utils/logger.js';
import { cardinalityGovernor } from '../utils/cardinality-governor.js';
import { client } from '../core/client.js';
import { processEvent } from '../core/event-pipeline.js';
let otelMetricsAdapter = null;
/** Register the OTel metrics backend (kept decoupled so light mode avoids @opentelemetry/sdk-metrics). */
export function registerOtelMetricsAdapter(adapter) {
    otelMetricsAdapter = adapter;
}
// ─── Metrics Registry (OTel-native wrapper) ─────────────────────────────────
class MetricsRegistry {
    maxMetrics;
    defaultMaxCardinality;
    initialized = false;
    totalFlushed = 0;
    totalRecorded = 0;
    totalDropped = 0;
    registeredMetrics = new Set();
    constructor(options = {}) {
        this.maxMetrics = options.maxMetrics ?? 500;
        this.defaultMaxCardinality = options.defaultMaxCardinality ?? 1000;
    }
    start() {
        if (this.initialized)
            return;
        this.initialized = true;
    }
    stop() {
        this.initialized = false;
    }
    /**
     * Record a histogram value.
     * Delegates to OTel ExponentialHistogram — O(1) per record.
     * Backend computes percentiles from raw bucket data.
     */
    recordHistogram(name, value, options = {}) {
        if (!this.initialized)
            return;
        if (!this.canRegisterMetric(name)) {
            this.totalDropped++;
            return;
        }
        const labels = options.labels ?? {};
        const sanitized = cardinalityGovernor.sanitizeAttributes(name, labels);
        const seriesKey = serializeLabels(sanitized);
        if (!cardinalityGovernor.canRecordSeries(name, seriesKey)) {
            this.totalDropped++;
            return;
        }
        if (otelMetricsAdapter?.isInitialized()) {
            otelMetricsAdapter.recordHistogram(name, value, sanitized, options.unit);
            this.totalRecorded++;
        }
        else if (client.options?.mode === 'light') {
            this.emitSample(name, value, 'histogram', sanitized, options);
        }
        else {
            getLogger().debug('Histogram recorded but OTel metrics not initialized', { name });
        }
    }
    incrementCounter(name, value = 1, options = {}) {
        if (!this.initialized)
            return;
        if (!this.canRegisterMetric(name)) {
            this.totalDropped++;
            return;
        }
        const labels = options.labels ?? {};
        const sanitized = cardinalityGovernor.sanitizeAttributes(name, labels);
        const seriesKey = serializeLabels(sanitized);
        if (!cardinalityGovernor.canRecordSeries(name, seriesKey)) {
            this.totalDropped++;
            return;
        }
        if (otelMetricsAdapter?.isInitialized()) {
            otelMetricsAdapter.incrementCounter(name, value, sanitized, options.unit);
            this.totalRecorded++;
        }
        else if (client.options?.mode === 'light') {
            this.emitSample(name, value, 'counter', sanitized, options, true);
        }
    }
    addUpDownCounter(name, value, options = {}) {
        if (!this.initialized)
            return;
        if (!this.canRegisterMetric(name)) {
            this.totalDropped++;
            return;
        }
        const labels = options.labels ?? {};
        const sanitized = cardinalityGovernor.sanitizeAttributes(name, labels);
        const seriesKey = serializeLabels(sanitized);
        if (!cardinalityGovernor.canRecordSeries(name, seriesKey)) {
            this.totalDropped++;
            return;
        }
        if (otelMetricsAdapter?.isInitialized()) {
            otelMetricsAdapter.addUpDownCounter(name, value, sanitized, options.unit);
            this.totalRecorded++;
        }
        else if (client.options?.mode === 'light') {
            this.emitSample(name, value, 'counter', sanitized, options, false);
        }
    }
    setGauge(name, value, options = {}) {
        if (!this.initialized)
            return;
        if (!this.canRegisterMetric(name)) {
            this.totalDropped++;
            return;
        }
        const labels = options.labels ?? {};
        const sanitized = cardinalityGovernor.sanitizeAttributes(name, labels);
        const seriesKey = serializeLabels(sanitized);
        if (!cardinalityGovernor.canRecordSeries(name, seriesKey)) {
            this.totalDropped++;
            return;
        }
        if (otelMetricsAdapter?.isInitialized()) {
            otelMetricsAdapter.setGauge(name, value, sanitized, options.unit);
            this.totalRecorded++;
        }
        else if (client.options?.mode === 'light') {
            this.emitSample(name, value, 'gauge', sanitized, options);
        }
    }
    emitSample(name, value, type, tags, options, isMonotonic) {
        if (!Number.isFinite(value) || (isMonotonic && value < 0))
            return;
        const accepted = processEvent({
            type: 'metric', metricName: name, metricType: type, value, tags,
            unit: options.unit, timestamp: options.timestamp ?? Date.now(),
            ...(type === 'counter' ? { temporality: 'delta', isMonotonic } : {}),
        });
        if (accepted)
            this.totalRecorded++;
        else
            this.totalDropped++;
    }
    /**
     * Flush pending metrics through the OTel reader → event pipeline.
     */
    async flush(internalTelemetry = false) {
        if (otelMetricsAdapter?.isInitialized()) {
            try {
                await otelMetricsAdapter.flush(internalTelemetry);
                this.totalFlushed++;
            }
            catch {
                // Best-effort: the next normal flush cycle will retry.
            }
        }
    }
    getStats() {
        const otelStats = otelMetricsAdapter?.getStats();
        return {
            initialized: this.initialized,
            registeredMetrics: this.registeredMetrics.size,
            totalFlushed: this.totalFlushed,
            totalRecorded: this.totalRecorded,
            totalDropped: this.totalDropped,
            cardinalityStats: cardinalityGovernor.getStats(),
            otelStats: otelStats?.initialized
                ? {
                    histogramCount: otelStats.histogramCount,
                    counterCount: otelStats.counterCount,
                    upDownCounterCount: otelStats.upDownCounterCount,
                    gaugeCount: otelStats.gaugeCount,
                }
                : undefined,
        };
    }
    reset() {
        this.registeredMetrics.clear();
        this.totalFlushed = 0;
        this.totalRecorded = 0;
        this.totalDropped = 0;
        cardinalityGovernor.reset();
    }
    // ─── Internal ───────────────────────────────────────────────────────────
    canRegisterMetric(name) {
        if (this.registeredMetrics.has(name))
            return true;
        if (this.registeredMetrics.size >= this.maxMetrics)
            return false;
        this.registeredMetrics.add(name);
        return true;
    }
}
// ─── Utilities ──────────────────────────────────────────────────────────────
/**
 * Serializes metric labels into a canonical key.
 * Fast, allocation-conscious implementation eliminating JSON.stringify,
 * localeCompare, and intermediate arrays on hot recording paths (SEC-06).
 */
export function serializeLabels(labels) {
    if (!labels)
        return '';
    const keys = Object.keys(labels);
    const len = keys.length;
    if (len === 0)
        return '';
    if (len === 1) {
        const k0 = keys[0];
        return `${k0}=${labels[k0] ?? ''}`;
    }
    if (len === 2) {
        const k0 = keys[0];
        const k1 = keys[1];
        if (k0 < k1) {
            return `${k0}=${labels[k0] ?? ''},${k1}=${labels[k1] ?? ''}`;
        }
        return `${k1}=${labels[k1] ?? ''},${k0}=${labels[k0] ?? ''}`;
    }
    if (len === 3) {
        let k0 = keys[0], k1 = keys[1], k2 = keys[2];
        if (k0 > k1) {
            const t = k0;
            k0 = k1;
            k1 = t;
        }
        if (k1 > k2) {
            const t = k1;
            k1 = k2;
            k2 = t;
        }
        if (k0 > k1) {
            const t = k0;
            k0 = k1;
            k1 = t;
        }
        return `${k0}=${labels[k0] ?? ''},${k1}=${labels[k1] ?? ''},${k2}=${labels[k2] ?? ''}`;
    }
    if (len === 4) {
        let k0 = keys[0], k1 = keys[1], k2 = keys[2], k3 = keys[3];
        if (k0 > k1) {
            const t = k0;
            k0 = k1;
            k1 = t;
        }
        if (k2 > k3) {
            const t = k2;
            k2 = k3;
            k3 = t;
        }
        if (k0 > k2) {
            const t = k0;
            k0 = k2;
            k2 = t;
        }
        if (k1 > k3) {
            const t = k1;
            k1 = k3;
            k3 = t;
        }
        if (k1 > k2) {
            const t = k1;
            k1 = k2;
            k2 = t;
        }
        return `${k0}=${labels[k0] ?? ''},${k1}=${labels[k1] ?? ''},${k2}=${labels[k2] ?? ''},${k3}=${labels[k3] ?? ''}`;
    }
    keys.sort();
    let result = '';
    for (let i = 0; i < len; i++) {
        if (i > 0)
            result += ',';
        const key = keys[i];
        result += key + '=' + (labels[key] ?? '');
    }
    return result;
}
// ─── Singleton ──────────────────────────────────────────────────────────────
export const metricsRegistry = new MetricsRegistry();
export { MetricsRegistry };
