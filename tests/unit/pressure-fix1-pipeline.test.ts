import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import zlib from 'node:zlib'
import { init, shutdown, flush, captureLog, captureCronCheckIn, captureMetric } from '../../src/index.js'
import { adaptivePressure } from '../../src/utils/adaptive-pressure.js'
import { SamplingEngine } from '../../src/core/sampling-engine.js'
import { DEFAULT_REMOTE_CONFIG } from '../../src/constants/defaults.js'

function decodeBody(buf: Buffer, enc: string | undefined): string {
  try {
    if (enc === 'gzip' || (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b)) {
      return zlib.gunzipSync(buf).toString('utf8')
    }
  } catch {}
  return buf.toString('utf8')
}

describe('Fix 1 pipeline: adaptive pressure never samples metrics/crons and samples info logs once', () => {
  const prevEndpoint = process.env['LYNKTRACE_ENDPOINT']

  afterEach(async () => {
    await shutdown()
    if (prevEndpoint === undefined) delete process.env['LYNKTRACE_ENDPOINT']
    else process.env['LYNKTRACE_ENDPOINT'] = prevEndpoint
  })

  it('delivers 100% of metrics and crons and single-samples info logs through the real HTTP pipeline under CRITICAL pressure', async () => {
    const received: Record<string, Array<Record<string, unknown>>> = {
      metrics: [],
      crons: [],
      logs: [],
    }
    let baseUrl = ''
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', c => chunks.push(c))
      req.on('end', () => {
        const raw = Buffer.concat(chunks)
        const text = decodeBody(raw, String(req.headers['content-encoding'] || ''))
        if (req.url === '/v1/init') {
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({
            ...DEFAULT_REMOTE_CONFIG,
            sdk: { ...DEFAULT_REMOTE_CONFIG.sdk, projectId: 'proj-p1', environment: 'test', release: '1.0.0', service: 'proj-p1', configRevision: 1 },
            meta: { ...DEFAULT_REMOTE_CONFIG.meta, generatedAt: new Date().toISOString(), generatedBy: 'test', configHash: 'sha256:' + 'a'.repeat(64), configRevision: 1 },
            features: { ...DEFAULT_REMOTE_CONFIG.features, errors: true, tracing: false, metrics: true, logging: true, crons: true, runtimeMetrics: false, eventLoopMonitoring: false, gcMonitoring: false },
            sampling: { traces: 1, requests: 1, spans: 1, errors: 1, metrics: 1, logs: 1, events: 1, messages: 1, crons: 1, routes: {} },
            transport: {
              queue: { overflowStrategy: 'drop_oldest', maxSize: 15000, criticalReserve: 1500 },
              retry: { enabled: false, maxRetries: 0, backoff: 'fixed', baseDelayMs: 50 },
              routes: Object.fromEntries(['errors', 'events', 'traces', 'spans', 'metrics', 'logs', 'crons', 'requests'].map(r => [
                r, { url: `${baseUrl}/api/v1/${r}`, priority: r === 'errors' ? 'critical' : 'normal', batchSize: 100, timeoutMs: 3000, flushIntervalMs: r === 'crons' ? 0 : 1000 },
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
        try {
          const body = JSON.parse(text) as { events?: Array<Record<string, unknown>> }
          const events = body.events ?? []
          if (req.url === '/api/v1/metrics') received['metrics']!.push(...events)
          if (req.url === '/api/v1/crons') received['crons']!.push(...events)
          if (req.url === '/api/v1/logs') received['logs']!.push(...events)
        } catch {}
        res.writeHead(202, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ accepted: true }))
      })
    })
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
    baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`
    process.env['LYNKTRACE_ENDPOINT'] = baseUrl

    try {
      await init({ apiKey: 'pv_test_fix1_0000000000000000', environment: 'test', offlineQueue: false, tailSampling: false })
      const origGetState = adaptivePressure.getState
      adaptivePressure.getState = () => 'CRITICAL'
      SamplingEngine.getInstance()?.setAdaptive(true)

      try {
        // SamplingEngine itself must never throttle metrics, crons, or logs under CRITICAL.
        assert.equal(SamplingEngine.getInstance()?.shouldSampleMetric('m1').rate, 1)
        assert.equal(SamplingEngine.getInstance()?.shouldSampleCron('c1').rate, 1)
        assert.equal(SamplingEngine.getInstance()?.shouldSampleLog('l1').rate, 1)

        for (let i = 0; i < 10; i++) captureCronCheckIn(`cron-${i}`, 'ok')
        for (let i = 0; i < 20; i++) captureMetric(`metric.${i}`, 1, 'counter')
        for (let i = 0; i < 200; i++) captureLog('info', `info log ${i}`, { idx: i })

        await new Promise(r => setTimeout(r, 300))
        await flush()
        await new Promise(r => setTimeout(r, 200))
      } finally {
        adaptivePressure.getState = origGetState
      }

      assert.equal(received['crons']!.length, 10, 'all 10 cron check-ins must reach backend under CRITICAL')
      assert.ok(received['metrics']!.length >= 20, `all 20 metrics must reach backend under CRITICAL (got ${received['metrics']!.length})`)
      // Single-sampled at 0.05 (expect ~10 of 200, definitely >0 and <200; double-sampling at 0.1*0.05=0.005 would yield ~1!)
      assert.ok(received['logs']!.length >= 3 && received['logs']!.length < 40, `info logs should be sampled ONCE (~5% of 200), got ${received['logs']!.length}`)
    } finally {
      await new Promise<void>(r => server.close(() => r()))
    }
  })
})
