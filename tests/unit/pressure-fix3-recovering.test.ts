import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import zlib from 'node:zlib'
import { AdaptivePressureMonitor } from '../../src/utils/adaptive-pressure.js'
import { init, shutdown, flush, captureLog } from '../../src/index.js'
import { adaptivePressure } from '../../src/utils/adaptive-pressure.js'
import { DEFAULT_REMOTE_CONFIG } from '../../src/constants/defaults.js'

function decodeBody(buf: Buffer, enc: string | undefined): string {
  try {
    if (enc === 'gzip' || (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b)) {
      return zlib.gunzipSync(buf).toString('utf8')
    }
  } catch {}
  return buf.toString('utf8')
}

describe('Fix 3: RECOVERING exits to ELEVATED without getting stuck in [42, 54]', () => {
  const prevEndpoint = process.env['LYNKTRACE_ENDPOINT']

  afterEach(async () => {
    await shutdown()
    if (prevEndpoint === undefined) delete process.env['LYNKTRACE_ENDPOINT']
    else process.env['LYNKTRACE_ENDPOINT'] = prevEndpoint
  })

  it('exits RECOVERING to ELEVATED when score is held at 50 (queueUtil=0.76)', () => {
    let queueUtil = 0.95 // score = 80 -> CRITICAL
    const monitor = new AdaptivePressureMonitor({
      runtimeMetrics: false,
      eventLoopMonitoring: false,
      gcMonitoring: false,
      getQueueUtilization: () => queueUtil,
    })

    monitor.poll()
    assert.equal(monitor.getState(), 'CRITICAL')

    // Hold score at 50 (queueUtil = 0.76 -> scoreQueue = 50, inside [42, 54]).
    queueUtil = 0.76
    monitor.poll() // score 50 < EXIT_CRITICAL_SCORE(60) -> RECOVERING (cycles = 0)
    assert.equal(monitor.getState(), 'RECOVERING')
    monitor.poll() // RECOVERING cycle 1
    assert.equal(monitor.getState(), 'RECOVERING')
    monitor.poll() // RECOVERING cycle 2 -> exits to ELEVATED!
    assert.equal(monitor.getState(), 'ELEVATED')
  })

  it('does not flap when score bounces around 55 and only exits after 2 consecutive <55 polls', () => {
    let queueUtil = 0.95 // score = 80 -> CRITICAL
    const monitor = new AdaptivePressureMonitor({
      runtimeMetrics: false,
      eventLoopMonitoring: false,
      gcMonitoring: false,
      getQueueUtilization: () => queueUtil,
      warmupMs: 0,
      requiredConsecutiveBadSamples: 1,
    })

    monitor.poll()
    assert.equal(monitor.getState(), 'CRITICAL')

    // Drop below 60 -> RECOVERING via queue score = 50
    queueUtil = 0.76
    monitor.poll()
    assert.equal(monitor.getState(), 'RECOVERING')

    // Bounce via fake ELU >= 0.90 (score = 55) -> back to PRESSURED, resets recoveryCycles!
    ;(monitor as unknown as {
      options: { protectApplication: boolean }
      readEventLoopUtilization: () => number
    }).options.protectApplication = true
    const setElu = (v: number) => {
      ;(monitor as unknown as { readEventLoopUtilization: () => number }).readEventLoopUtilization = () => v
    }

    setElu(0.92) // score 55 -> PRESSURED
    monitor.poll()
    assert.equal(monitor.getState(), 'PRESSURED')

    // Drop to 25 (queueUtil = 0.55) -> RECOVERING
    setElu(0.10)
    queueUtil = 0.55
    monitor.poll()
    assert.equal(monitor.getState(), 'RECOVERING')

    // Bounce up to 55 again -> must return to PRESSURED (not stay in RECOVERING or jump to ELEVATED)
    setElu(0.92)
    monitor.poll()
    assert.equal(monitor.getState(), 'PRESSURED')

    // Finally hold at score 50 (<55) -> exits cleanly to ELEVATED after stability hold
    setElu(0.10)
    queueUtil = 0.76 // score = 50
    monitor.poll() // PRESSURED (50 >= EXIT_PRESSURE_SCORE=42) -> drop via 0.55 (score 25)
    queueUtil = 0.55
    monitor.poll() // RECOVERING
    queueUtil = 0.76 // score = 50
    monitor.poll() // RECOVERING cycle 1
    assert.equal(monitor.getState(), 'RECOVERING')
    monitor.poll() // RECOVERING cycle 2 -> ELEVATED
    assert.equal(monitor.getState(), 'ELEVATED')
  })

  it('delivers 100% of info logs through the real HTTP pipeline after exiting RECOVERING to ELEVATED', async () => {
    const receivedLogs: Array<Record<string, unknown>> = []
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
            sdk: { ...DEFAULT_REMOTE_CONFIG.sdk, projectId: 'proj-p3', environment: 'test', release: '1.0.0', service: 'proj-p3', configRevision: 1 },
            meta: { ...DEFAULT_REMOTE_CONFIG.meta, generatedAt: new Date().toISOString(), generatedBy: 'test', configHash: 'sha256:' + 'c'.repeat(64), configRevision: 1 },
            features: { ...DEFAULT_REMOTE_CONFIG.features, errors: false, tracing: false, metrics: false, logging: true, crons: false, runtimeMetrics: false, eventLoopMonitoring: false, gcMonitoring: false },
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
        if (req.url === '/api/v1/logs') {
          const parsed = JSON.parse(text) as { events?: Array<Record<string, unknown>> }
          receivedLogs.push(...(parsed.events ?? []))
        }
        res.writeHead(202, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ accepted: true }))
      })
    })
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
    baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`
    process.env['LYNKTRACE_ENDPOINT'] = baseUrl

    try {
      await init({ apiKey: 'pv_test_fix3_0000000000000000', environment: 'test', offlineQueue: false, tailSampling: false })
      const origGetState = adaptivePressure.getState
      adaptivePressure.getState = () => 'ELEVATED'
      try {
        for (let i = 0; i < 10; i++) captureLog('info', `elevated log ${i}`)
        await flush()
        await new Promise(r => setTimeout(r, 150))
      } finally {
        adaptivePressure.getState = origGetState
      }
      assert.equal(receivedLogs.length, 10, 'once exited to ELEVATED, 100% of info logs flow')
    } finally {
      await new Promise<void>(r => server.close(() => r()))
    }
  })
})
