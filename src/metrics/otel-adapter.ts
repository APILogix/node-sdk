/**
 * LynkTrace SDK OpenTelemetry Metrics Adapter — enterprise-grade histogram
 * aggregation using OTel SDK Metrics with exponential histograms.
 *
 * Provides:
 * - ExponentialHistogram for high-precision latency percentiles (p50/p75/p90/p95/p99)
 * - O(1) per record — no raw value storage, no sorting on flush
 * - Custom MetricReader that exports through the SDK event pipeline
 * - Metric Views for aggregation configuration and cardinality control
 * - Seamless integration with existing MetricsRegistry API
 *
 * Architecture:
 *   MeterProvider → ExponentialHistogramAggregation → PulseMetricReader → EventPipeline
 *
 * Why OTel for histograms:
 *   - Custom implementation stores ALL raw values and sorts O(n log n) on flush
 *   - OTel exponential histograms use O(1) bucket increments, mergeable, precise
 *   - Sub-microsecond recording overhead vs milliseconds for sort-based percentiles
 */

import { createRequire } from 'node:module'
import type { MeterProvider, MeterProviderOptions } from '@opentelemetry/sdk-metrics'
import { resourceFromAttributes } from '@opentelemetry/resources'
import {
  ATTR_SERVICE_NAME,
  ATTR_SERVICE_VERSION,
  ATTR_DEPLOYMENT_ENVIRONMENT_NAME,
} from '@opentelemetry/semantic-conventions'
import { metrics, context, type Meter, type Histogram, type Counter, type UpDownCounter, type Gauge } from '@opentelemetry/api'
import { suppressTracing } from '@opentelemetry/core'
import { runtimeModules } from '../core/runtime-modules.js'
import { registerOtelMetricsAdapter } from './registry.js'
import { getLogger } from '../utils/logger.js'
import type { LynkTraceMetricReader } from './pulse-metric-reader.js'
import { SDK_NAME, SDK_VERSION } from '../constants/version.js'
import type { ResourceAttributes } from '../utils/resource-detector.js'
import type { SDKInitOptions } from '../types/config.js'
import os from 'node:os'

const METER_PROVIDER_SYMBOL = Symbol.for('lynktrace.otel.meter-provider')
const METER_PROVIDER_SYMBOL_LEGACY = Symbol.for('pulse-sdk.otel.meter-provider')

interface GlobalWithMeterProvider {
  [METER_PROVIDER_SYMBOL]?: boolean
  [METER_PROVIDER_SYMBOL_LEGACY]?: boolean
}

// ─── Types ──────────────────────────────────────────────────────────────────

export interface OtelMetricsConfig {
  otlp?: SDKInitOptions['otlpMetrics']
  /** Flush interval in milliseconds. Default: 10000 (10s) */
  flushIntervalMs?: number
  /** Max bucket size for exponential histogram. Default: 160 */
  maxHistogramBuckets?: number
  /** Percentiles to compute on export. Default: [50, 75, 90, 95, 99] */
  percentiles?: number[]
  /** Cardinality limit per instrument. Default: 2000 */
  cardinalityLimit?: number
}

// ─── Otel Metrics Manager — singleton lifecycle ─────────────────────────────

class OtelMetricsManager {
  private provider: MeterProvider | null = null
  private meter: Meter | null = null
  private reader: LynkTraceMetricReader | null = null
  private initialized = false
  private flushTimer: ReturnType<typeof setInterval> | null = null
  private flushIntervalMs: number
  private histograms = new Map<string, Histogram>()
  private counters = new Map<string, Counter>()
  private upDownCounters = new Map<string, UpDownCounter>()
  private gauges = new Map<string, Gauge>()
  private ownsProvider = false
  private stopping: Promise<void> | null = null

  constructor(options: OtelMetricsConfig = {}) {
    this.flushIntervalMs = options.flushIntervalMs ?? 10000
  }

