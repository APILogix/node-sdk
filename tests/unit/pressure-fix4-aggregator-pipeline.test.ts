import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import zlib from 'node:zlib'
import { init, shutdown, flush, captureMetric, captureEvent } from '../../src/index.js'
import { adaptivePressure } from '../../src/utils/adaptive-pressure.js'
import { PressureMetricAggregator, pressureMetricAggregator } from '../../src/transport/load-shedder.js'
import { DEFAULT_REMOTE_CONFIG } from '../../src/constants/defaults.js'

function decodeBody(buf: Buffer, enc: string | undefined): string {
  try {
    if (enc === 'gzip' || (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b)) {
      return zlib.gunzipSync(buf).toString('utf8')
    }
  } catch {}
  return buf.toString('utf8')
}

describe('Fix 4 pipeline: bounded metric aggregator flushes merged counters, histograms, and gauges in every state and on shutdown', () => {
  const prevEndpoint = process.env['LYNKTRACE_ENDPOINT']

  afterEach(async () => {
    pressureMetricAggregator.clear()
    await shutdown()
    if (prevEndpoint === undefined) delete process.env['LYNKTRACE_ENDPOINT']
    else process.env['LYNKTRACE_ENDPOINT'] = prevEndpoint
  })

  it('caps distinct series and tracks droppedSeries for counters, histograms, and gauges', () => {
    const agg = new PressureMetricAggregator(2)
    assert.equal(agg.recordCounter('c1', 2, { r: '/a' }), true)
    assert.equal(agg.recordGauge('g1', 10, { r: '/a' }), true)
    assert.equal(agg.recordGauge('g1', 25, { r: '/a' }), true)
    assert.equal(agg.recordHistogram('h_over', 5, { r: '/a' }), false)
    assert.equal(agg.size, 2)
    assert.equal(agg.droppedSeries, 1)
    const drained = agg.drain()
    const g = drained.find(m => m.kind === 'gauge')
    assert.equal(g?.kind, 'gauge')
    assert.equal(g?.value, 25, 'gauge must keep latest value')
  })

  it('aggregates counters (add), histograms (merge), and gauges (latest) under CRITICAL and flushes merged payloads to HTTP', async () => {
    const receivedMetrics: Array<Record<string, unknown>> = []
    let baseUrl = ''
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', c => chunks.push(c))
      req.on('end', () => {
        const text = decodeBody(Buffer.concat(chunks), String(req.headers['content-encoding'] || ''))
        if (req.url === '/v1/init') {
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({
            ...DEFAULT_REMOTE_CONFIG,
            sdk: { ...DEFAULT_REMOTE_CONFIG.sdk, projectId: 'proj-p4', environment: 'test', release: '1.0.0', service: 'proj-p4', configRevision: 1 },
            meta: { ...DEFAULT_REMOTE_CONFIG.meta, generatedAt: new Date().toISOString(), generatedBy: 'test', configHash: 'sha256:' + 'd'.repeat(64), configRevision: 1 },
            features: { ...DEFAULT_REMOTE_CONFIG.features, errors: false, tracing: false, metrics: true, logging: false, crons: false, runtimeMetrics: false, eventLoopMonitoring: false, gcMonitoring: false },
            sampling: { traces: 1, requests: 1, spans: 1, errors: 1, metrics: 1, logs: 1, events: 1, messages: 1, crons: 1, routes: {} },
            transport: {
              queue: { overflowStrategy: 'drop_oldest', maxSize: 1000, criticalReserve: 100 },
              retry: { enabled: false, maxRetries: 0, backoff: 'fixed', baseDelayMs: 50 },
              routes: Object.fromEntries(['errors', 'events', 'traces', 'spans', 'metrics', 'logs', 'crons', 'requests'].map(r => [
                r, { url: `${baseUrl}/api/v1/${r}`, priority: 'normal', batchSize: 100, timeoutMs: 3000, flushIntervalMs: 1000 },
              ])),
              keepAlive: false,
              connections: { maxTotalConnections: 10, acquireTimeoutMs: 3000 },
            },
            entitlements: { crons: true, customMetrics: true, customSpans: true, errors: true, logging: true, metrics: true, requestCapture: true, runtimeMetrics: true, tracing: true },
            killswitches: { disableErrors: false, disableLogs: false, disableMetrics: false, disableSDK: false, disableTracing: false, disableTransport: false },
            instrumentation: false,
            schemaVersion: 1,
          }))
          return
        }
        if (req.url === '/api/v1/metrics') {
          const parsed = JSON.parse(text) as { events?: Array<Record<string, unknown>> }
          receivedMetrics.push(...(parsed.events ?? []))
        }
        res.writeHead(202, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ accepted: true }))
      })
    })
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
    baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`
    process.env['LYNKTRACE_ENDPOINT'] = baseUrl

    try {
      await init({ apiKey: 'pv_test_fix4_0000000000000000', environment: 'test', offlineQueue: false, tailSampling: false })
      const origGetState = adaptivePressure.getState
      adaptivePressure.getState = () => 'CRITICAL'
      try {
        captureMetric('fix4.counter', 2, 'counter', { tags: { route: '/pay' } })
        captureMetric('fix4.counter', 3, 'counter', { tags: { route: '/pay' } })
        captureMetric('fix4.hist', 10, 'histogram', { tags: { route: '/pay' } })
        captureMetric('fix4.hist', 30, 'histogram', { tags: { route: '/pay' } })
        captureMetric('fix4.gauge', 42, 'gauge', { tags: { route: '/pay' } })
        captureMetric('fix4.gauge', 99, 'gauge', { tags: { route: '/pay' } })

        // Also test raw MetricEvents entering event-pipeline directly (bypassing OTel registry).
        captureEvent({ type: 'metric', metricName: 'fix4.raw_counter', metricType: 'counter', value: 4, timestamp: Date.now() } as any)
        captureEvent({ type: 'metric', metricName: 'fix4.raw_counter', metricType: 'counter', value: 6, timestamp: Date.now() } as any)
        captureEvent({ type: 'metric', metricName: 'fix4.raw_hist', metricType: 'histogram', value: 12, timestamp: Date.now() } as any)
        captureEvent({ type: 'metric', metricName: 'fix4.raw_hist', metricType: 'histogram', value: 28, timestamp: Date.now() } as any)
        captureEvent({ type: 'metric', metricName: 'fix4.raw_gauge', metricType: 'gauge', value: 11, timestamp: Date.now() } as any)
        captureEvent({ type: 'metric', metricName: 'fix4.raw_gauge', metricType: 'gauge', value: 77, timestamp: Date.now() } as any)

        // Flush while STILL in CRITICAL state (fixed-interval / explicit flush).
        await flush()
        await new Promise(r => setTimeout(r, 150))
      } finally {
        adaptivePressure.getState = origGetState
      }

      const counter = receivedMetrics.find(m => m['metricName'] === 'fix4.counter')
      const hist = receivedMetrics.find(m => m['metricName'] === 'fix4.hist')
      const gauge = receivedMetrics.find(m => m['metricName'] === 'fix4.gauge')
      const rawCounter = receivedMetrics.find(m => m['metricName'] === 'fix4.raw_counter')
      const rawHist = receivedMetrics.find(m => m['metricName'] === 'fix4.raw_hist')
      const rawGauge = receivedMetrics.find(m => m['metricName'] === 'fix4.raw_gauge')

      assert.equal(counter?.['value'], 5, 'counter must add values (2 + 3 = 5)')
      assert.equal(hist?.['count'], 2, 'histogram must merge counts')
      assert.equal(hist?.['sum'], 40, 'histogram must merge sum (10 + 30 = 40)')
      assert.equal(hist?.['min'], 10)
      assert.equal(hist?.['max'], 30)
      assert.equal(gauge?.['value'], 99, 'gauge must keep latest value (99)')

      assert.equal(rawCounter?.['value'], 10, 'raw counter must add (4 + 6 = 10)')
      assert.equal(rawCounter?.['count'], 2)
      assert.equal(rawHist?.['count'], 2)
      assert.equal(rawHist?.['sum'], 40)
      assert.equal(rawHist?.['min'], 12)
      assert.equal(rawHist?.['max'], 28)
      assert.equal(rawGauge?.['value'], 77, 'raw gauge must keep latest value (77)')
    } finally {
      await new Promise<void>(r => server.close(() => r()))
    }
  })
})
