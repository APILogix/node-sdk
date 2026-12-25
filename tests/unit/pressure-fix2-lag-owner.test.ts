import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { EventLoopLagMonitor } from '../../src/utils/event-loop-lag.js'
import { AdaptivePressureMonitor } from '../../src/utils/adaptive-pressure.js'
import { init, shutdown, flush, captureException } from '../../src/index.js'
import { DEFAULT_REMOTE_CONFIG } from '../../src/constants/defaults.js'

describe('Fix 2: single-owner lag histogram with unknown (null) state', () => {
  const prevEndpoint = process.env['LYNKTRACE_ENDPOINT']

  afterEach(async () => {
    await shutdown()
    if (prevEndpoint === undefined) delete process.env['LYNKTRACE_ENDPOINT']
    else process.env['LYNKTRACE_ENDPOINT'] = prevEndpoint
  })

  it('readAndReset returns null when no samples exist, never 0 or stale stats', () => {
    const monitor = new EventLoopLagMonitor({ autoEmit: false })
    monitor.start()
    try {
      const empty = monitor.readAndReset()
      assert.equal(empty, null)
    } finally {
      monitor.stop()
    }
  })

  it('treats null lag as unknown (neither good nor bad sample) and resets via single owner', () => {
    const monitor = new AdaptivePressureMonitor({
      runtimeMetrics: false,
      eventLoopMonitoring: true,
      gcMonitoring: false,
      warmupMs: 0,
      requiredConsecutiveBadSamples: 3,
    })
    let resets = 0
    const samples: Array<{ p99: number } | null> = [
      { p99: 180 }, // bad #1
      null,         // unknown: must NOT increment or reset counter!
      { p99: 180 }, // bad #2
      null,         // unknown: must NOT increment or reset counter!
      { p99: 180 }, // bad #3 -> CRITICAL!
    ]
    let idx = 0
    ;(monitor as unknown as {
      lagMonitor: { readAndReset: () => { p99: number } | null; getStats: () => { p99: number } | null }
    }).lagMonitor = {
      readAndReset: () => {
        resets++
        return samples[idx++] ?? null
      },
      getStats: () => null,
    }

    monitor.poll()
    assert.equal(monitor.getState(), 'HEALTHY')
    monitor.poll()
    assert.equal(monitor.getSnapshot().eventLoopLagMs, null)
    assert.equal(monitor.getState(), 'HEALTHY')
    monitor.poll()
    assert.equal(monitor.getState(), 'HEALTHY')
    monitor.poll()
    assert.equal(monitor.getSnapshot().eventLoopLagMs, null)
    assert.equal(monitor.getState(), 'HEALTHY')
    monitor.poll()
    assert.equal(monitor.getState(), 'CRITICAL')
    assert.equal(resets, 5, 'AdaptivePressureMonitor must be the sole caller of readAndReset()')
  })

  it('delivers error through the real HTTP pipeline cleanly while lag is unknown', async () => {
    let errorsReceived = 0
    let baseUrl = ''
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', c => chunks.push(c))
      req.on('end', () => {
        if (req.url === '/v1/init') {
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({
            ...DEFAULT_REMOTE_CONFIG,
            sdk: { ...DEFAULT_REMOTE_CONFIG.sdk, projectId: 'proj-p2', environment: 'test', release: '1.0.0', service: 'proj-p2', configRevision: 1 },
            meta: { ...DEFAULT_REMOTE_CONFIG.meta, generatedAt: new Date().toISOString(), generatedBy: 'test', configHash: 'sha256:' + 'b'.repeat(64), configRevision: 1 },
            features: { ...DEFAULT_REMOTE_CONFIG.features, errors: true, tracing: false, metrics: false, logging: false, crons: false, runtimeMetrics: false, eventLoopMonitoring: true, gcMonitoring: false },
            sampling: { traces: 1, requests: 1, spans: 1, errors: 1, metrics: 1, logs: 1, events: 1, messages: 1, crons: 1, routes: {} },
            transport: {
              queue: { overflowStrategy: 'drop_oldest', maxSize: 1000, criticalReserve: 100 },
              retry: { enabled: false, maxRetries: 0, backoff: 'fixed', baseDelayMs: 50 },
              routes: Object.fromEntries(['errors', 'events', 'traces', 'spans', 'metrics', 'logs', 'crons', 'requests'].map(r => [
                r, { url: `${baseUrl}/api/v1/${r}`, priority: r === 'errors' ? 'critical' : 'normal', batchSize: 10, timeoutMs: 3000, flushIntervalMs: 1000 },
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
        if (req.url === '/api/v1/errors') errorsReceived++
        res.writeHead(202, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ accepted: true }))
      })
    })
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
    baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`
    process.env['LYNKTRACE_ENDPOINT'] = baseUrl

    try {
      await init({ apiKey: 'pv_test_fix2_0000000000000000', environment: 'test', offlineQueue: false, tailSampling: false })
      captureException(new Error('fix2-pipeline-err'))
      await flush()
      await new Promise(r => setTimeout(r, 150))
      assert.equal(errorsReceived, 1)
    } finally {
      await new Promise<void>(r => server.close(() => r()))
    }
  })
})
