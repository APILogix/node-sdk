/**
 * Comprehensive SDK Reliability Audit, Fuzzing, Stress & Memory Soak Harness.
 * Run with: node --expose-gc scripts/reliability-audit.mjs
 */
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
import { monitorEventLoopDelay, performance } from 'node:perf_hooks'

import {
  init,
  flush,
  shutdown,
  captureException,
  captureRequest,
  captureMessage,
  captureEvent,
  captureMetric,
  captureLog,
  captureCronCheckIn,
  incrementCounter,
  setGauge,
  recordHistogram,
  addUpDownCounter,
  startProfile,
  stopProfile,
  startSpan,
  withSpan,
  withSpanSync,
  withBackgroundSpan,
  startDbSpan,
  withDbSpanSync,
  addBreadcrumb,
  setUser,
  setTag,
  setTags,
  setContext,
  withScope,
  getTraceId,
  getSpanId,
  getHealth,
  getResourceContext,
  wrapHandler,
  LynkTraceDrizzleLogger,
} from '../dist/index.js'

import {
  quotaController,
  persistentStorage,
} from '../dist/internals.js'

let uncaughtCount = 0
let unhandledCount = 0
const uncaughtErrors = []
const unhandledErrors = []

process.on('uncaughtException', (err) => {
  uncaughtCount++
  uncaughtErrors.push(err?.message || String(err))
})
process.on('unhandledRejection', (err) => {
  unhandledCount++
  unhandledErrors.push(err?.message || String(err))
})

function percentile(sorted, p) {
  if (sorted.length === 0) return 0
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))
  return sorted[idx]
}

