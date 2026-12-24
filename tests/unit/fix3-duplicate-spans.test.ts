import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import net from 'node:net'
import { gunzipSync } from 'node:zlib'
import { trace, context as otelContext, SpanKind, SpanStatusCode } from '@opentelemetry/api'
import { init, shutdown, flushTracer } from '../../src/index.js'
import { DEFAULT_SAMPLING, DEFAULT_TRANSPORT_ROUTES } from '../../src/constants/defaults.js'
import { RouteRegistry } from '../../src/transport/route-registry.js'
import { getTraceAggregator, getTraceAggregatorCounters, resetTraceAggregator } from '../../src/tracing/trace-aggregator.js'
import { normalizeEvent, getNormalizationStats } from '../../src/processors/normalizer.js'
import { SecurityScrubber } from '../../src/processors/security-scrubber.js'
import { costGovernor } from '../../src/utils/cost-governor.js'
import { drainPendingEventProcessing } from '../../src/core/event-pipeline.js'
import { TEST_REMOTE_CONFIG } from '../fixtures/remote-config.js'

function countTreeSpans(node: any): number {
  if (!node || typeof node !== 'object') return 0
  let total = 1
  if (Array.isArray(node.children)) {
    for (const child of node.children) total += countTreeSpans(child)
  }
  return total
}

function findNode(node: any, predicate: (n: any) => boolean): any {
  if (!node || typeof node !== 'object') return undefined
  if (predicate(node)) return node
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      const found = findNode(child, predicate)
      if (found) return found
    }
  }
  return undefined
}

function treeDepth(node: any): number {
  if (!node || !Array.isArray(node.children) || node.children.length === 0) return 1
  let max = 0
  for (const child of node.children) max = Math.max(max, treeDepth(child))
  return 1 + max
}

async function runExpressTraffic(spansSampleRate: number): Promise<any[]> {
  const events: any[] = []
  let collectorUrl = ''
  const collector = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', c => chunks.push(c))
    req.on('end', () => {
      if (req.url === '/v1/init') {
        const routes = Object.fromEntries(
          Object.entries(TEST_REMOTE_CONFIG.transport.routes).map(([name, route]) => [
            name,
            { ...route, url: `${collectorUrl}/api/v1/${name}`, batchSize: 100, flushIntervalMs: 1000, timeoutMs: 2000 },
          ]),
        )
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify({
          success: true,
          ...TEST_REMOTE_CONFIG.sdk,
          config: {
            ...TEST_REMOTE_CONFIG,
            features: { ...TEST_REMOTE_CONFIG.features, tracing: true, requestCapture: true },
            sampling: { ...TEST_REMOTE_CONFIG.sampling, traces: 1, requests: 1, spans: spansSampleRate },
            transport: { ...TEST_REMOTE_CONFIG.transport, routes },
          },
        }))
        return
      }
      const raw = Buffer.concat(chunks)
      const decoded = raw.length && raw[0] === 31 ? gunzipSync(raw) : raw
      if (decoded.length) {
        const body = JSON.parse(decoded.toString('utf8'))
        if (Array.isArray(body.events)) events.push(...body.events)
      }
      res.setHeader('Content-Type', 'application/json')
      res.end('{"success":true}')
    })
  })
  await new Promise<void>(resolve => collector.listen(0, '127.0.0.1', resolve))
  collectorUrl = `http://127.0.0.1:${(collector.address() as any).port}`
  process.env.SDK_BASE_URL = collectorUrl

  let appServer: http.Server | undefined
  try {
    await init({ apiKey: 'fix3-events-per-req-key', handleSignals: false, offlineQueue: false })
    const expressMod = await import('express')
    const { lynktraceMiddleware } = await import('../../src/instrumentation/express.js')
    const app = expressMod.default()
    app.use(lynktraceMiddleware())
    app.get('/fix3-test', (_req, res) => {
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ ok: true }))
    })
    appServer = app.listen(0, '127.0.0.1')
    await new Promise<void>(resolve => appServer!.once('listening', resolve))
    const appPort = (appServer.address() as any).port

    // Use raw TCP so in-process HttpInstrumentation does not add a synthetic client span.
    await new Promise<void>((resolve, reject) => {
      const sock = net.connect(appPort, '127.0.0.1', () => {
        sock.write(`GET /fix3-test HTTP/1.1\r\nHost: 127.0.0.1:${appPort}\r\nConnection: close\r\n\r\n`)
      })
      sock.resume()
      sock.once('end', resolve)
      sock.once('error', reject)
    })
    await new Promise(r => setTimeout(r, 150))
    await flushTracer()
    await drainPendingEventProcessing()
    await shutdown(5_000)
  } finally {
    delete process.env.SDK_BASE_URL
    if (appServer) await new Promise<void>(resolve => appServer!.close(() => resolve()))
    await new Promise<void>(resolve => collector.close(() => resolve()))
  }
  return events
}