  /**
   * Initialize the OTel MeterProvider with exponential histogram aggregation.
   * Called during SDK init when `enableMetrics: true`.
   */
  init(config: { service: string; environment: string; release: string }, options: OtelMetricsConfig = {}, customResources?: ResourceAttributes): void {
    if (this.initialized) return

    const logger = getLogger()

    try {
      const globalState = globalThis as typeof globalThis & GlobalWithMeterProvider
      if (globalState[METER_PROVIDER_SYMBOL] || globalState[METER_PROVIDER_SYMBOL_LEGACY]) {
        this.meter = metrics.getMeter(SDK_NAME, SDK_VERSION)
        this.initialized = true
        this.ownsProvider = false
        logger.debug('OpenTelemetry meter provider already registered by APM telemetry; reusing global provider')
        return
      }

      // Neither a disabled metrics feature nor a borrowed provider needs the SDK reader.
      const load = createRequire(import.meta.url)
      const { MeterProvider, AggregationType, InstrumentType } =
        load('@opentelemetry/sdk-metrics') as typeof import('@opentelemetry/sdk-metrics')
      const { LynkTraceMetricReader } = load('./pulse-metric-reader.js') as typeof import('./pulse-metric-reader.js')
      const maxBuckets = options.maxHistogramBuckets ?? 160
      const percentiles = options.percentiles ?? [50, 75, 90, 95, 99]
      const cardinalityLimit = options.cardinalityLimit ?? 2000

      const resource = resourceFromAttributes({
        [ATTR_SERVICE_NAME]: config.service,
        [ATTR_SERVICE_VERSION]: config.release,
        [ATTR_DEPLOYMENT_ENVIRONMENT_NAME]: config.environment,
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

      const reader = options.otlp
        ? (load('./otlp-metric-reader.js') as typeof import('./otlp-metric-reader.js')).createOtlpMetricReader(options.otlp)
        : (this.reader = new LynkTraceMetricReader({ percentiles, omitResource: true }))

      const meterProviderOptions: MeterProviderOptions = {
        resource,
        readers: [reader],
        views: [
          { instrumentType: InstrumentType.HISTOGRAM, aggregationCardinalityLimit: cardinalityLimit,
            aggregation: { type: AggregationType.EXPONENTIAL_HISTOGRAM, options: { maxSize: maxBuckets } } },
          ...[InstrumentType.COUNTER, InstrumentType.UP_DOWN_COUNTER, InstrumentType.GAUGE,
            InstrumentType.OBSERVABLE_COUNTER, InstrumentType.OBSERVABLE_UP_DOWN_COUNTER,
            InstrumentType.OBSERVABLE_GAUGE].map(instrumentType => ({
              instrumentType, aggregationCardinalityLimit: cardinalityLimit,
            })),
        ],
      }

      this.provider = new MeterProvider(meterProviderOptions)

      this.meter = this.provider.getMeter(SDK_NAME, SDK_VERSION)

      metrics.setGlobalMeterProvider(this.provider)
      globalState[METER_PROVIDER_SYMBOL] = true
      globalState[METER_PROVIDER_SYMBOL_LEGACY] = true
      this.ownsProvider = true

      if (this.reader) this.flushTimer = setInterval(() => {
        context.with(suppressTracing(context.active()), () => {
          void this.flush()
        })
      }, this.flushIntervalMs)
      this.flushTimer?.unref()

      this.initialized = true

      logger.debug('OpenTelemetry metrics initialized', {
        service: config.service,
        environment: config.environment,
        maxHistogramBuckets: maxBuckets,
        percentiles,
        cardinalityLimit,
      })
    } catch (err) {
      logger.error('Failed to initialize OpenTelemetry metrics', { error: err })
    }
  }

  /**
   * Record a histogram value using OTel exponential histogram.
   * O(1) per record — no raw value storage, no sorting.
   */
  recordHistogram(name: string, value: number, labels: Record<string, string> = {}, unit?: string): void {
    if (!this.initialized || !this.meter) return

    try {
      let histogram = this.histograms.get(name)
      if (!histogram) {
        histogram = this.meter.createHistogram(name, {
          description: `Histogram for ${name}`,
          unit: unit || 'ms',
        })
        this.histograms.set(name, histogram)
      }
      histogram.record(value, labels)
    } catch (err) {
      getLogger().warn('Failed to record OTel histogram', { name, value, error: err })
    }
  }

  /**
   * Increment a counter using OTel.
   */
  incrementCounter(name: string, value: number, labels: Record<string, string> = {}, unit?: string): void {
    if (!this.initialized || !this.meter) return

    try {
      let counter = this.counters.get(name)
      if (!counter) {
        counter = this.meter.createCounter(name, {
          description: `Counter for ${name}`,
          unit: unit || '1',
        })
        this.counters.set(name, counter)
      }
      counter.add(value, labels)
    } catch (err) {
      getLogger().warn('Failed to record OTel counter', { name, value, error: err })
    }
  }

  /**
   * Record an up-down counter value using OTel.
   */
  addUpDownCounter(name: string, value: number, labels: Record<string, string> = {}, unit?: string): void {
    if (!this.initialized || !this.meter) return

    try {
      let upDownCounter = this.upDownCounters.get(name)
      if (!upDownCounter) {
        upDownCounter = this.meter.createUpDownCounter(name, {
          description: `UpDownCounter for ${name}`,
          unit: unit || '1',
        })
        this.upDownCounters.set(name, upDownCounter)
      }
      upDownCounter.add(value, labels)
    } catch (err) {
      getLogger().warn('Failed to record OTel upDownCounter', { name, value, error: err })
    }
  }

  /**
   * Set a gauge value using OTel.
   */
  setGauge(name: string, value: number, labels: Record<string, string> = {}, unit?: string): void {
    if (!this.initialized || !this.meter) return

    try {
      let gauge = this.gauges.get(name)
      if (!gauge) {
        gauge = this.meter.createGauge(name, {
          description: `Gauge for ${name}`,
          unit: unit || '1',
        })
        this.gauges.set(name, gauge)
      }
      gauge.record(value, labels)
    } catch (err) {
      getLogger().warn('Failed to record OTel gauge', { name, value, error: err })
    }
  }

  /**
   * Force-flush all pending metrics through the event pipeline.
   */
  async flush(internalTelemetry = false): Promise<void> {
    if (this.stopping) return
    try {
      if (this.reader) await this.reader.collectAndExport(internalTelemetry)
      else await this.provider?.forceFlush()
    } catch (err) {
      getLogger().error('Failed to flush OTel metrics', { error: err })
    }
  }

  /**
   * Shut down the OTel metrics provider.
   */
  shutdown(): Promise<void> {
    if (this.stopping) return this.stopping
    if (!this.initialized && !this.provider && !this.flushTimer) return Promise.resolve()
    // Publish the operation before provider callbacks can re-enter flush/shutdown.
    this.stopping = Promise.resolve().then(() => this.stopProvider()).finally(() => {
      this.stopping = null
    })
    return this.stopping
  }

  private async stopProvider(): Promise<void> {
    const logger = getLogger()

    if (this.flushTimer) {
      clearInterval(this.flushTimer)
      this.flushTimer = null
    }

    try {
      if (this.ownsProvider && this.provider) await this.provider.shutdown()
    } catch (err) {
      logger.error('Failed to shut down OpenTelemetry metrics', { error: err })
    } finally {
      if (this.ownsProvider && this.provider) {
        if (metrics.getMeterProvider() === this.provider) metrics.disable()
        const g = globalThis as typeof globalThis & GlobalWithMeterProvider
        delete g[METER_PROVIDER_SYMBOL]
        delete g[METER_PROVIDER_SYMBOL_LEGACY]
      }
      this.initialized = false
      this.provider = null
      this.meter = null
      this.reader = null
      this.histograms.clear()
      this.counters.clear()
      this.upDownCounters.clear()
      this.gauges.clear()
      this.ownsProvider = false
      logger.debug('OpenTelemetry metrics shut down')
    }
  }

  getStats(): {
    initialized: boolean
    histogramCount: number
    counterCount: number
    upDownCounterCount: number
    gaugeCount: number
    readerStats?: { totalCollected: number; totalDropped: number } | undefined
  } {
    return {
      initialized: this.initialized,
      histogramCount: this.histograms.size,
      counterCount: this.counters.size,
      upDownCounterCount: this.upDownCounters.size,
      gaugeCount: this.gauges.size,
      readerStats: this.reader?.getStats(),
    }
  }

  isInitialized(): boolean {
    return this.initialized
  }
}

// ─── Singleton ──────────────────────────────────────────────────────────────

export const otelMetrics = new OtelMetricsManager()
registerOtelMetricsAdapter(otelMetrics)
runtimeModules.otelMetrics = { shutdown: () => otelMetrics.shutdown() }
export { OtelMetricsManager }