async function startMockServer() {
  let mode = 'ok'
  let delayMs = 0
  const stats = { totalRequests: 0, paths: {} }

  const server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', async () => {
      stats.totalRequests++
      const u = req.url || '/'
      stats.paths[u] = (stats.paths[u] || 0) + 1

      if (delayMs > 0 && !u.includes('/v1/init')) {
        await new Promise((r) => setTimeout(r, delayMs))
      }

      if (u === '/v1/init' || u === '/v1/sdk-config') {
        if (mode === 'init-500') {
          res.writeHead(500, { 'content-type': 'application/json' })
          res.end('{"error":"server error"}')
          return
        }
        if (mode === 'init-corrupt') {
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end('{{{corrupt-json')
          return
        }
        const port = server.address().port
        const base = `http://127.0.0.1:${port}`
        const baseDoc = JSON.parse(fs.readFileSync(new URL('../remote-config.json', import.meta.url), 'utf8')).config
        const routes = Object.fromEntries(
          Object.entries(baseDoc.transport.routes).map(([name, route]) => [
            name,
            {
              ...route,
              url: `${base}/api/v1/${name}`,
              batchSize: 100,
              flushIntervalMs: 100,
              timeoutMs: 2000,
              maxRetries: 1,
            },
          ]),
        )
        const config = {
          ...baseDoc,
          sdk: { projectId: baseDoc.sdk.projectId, service: 'audit-svc', environment: 'production', release: '1.0.0' },
          features: {
            ...baseDoc.features,
            tracing: true,
            requestCapture: true,
            errors: true,
            metrics: true,
            logging: true,
            profiling: true,
            crons: true,
            runtimeMetrics: false,
            eventLoopMonitoring: false,
            gcMonitoring: false,
          },
          sampling: {
            ...baseDoc.sampling,
            traces: 1,
            spans: 1,
            requests: 1,
            errors: 1,
            metrics: 1,
            logs: 1,
            messages: 1,
            events: 1,
            crons: 1,
            profiles: 1,
          },
          killswitches: {
            ...baseDoc.killswitches,
            disableSDK: false,
            disableTransport: false,
            disableErrors: false,
            disableTracing: false,
            disableMetrics: false,
            disableLogging: false,
            disableProfiling: false,
            disableCrons: false,
          },
          limits: {
            ...baseDoc.limits,
          },
          instrumentation: false,
          entitlements: {
            ...baseDoc.entitlements,
            tracing: true,
            errors: true,
            metrics: true,
            logging: true,
            profiling: true,
            crons: true,
            requestCapture: true,
            customSpans: true,
          },
          transport: {
            ...baseDoc.transport,
            routes,
          },
          offlineQueue: {
            enabled: false,
            maxFileSizeBytes: 10 * 1024 * 1024,
            maxEvents: 10000,
            eventTtlMs: 86_400_000,
            ioTimeoutMs: 5000,
          },
          meta: { ...baseDoc.meta, configRevision: 1, configHash: 'audit-hash', generatedAt: new Date().toISOString() },
        }
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          u === '/v1/init'
            ? JSON.stringify({ success: true, projectId: baseDoc.sdk.projectId, environment: 'production', release: '1.0.0', config })
            : JSON.stringify(config),
        )
        return
      }

      if (mode === '429') {
        res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '1' })
        res.end(JSON.stringify({ error: 'rate limited' }))
        return
      }
      if (mode === '500') {
        res.writeHead(500, { 'content-type': 'application/json' })
        res.end('internal error')
        return
      }

      res.writeHead(200, { 'content-type': 'application/json', 'x-pulse-quota-status': 'ok' })
      res.end(JSON.stringify({ ok: true }))
    })
  })

  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${server.address().port}`
  return {
    url,
    stats,
    setMode: (m) => { mode = m },
    setDelay: (d) => { delayMs = d },
    close: () => new Promise((r) => server.close(r)),
  }
}

async function runAudit() {
  const report = {
    features: {},
    fuzzing: { total: 0, passed: 0, failures: [] },
    envFailures: { total: 0, passed: 0, failures: [] },
    latency: {},
    eventLoop: {},
    memorySoak: {},
    quotas: {},
    persistence: {},
    backpressure: {},
    processErrors: {},
  }

  const srv = await startMockServer()
  process.env.LYNKTRACE_ENDPOINT = srv.url

  try {
    // ─── 1. Feature-by-Feature Verification ─────────────────────────────────
    const testFeature = async (name, fn) => {
      try {
        await fn()
        report.features[name] = 'PASS'
      } catch (err) {
        report.features[name] = `FAIL: ${err?.message || err}`
      }
    }

    await testFeature('pre-init fail-open capture', async () => {
      captureMessage('before-init')
      captureException(new Error('before-init-err'))
      captureMetric('pre.init', 1, 'counter')
      captureLog('info', 'pre-init-log')
    })

    await testFeature('init() + getHealth() + getResourceContext()', async () => {
      const cfg = await init({ apiKey: 'pv_test_audit_key_123456', debug: false, offlineQueue: false })
      assert.ok(cfg && cfg.sdk.projectId)
      const h = getHealth()
      assert.equal(h.initialized, true)
      const rc = getResourceContext()
      assert.equal(typeof rc, 'object')
    })

    await testFeature('captureException + captureMessage + captureEvent', async () => {
      captureException(new Error('audit-error'), 'error')
      captureMessage('audit-message', 'info')
      const receipt = captureEvent({ type: 'message', message: 'direct-event', level: 'info', timestamp: Date.now() })
      assert.equal(typeof receipt.accepted, 'boolean')
    })

    await testFeature('captureLog + captureMetric + OTel metric helpers', async () => {
      captureLog('warn', 'audit log line', { userId: 'u-1', password: 'secret-value' })
      captureMetric('audit.metric', 42, 'gauge', { env: 'test' })
      incrementCounter('audit.counter', 1)
      setGauge('audit.gauge', 10)
      recordHistogram('audit.hist', 12.5)
      addUpDownCounter('audit.updown', -1)
    })

    await testFeature('captureRequest + captureCronCheckIn + DrizzleLogger', async () => {
      captureRequest({ type: 'request', requestId: 'req-1', method: 'GET', url: '/health', statusCode: 200, latency: 5, timestamp: Date.now() })
      captureCronCheckIn('nightly-job', 'in_progress')
      captureCronCheckIn('nightly-job', 'ok', { duration: 150 })
      const dLogger = new LynkTraceDrizzleLogger({ captureQueries: true })
      dLogger.logQuery('SELECT 1', [])
    })

    await testFeature('tracing: startSpan, withSpan, withSpanSync, withBackgroundSpan, DbSpan, context', async () => {
      const s = startSpan('manual-span')
      s.setAttribute('k', 'v')
      s.end()
      const syncVal = withSpanSync('sync-span', () => 123)
      assert.equal(syncVal, 123)
      const asyncVal = await withSpan('async-span', async () => {
        assert.ok(getTraceId())
        assert.ok(getSpanId())
        return 'ok'
      })
      assert.equal(asyncVal, 'ok')
      await withBackgroundSpan('bg-span', async () => 'bg')
      const ds = startDbSpan('SELECT 1', { system: 'postgresql' })
      ds.end()
      assert.equal(withDbSpanSync('SELECT 2', () => 456, { system: 'postgresql' }), 456)
    })

    await testFeature('scope + breadcrumbs + wrapHandler (serverless)', async () => {
      addBreadcrumb({ message: 'step-1', category: 'audit' })
      setUser({ id: 'u1', email: 'a@b.com' })
      setTag('tier', 'pro')
      setTags({ region: 'us' })
      setContext('extra', { foo: 'bar' })
      withScope(() => { setTag('scoped', 'yes') })
      const handler = wrapHandler(async (ev) => ({ echo: ev.x }), { flushTimeoutMs: 200 })
      const out = await handler({ x: 99 }, { awsRequestId: 'req-aws-1' })
      assert.equal(out.echo, 99)
    })

    await testFeature('profiling: startProfile / stopProfile', async () => {
      const id = await startProfile('audit-prof')
      if (id) await stopProfile(id)
    })

    await testFeature('flush() + shutdown() + re-init lifecycle', async () => {
      await flush(1000)
      const res = await shutdown(2000)
      assert.equal(res.completed, true)
      // Re-init works cleanly
      const cfg2 = await init({ apiKey: 'pv_test_audit_key_123456', debug: false, offlineQueue: false })
      assert.ok(cfg2)
    })

    // ─── 2. Crash Safety & Hostile Input Fuzzing ────────────────────────────
    const circular = { a: 1 }
    circular.self = circular
    const throwingGetter = Object.defineProperty({}, 'boom', {
      enumerable: true,
      get() { throw new Error('getter explosion') },
    })
    const nullProto = Object.assign(Object.create(null), { key: 'val' })
    const frozenObj = Object.freeze({ nested: Object.freeze({ secret: 'tok_123' }) })
    let deepObj = { leaf: 'bottom' }
    for (let i = 0; i < 150; i++) deepObj = { child: deepObj }
    const hugeString = 'A'.repeat(10 * 1024 * 1024)
    const hugeBuffer = Buffer.alloc(10 * 1024 * 1024, 65)
    class CustomErr extends Error {
      constructor() {
        super('custom')
        Object.defineProperty(this, 'secretNonEnum', { value: { big: 123n }, enumerable: false })
      }
    }

    const hostilePayloads = [
      ['null', null],
      ['undefined', undefined],
      ['circular', circular],
      ['BigInt', 90071992547409931234n],
      ['Symbol', Symbol('sym')],
      ['throwingGetter', throwingGetter],
      ['nullProto', nullProto],
      ['frozenObj', frozenObj],
      ['deepObj-150', deepObj],
      ['hugeString-10MB', hugeString],
      ['hugeBuffer-10MB', hugeBuffer],
      ['CustomErr-BigInt', new CustomErr()],
    ]

    for (const [label, payload] of hostilePayloads) {
      for (const [apiName, fn] of [
        ['captureException', () => captureException(payload)],
        ['captureMessage', () => captureMessage(payload)],
        ['captureLog', () => captureLog('error', String(label), payload)],
        ['captureEvent', () => captureEvent(payload)],
        ['captureMetric', () => captureMetric(label, 1, 'counter', payload)],
        ['setContext', () => setContext(label, payload)],
      ]) {
        report.fuzzing.total++
        try {
          fn()
          report.fuzzing.passed++
        } catch (err) {
          report.fuzzing.failures.push(`${apiName}(${label}): ${err?.message || err}`)
        }
      }
    }

    // Environment failure resilience
    const testEnvCase = async (name, fn) => {
      report.envFailures.total++
      try {
        await fn()
        report.envFailures.passed++
      } catch (err) {
        report.envFailures.failures.push(`${name}: ${err?.message || err}`)
      }
    }

    await testEnvCase('shutdown() then capture APIs', async () => {
      await shutdown(1000)
      captureMessage('post-shutdown')
      captureException(new Error('post-shutdown'))
      captureMetric('post.shutdown', 1, 'counter')
    })

    await testEnvCase('init() with invalid/missing apiKey', async () => {
      const r = await init({ apiKey: '' })
      assert.equal(r, undefined)
    })

    await testEnvCase('init() when backend returns 500', async () => {
      srv.setMode('init-500')
      const r = await init({ apiKey: 'pv_test_audit_key_123456', initTimeoutMs: 500, initRetries: 0 })
      assert.equal(r, undefined)
      await shutdown(500)
      srv.setMode('ok')
    })

    await testEnvCase('init() when backend returns corrupt JSON', async () => {
      srv.setMode('init-corrupt')
      const r = await init({ apiKey: 'pv_test_audit_key_123456', initTimeoutMs: 500, initRetries: 0 })
      assert.equal(r, undefined)
      await shutdown(500)
      srv.setMode('ok')
    })

    await testEnvCase('init() when backend unreachable (ECONNREFUSED)', async () => {
      const prev = process.env.LYNKTRACE_ENDPOINT
      process.env.LYNKTRACE_ENDPOINT = 'http://127.0.0.1:1'
      const r = await init({ apiKey: 'pv_test_audit_key_123456', initTimeoutMs: 400, initRetries: 0 })
      assert.equal(r, undefined)
      await shutdown(500)
      process.env.LYNKTRACE_ENDPOINT = prev
    })

    // Re-init cleanly for performance & soak benchmarks
    await init({ apiKey: 'pv_test_audit_key_123456', debug: false, offlineQueue: false })

    // ─── 3. Performance & Event-Loop Overhead ───────────────────────────────
    const measureHotPath = (label, count, fn) => {
      const latencies = new Float64Array(count)
      const t0 = performance.now()
      for (let i = 0; i < count; i++) {
        const s = performance.now()
        fn(i)
        latencies[i] = performance.now() - s
      }
      const totalMs = performance.now() - t0
      const sorted = Array.from(latencies).sort((a, b) => a - b)
      return {
        label,
        count,
        throughputPerSec: Math.round((count / totalMs) * 1000),
        p50Ms: Number(percentile(sorted, 50).toFixed(4)),
        p95Ms: Number(percentile(sorted, 95).toFixed(4)),
        p99Ms: Number(percentile(sorted, 99).toFixed(4)),
      }
    }

    const noopRes = measureHotPath('noop-baseline', 10000, () => {})
    const elMonitor = monitorEventLoopDelay({ resolution: 10 })
    elMonitor.enable()
    const msgRes = measureHotPath('captureMessage', 5000, (i) => captureMessage(`perf-msg-${i}`, 'info'))
    const metRes = measureHotPath('captureMetric', 5000, (i) => captureMetric('perf.counter', i, 'counter'))
    const logRes = measureHotPath('captureLog', 5000, (i) => captureLog('info', `perf-log-${i}`, { i }))
    const spanRes = measureHotPath('withSpanSync', 2000, () => withSpanSync('perf-span', () => 1))
    const errRes = measureHotPath('captureException', 1000, (i) => captureException(new Error(`perf-err-${i}`)))
    elMonitor.disable()

    report.latency = { noopRes, msgRes, metRes, logRes, spanRes, errRes }
    report.eventLoop = {
      p99DelayMs: Number((elMonitor.percentile(99) / 1e6).toFixed(2)),
      maxDelayMs: Number((elMonitor.max / 1e6).toFixed(2)),
    }
    await flush(2000)

    // ─── 4. Memory Soak Test (50,000 events across 5 bursts) ────────────────
    if (global.gc) global.gc()
    await new Promise((r) => setTimeout(r, 100))
    if (global.gc) global.gc()
    const baselineMem = process.memoryUsage()

    let peakHeap = baselineMem.heapUsed
    for (let burst = 0; burst < 5; burst++) {
      for (let i = 0; i < 10000; i++) {
        captureMessage(`soak-${burst}-${i}`, 'info')
      }
      const cur = process.memoryUsage().heapUsed
      if (cur > peakHeap) peakHeap = cur
      await flush(1500)
      if (global.gc) global.gc()
    }
    await new Promise((r) => setTimeout(r, 200))
    if (global.gc) global.gc()
    const postGcMem = process.memoryUsage()

    report.memorySoak = {
      eventsSent: 50000,
      baselineHeapMb: Number((baselineMem.heapUsed / 1048576).toFixed(2)),
      peakHeapMb: Number((peakHeap / 1048576).toFixed(2)),
      postGcHeapMb: Number((postGcMem.heapUsed / 1048576).toFixed(2)),
      netDeltaMb: Number(((postGcMem.heapUsed - baselineMem.heapUsed) / 1048576).toFixed(2)),
      postGcRssMb: Number((postGcMem.rss / 1048576).toFixed(2)),
    }

    // Repeated init/shutdown listener leak check
    await shutdown(1000)
    const baseListeners = {
      sigterm: process.listenerCount('SIGTERM'),
      sigint: process.listenerCount('SIGINT'),
      uncaught: process.listenerCount('uncaughtException'),
      unhandled: process.listenerCount('unhandledRejection'),
      exit: process.listenerCount('exit'),
    }
    for (let c = 0; c < 3; c++) {
      await init({ apiKey: 'pv_test_audit_key_123456', debug: false, offlineQueue: false })
      await shutdown(1000)
    }
    const afterListeners = {
      sigterm: process.listenerCount('SIGTERM'),
      sigint: process.listenerCount('SIGINT'),
      uncaught: process.listenerCount('uncaughtException'),
      unhandled: process.listenerCount('unhandledRejection'),
      exit: process.listenerCount('exit'),
    }
    report.memorySoak.listenerLeak = JSON.stringify(baseListeners) !== JSON.stringify(afterListeners)
    report.memorySoak.listeners = { baseListeners, afterListeners }

    // ─── 5. Quotas Controller Evaluation ────────────────────────────────────
    quotaController.reset()
    quotaController.inspectResponse(429, new Headers({ 'retry-after': '1' }), 'requests')
    const p2AdmittedDuring429 = quotaController.shouldAdmit('p2_request', 'requests')
    const p0AdmittedDuring429 = quotaController.shouldAdmit('p0_critical', 'requests')
    const snapDuring429 = quotaController.getSnapshot()
    quotaController.inspectResponse(200, new Headers(), 'requests')
    const recoveredAdmit = quotaController.shouldAdmit('p2_request', 'requests')
    report.quotas = {
      p2AdmittedDuring429,
      p0AdmittedDuring429,
      droppedCountRecorded: snapDuring429.droppedEventsCount,
      recoveredAdmit,
      passed: p2AdmittedDuring429 === false && p0AdmittedDuring429 === true && snapDuring429.droppedEventsCount === 1 && recoveredAdmit === true,
    }

    // ─── 6. Persistence Storage Evaluation ──────────────────────────────────
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynktrace-audit-persist-'))
    try {
      persistentStorage.configure({
        apiKeyHash: 'audit-key-hash',
        enabled: true,
        directory: tmpDir,
        maxEvents: 50,
        maxFileSizeBytes: 64 * 1024,
        eventTtlMs: 60_000,
      })
      await persistentStorage.init()
      for (let i = 0; i < 60; i++) {
        persistentStorage.persist({ eventId: `ev-${i}`, type: 'message', message: `m-${i}`, level: 'info', timestamp: Date.now() })
      }
      await persistentStorage.flush()
      const files = fs.readdirSync(tmpDir)
      // Inject corrupt lines into data file
      fs.appendFileSync(persistentStorage.dataFilePath, '{{{corrupt\n{}\n\x00\x01\x02\n')
      await persistentStorage.shutdown()

      persistentStorage.configure({
        apiKeyHash: 'audit-key-hash',
        enabled: true,
        directory: tmpDir,
        maxEvents: 50,
        maxFileSizeBytes: 64 * 1024,
        eventTtlMs: 60_000,
      })
      const replayed = await persistentStorage.init()
      await persistentStorage.discard(replayed.slice(0, 10))
      const afterDiscard = persistentStorage.getStats()
      await persistentStorage.shutdown()
      report.persistence = {
        filesCreated: files.length,
        replayedCount: replayed.length,
        totalDiscarded: afterDiscard.totalDiscarded,
        corruptLinesSurvived: replayed.length > 0 && replayed.length <= 60,
        passed: replayed.length > 0 && afterDiscard.totalDiscarded >= 10,
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }

    // ─── 7. Pressure & Backpressure Stress Test ─────────────────────────────
    srv.setDelay(500)
    await init({ apiKey: 'pv_test_audit_key_123456', debug: false, offlineQueue: false })
    const bpStart = performance.now()
    for (let i = 0; i < 5000; i++) {
      captureMessage(`bp-${i}`, 'info')
    }
    const emit5kMs = Number((performance.now() - bpStart).toFixed(2))
    const bpHealth = getHealth()
    srv.setDelay(0)
    await shutdown(1000)

    report.backpressure = {
      emit5kMs,
      queueSizeBounded: bpHealth.queueSize <= 2000,
      queueSize: bpHealth.queueSize,
      queueDropped: bpHealth.queueDropped,
      loadShedderShed: bpHealth.loadShedder.totalShed,
      passed: emit5kMs < 500 && bpHealth.queueSize <= 2000,
    }
  } finally {
    await shutdown(1000).catch(() => {})
    await srv.close()
    delete process.env.LYNKTRACE_ENDPOINT
  }

  report.processErrors = {
    uncaughtCount,
    unhandledCount,
    uncaughtErrors,
    unhandledErrors,
  }

  console.log(JSON.stringify(report, null, 2))
  if (uncaughtCount > 0 || unhandledCount > 0) {
    process.exitCode = 1
  }
}

runAudit().catch((err) => {
  console.error('AUDIT SCRIPT ERROR:', err)
  process.exit(1)
})