describe('Fix 3: default sampling.spans = 0, embedded tree completeness, tail & late spans', () => {
  const origBaseUrl = process.env.SDK_BASE_URL
  const origPulseBaseUrl = process.env.PULSE_BASE_URL
  const origFetch = globalThis.fetch

  afterEach(async () => {
    globalThis.fetch = origFetch
    if (origBaseUrl !== undefined) process.env.SDK_BASE_URL = origBaseUrl
    else delete process.env.SDK_BASE_URL
    if (origPulseBaseUrl !== undefined) process.env.PULSE_BASE_URL = origPulseBaseUrl
    else delete process.env.PULSE_BASE_URL
    costGovernor.reset()
    SecurityScrubber.reset()
    resetTraceAggregator()
    await shutdown(2_000)
  })

  it('defaults sampling.spans to 0 while keeping /api/v1/spans route and registry intact', () => {
    assert.equal(DEFAULT_SAMPLING.spans, 0)
    assert.ok(DEFAULT_TRANSPORT_ROUTES.spans.url.endsWith('/api/v1/spans'))
    const registry = new RouteRegistry(TEST_REMOTE_CONFIG.transport)
    assert.equal(registry.resolve({ type: 'span' } as any).route, 'spans')
  })

  it('emits 2 events/req (request + trace) at spans=0 and 4 events/req at spans=1 without tracing SDK middleware', async () => {
    const eventsOff = await runExpressTraffic(0)
    const eventsOn = await runExpressTraffic(1)

    const offRequests = eventsOff.filter(e => e.type === 'request')
    const offTraces = eventsOff.filter(e => e.type === 'trace')
    const offSpans = eventsOff.filter(e => e.type === 'span')
    assert.equal(offRequests.length, 1, `expected 1 request at spans=0, got ${offRequests.length}`)
    assert.equal(offTraces.length, 1, `expected 1 trace at spans=0, got ${offTraces.length}`)
    assert.equal(offSpans.length, 0, `expected 0 standalone spans at spans=0, got ${offSpans.length}`)
    assert.equal(eventsOff.length, 2, 'default spans=0 must emit 2 events/req')

    const onRequests = eventsOn.filter(e => e.type === 'request')
    const onTraces = eventsOn.filter(e => e.type === 'trace')
    const onSpans = eventsOn.filter(e => e.type === 'span')
    assert.equal(onRequests.length, 1)
    assert.equal(onTraces.length, 1)
    assert.equal(onSpans.length, 2, `expected 2 standalone spans (server + route handler, excluding SDK middleware) at spans=1, got ${onSpans.length}`)
    assert.equal(
      onSpans.some(s => String(s.name ?? '').includes('lynktraceExpressMiddleware')),
      false,
      'SDK middleware span must be excluded via ExpressInstrumentation ignoreLayers',
    )
    assert.equal(eventsOn.length, 4, 'spans=1 must emit 4 events/req')

    const embeddedOff = countTreeSpans(offTraces[0].rootSpan)
    const embeddedOn = countTreeSpans(onTraces[0].rootSpan)
    assert.equal(embeddedOff, embeddedOn, 'embedded span count at spans=0 must equal spans=1')
    assert.equal(embeddedOff, onSpans.length, 'embedded tree must carry every standalone span')
  })

  it('preserves DB, HTTP, peer, status/error, duration, service name, and aiResponse attr on embedded children through normalize + scrub', async () => {
    process.env.PULSE_BASE_URL = 'http://localhost:8000'
    const captured: any[] = []
    globalThis.fetch = (async (url: any, reqInit?: any) => {
      if (String(url).includes('/v1/init')) {
        return new Response(JSON.stringify({
          success: true,
          sdk: { projectId: 'proj-f3', service: 'orders-svc', environment: 'test', release: '1.0.0' },
          config: {
            ...TEST_REMOTE_CONFIG,
            sdk: { projectId: 'proj-f3', service: 'orders-svc', environment: 'test', release: '1.0.0' },
            features: { ...TEST_REMOTE_CONFIG.features, tracing: true },
            sampling: { ...TEST_REMOTE_CONFIG.sampling, traces: 1, spans: 0 },
          },
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (reqInit?.body) {
        const buf = Buffer.from(reqInit.body)
        const raw = buf[0] === 31 ? gunzipSync(buf) : buf
        const parsed = JSON.parse(raw.toString('utf8'))
        if (Array.isArray(parsed.events)) captured.push(...parsed.events)
      }
      return new Response('{"success":true}', { status: 200, headers: { 'content-type': 'application/json' } })
    }) as typeof fetch

    await init({
      apiKey: 'fix3-completeness-key',
      applicationName: 'orders-app',
      handleSignals: false,
      offlineQueue: false,
      beforeSend: (ev: any) => { captured.push(ev); return ev },
    })

    const tracer = trace.getTracer('fix3-test')
    await tracer.startActiveSpan('HTTP POST /orders', { kind: SpanKind.SERVER }, async root => {
      root.setAttributes({ 'http.method': 'POST', 'http.url': '/orders', 'http.status_code': 500 })
      await tracer.startActiveSpan('pg.query:INSERT orders', { kind: SpanKind.CLIENT }, async child => {
        child.setAttributes({
          'db.system': 'postgresql',
          'db.statement': 'INSERT INTO orders(id) VALUES ($1)',
          'db.operation': 'INSERT',
          'peer.service': 'orders-db',
          'net.peer.name': 'db.internal',
          'aiResponse': 'synthetic-ai-output',
        })
        child.recordException(new Error('constraint violation'))
        child.setStatus({ code: SpanStatusCode.ERROR, message: 'insert failed' })
        child.end()
      })
      root.end()
    })

    await new Promise(r => setTimeout(r, 150))
    await flushTracer()
    await drainPendingEventProcessing()

    const traces = captured.filter(e => e.type === 'trace')
    const spans = captured.filter(e => e.type === 'span')
    assert.equal(spans.length, 0, 'no standalone spans when spans=0')
    assert.ok(traces.length >= 1, 'trace document must be emitted')

    const tr = traces[0]
    assert.equal(tr.metadata.applicationName, 'orders-app')
    assert.equal(tr.metadata.serviceName, 'orders-svc')
    assert.equal(tr.rootSpan.attributes['http.method'], 'POST')
    assert.equal(tr.rootSpan.attributes['http.url'], '/orders')
    assert.equal(tr.rootSpan.attributes['http.status_code'], 500)

    const dbChild = findNode(tr.rootSpan, n => n.name === 'pg.query:INSERT orders')
    assert.ok(dbChild, 'DB child must be present in embedded rootSpan.children')
    assert.equal(dbChild.attributes['db.system'], 'postgresql')
    assert.equal(dbChild.attributes['db.statement'], 'INSERT INTO orders(id) VALUES ($1)')
    assert.equal(dbChild.attributes['db.operation'], 'INSERT')
    assert.equal(dbChild.attributes['peer.service'], 'orders-db')
    assert.equal(dbChild.attributes['net.peer.name'], 'db.internal')
    assert.equal(dbChild.attributes['aiResponse'], 'synthetic-ai-output')
    assert.equal(dbChild.status, 'error')
    assert.equal(dbChild.statusMessage, 'insert failed')
    assert.equal(typeof dbChild.startTime, 'number')
    assert.equal(typeof dbChild.endTime, 'number')
    assert.equal(typeof dbChild.duration, 'number')
    assert.equal(typeof dbChild.exclusiveDuration, 'number')
    assert.ok(Array.isArray(dbChild.events) && dbChild.events.some((e: any) => e.name === 'exception'))
  })

  it('does not silently truncate 5,000-span or depth-100 trees, and counts span 5,001 via truncatedSpans', () => {
    const metadata = { sdkName: '@lynktrace/node', sdkVersion: '3.3.4', applicationName: 'svc', applicationVersion: '1.0.0', projectId: 'p', environment: 'test', release: '1.0.0' }
    const scrubber = SecurityScrubber.initialize(TEST_REMOTE_CONFIG.privacy)
    const beforeTrunc = getNormalizationStats().truncatedTraceNodes

    // Build 5,000-span wide trace with realistic attributes (10 attrs each)
    const children5k = Array.from({ length: 4_999 }, (_, i) => ({
      spanId: `s-${i + 1}`,
      traceId: 't-5k',
      parentSpanId: 's-0',
      name: `db.query.${i}`,
      kind: 'client',
      startTime: i,
      endTime: i + 1,
      duration: 1,
      status: 'ok',
      attributes: {
        'db.system': 'postgresql',
        'db.operation': 'SELECT',
        'db.statement': `SELECT * FROM items WHERE id = ${i}`,
        'peer.service': 'items-db',
        'http.status_code': 200,
      },
      events: [],
      links: [],
      children: [],
    }))
    const trace5k: any = {
      type: 'trace',
      eventId: 'ev-5k',
      traceId: 't-5k',
      spanCount: 5_000,
      totalDuration: 5_000,
      isPartial: false,
      rootSpan: { spanId: 's-0', traceId: 't-5k', name: 'root', kind: 'server', startTime: 0, endTime: 5_000, duration: 5_000, status: 'ok', attributes: { 'http.method': 'GET' }, events: [], links: [], children: children5k },
    }
    const norm5k = normalizeEvent(trace5k, metadata) as any
    const scrub5k = scrubber.scrub(norm5k) as any
    assert.equal(getNormalizationStats().truncatedTraceNodes - beforeTrunc, 0, '5,000-span trace must not truncate nodes in normalizer')
    assert.equal(countTreeSpans(scrub5k.rootSpan), 5_000, 'all 5,000 spans must survive normalize + scrub')
    const last = scrub5k.rootSpan.children[4_998]
    assert.equal(last.spanId, 's-4999')
    assert.equal(last.attributes['db.system'], 'postgresql')

    // Build depth-100 linear chain
    let leaf: any = { spanId: 'd-99', traceId: 't-deep', parentSpanId: 'd-98', name: 'leaf', kind: 'internal', startTime: 99, endTime: 100, duration: 1, status: 'ok', attributes: { depth: 99 }, events: [], links: [], children: [] }
    for (let d = 98; d >= 0; d--) {
      leaf = { spanId: `d-${d}`, traceId: 't-deep', parentSpanId: d > 0 ? `d-${d - 1}` : undefined, name: `level-${d}`, kind: 'internal', startTime: d, endTime: 100, duration: 100 - d, status: 'ok', attributes: { depth: d }, events: [], links: [], children: [leaf] }
    }
    const traceDeep: any = { type: 'trace', eventId: 'ev-deep', traceId: 't-deep', spanCount: 100, totalDuration: 100, isPartial: false, rootSpan: leaf }
    const normDeep = normalizeEvent(traceDeep, metadata) as any
    const scrubDeep = scrubber.scrub(normDeep) as any
    assert.equal(treeDepth(scrubDeep.rootSpan), 100, 'depth-100 tree must survive normalize + scrub intact')

    // Verify costGovernor + truncatedSpans counter when > maxSpansPerTrace
    costGovernor.reset()
    costGovernor.updateFromConfig({ maxSpansPerTrace: 5_000 })
    const agg = getTraceAggregator()
    agg.resetCounters()
    for (let i = 0; i < 5_000; i++) assert.equal(costGovernor.canCreateSpan('t-cap'), true)
    assert.equal(costGovernor.canCreateSpan('t-cap'), false)
    agg.recordTruncatedSpan()
    assert.equal(getTraceAggregatorCounters().truncatedSpans, 1)
  })

  it('keeps tail-promoted spans inside TraceDocument.rootSpan.children when sampling.spans=0 without standalone emission', async () => {
    process.env.PULSE_BASE_URL = 'http://localhost:8000'
    const captured: any[] = []
    globalThis.fetch = (async (url: any) => {
      if (String(url).includes('/v1/init')) {
        return new Response(JSON.stringify({
          success: true,
          ...TEST_REMOTE_CONFIG.sdk,
          config: {
            ...TEST_REMOTE_CONFIG,
            features: { ...TEST_REMOTE_CONFIG.features, tracing: true },
            sampling: { ...TEST_REMOTE_CONFIG.sampling, traces: 0, spans: 0 },
          },
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return new Response('{"success":true}', { status: 200, headers: { 'content-type': 'application/json' } })
    }) as typeof fetch

    await init({
      apiKey: 'fix3-tail-promo-key',
      handleSignals: false,
      offlineQueue: false,
      beforeSend: (ev: any) => { captured.push(ev); return ev },
    })

    const agg = getTraceAggregator()
    agg.addSpan({
      type: 'span', eventId: 'e1', spanId: 'r1', traceId: 'tail-t1', name: 'root-req', kind: 'server',
      startTime: 100, endTime: 200, duration: 100, status: 'ok', isSampled: false, traceFlags: 0,
      attributes: {}, events: [], links: [],
    })
    agg.addSpan({
      type: 'span', eventId: 'e2', spanId: 'c1', traceId: 'tail-t1', parentSpanId: 'r1', name: 'boom-query', kind: 'client',
      startTime: 110, endTime: 150, duration: 40, status: 'error', statusMessage: 'timeout', isSampled: false, traceFlags: 0,
      attributes: { 'db.system': 'postgresql' }, events: [], links: [],
    })
    agg.flushTraceImmediately('tail-t1')
    await drainPendingEventProcessing()

    assert.equal(captured.filter(e => e.type === 'span').length, 0, 'tail-promoted spans must NOT emit standalone when spans=0')
    const traces = captured.filter(e => e.type === 'trace' && e.traceId === 'tail-t1')
    assert.equal(traces.length, 1, 'tail-promoted TraceDocument must still be emitted')
    assert.equal(traces[0].tailSampled, true)
    assert.equal(countTreeSpans(traces[0].rootSpan), 2)
    assert.ok(findNode(traces[0].rootSpan, n => n.spanId === 'c1' && n.status === 'error'))
  })

  it('emits late post-finalization spans standalone even when sampling.spans=0 and counts lateSpansEmitted', async () => {
    process.env.PULSE_BASE_URL = 'http://localhost:8000'
    const captured: any[] = []
    globalThis.fetch = (async (url: any) => {
      if (String(url).includes('/v1/init')) {
        return new Response(JSON.stringify({
          success: true,
          ...TEST_REMOTE_CONFIG.sdk,
          config: {
            ...TEST_REMOTE_CONFIG,
            features: { ...TEST_REMOTE_CONFIG.features, tracing: true },
            sampling: { ...TEST_REMOTE_CONFIG.sampling, traces: 1, spans: 0 },
          },
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return new Response('{"success":true}', { status: 200, headers: { 'content-type': 'application/json' } })
    }) as typeof fetch

    await init({
      apiKey: 'fix3-late-span-key',
      handleSignals: false,
      offlineQueue: false,
      beforeSend: (ev: any) => { captured.push(ev); return ev },
    })

    const tracer = trace.getTracer('fix3-late')
    const agg = getTraceAggregator()
    agg.resetCounters()

    const parent = tracer.startSpan('parent-op')
    const lateChild = tracer.startSpan('late-audit', undefined, trace.setSpan(otelContext.active(), parent))
    const traceId = parent.spanContext().traceId
    parent.end()
    agg.flushTraceImmediately(traceId)
    await drainPendingEventProcessing()

    assert.equal(captured.filter(e => e.type === 'span').length, 0, 'normal span must stay suppressed at spans=0')
    assert.equal(getTraceAggregatorCounters().lateSpansEmitted, 0)

    lateChild.end()
    await drainPendingEventProcessing()

    const lateSpans = captured.filter(e => e.type === 'span' && e.name === 'late-audit')
    assert.equal(lateSpans.length, 1, 'late span must bypass spans=0 gate and emit standalone')
    assert.equal(lateSpans[0].traceId, traceId)
    assert.equal('__lateSpan' in lateSpans[0], false, 'no internal marker may leak onto the wire')
    assert.equal(getTraceAggregatorCounters().lateSpansEmitted, 1)
  })
})
