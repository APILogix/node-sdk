import { before, after, afterEach, it } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import net from 'node:net'
import { gunzipSync } from 'node:zlib'
import { context, trace, ROOT_CONTEXT, SpanStatusCode } from '@opentelemetry/api'
import { init } from '../../src/core/init.js'
import { shutdown, flush, emergencyFlush } from '../../src/core/lifecycle.js'
import { client } from '../../src/core/client.js'
import { createContextStore, withContext } from '../../src/core/context.js'
import { processEventAsync } from '../../src/core/event-pipeline.js'
import { TEST_REMOTE_CONFIG } from '../fixtures/remote-config.js'
import { captureException } from '../../src/capture/captureException.js'
import { withSpan, startSpan, flushTracer } from '../../src/tracing/tracer.js'
import { wrapHandler } from '../../src/serverless/handler.js'
import { createDrizzleInstrumentation } from '../../src/instrumentation/drizzle.js'
import { getNormalizationStats } from '../../src/processors/normalizer.js'
import { errorDeduplicator } from '../../src/processors/deduplicator.js'
import { detectResources } from '../../src/utils/resource-detector.js'
import { instrumentExpress } from '../../src/instrumentation/express.js'
import { lynktraceFastifyPlugin } from '../../src/instrumentation/fastify.js'
import { RemoteConfigClient } from '../../src/core/remote-config-client.js'
import { TransportRouter } from '../../src/transport/transport-router.js'
import { SamplingEngine } from '../../src/core/sampling-engine.js'
import { OtelMetricsManager } from '../../src/metrics/otel-adapter.js'
import { resetProxyDispatcher, getProxyDispatcher } from '../../src/utils/proxy.js'
import { metrics } from '@opentelemetry/api'
import { DataPointType } from '@opentelemetry/sdk-metrics'
import type { SDKInitOptions } from '../../src/types/config.js'

let server: http.Server
let baseUrl: string
const wire: any[] = []
const env = { ...process.env }
let acknowledgements = 0

function config(): any {
  return {
    ...TEST_REMOTE_CONFIG,
    features: { ...TEST_REMOTE_CONFIG.features, tracing: true, errors: true, requestCapture: true, metrics: true },
    sampling: { ...TEST_REMOTE_CONFIG.sampling, traces: 1, spans: 1, requests: 1, messages: 1, events: 1, errors: 1, metrics: 1 },
    instrumentation: {
      ...TEST_REMOTE_CONFIG.instrumentation,
      http: false,
      https: false,
      fetch: false,
      axios: false,
      express: { enabled: false },
      fastify: { ...TEST_REMOTE_CONFIG.instrumentation.fastify, enabled: false }
    },
    transport: {
      ...TEST_REMOTE_CONFIG.transport,
      routes: Object.fromEntries(
        Object.entries(TEST_REMOTE_CONFIG.transport.routes).map(([name, route]) => [
          name,
          { ...route, url: `${baseUrl}/v1/${name}`, batchSize: 50, flushIntervalMs: 100, timeoutMs: 500 }
        ])
      )
    }
  }
}

before(async () => {
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => {
      if (req.url?.endsWith('/init')) {
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify({ success: true, projectId: 'test-project', environment: 'test', release: '1.0.0', config: config() }))
        return
      }
      const raw = Buffer.concat(chunks)
      const decoded = req.headers['content-encoding'] === 'gzip' ? gunzipSync(raw) : raw
      wire.push(...JSON.parse(decoded.toString()).events)
      acknowledgements++
      res.end('{}')
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  baseUrl = `http://127.0.0.1:${(server.address() as any).port}`
  process.env.SDK_BASE_URL = baseUrl
})
afterEach(async () => {
  await shutdown(2000)
  wire.length = 0
})
after(async () => {
  process.env = env
  server.closeAllConnections()
  await new Promise<void>((resolve) => server.close(() => resolve()))
})
const message = (id: string): any => ({ type: 'message', eventId: id, message: id, timestamp: Date.now() })
async function start(options: Partial<SDKInitOptions> = {}): Promise<void> {
  const initialized = await init({ apiKey: 'partial-fix-test', handleSignals: false, ...options })
  assert.ok(initialized, 'test SDK must initialize successfully')
}

it('F-37: configured shutdown budgets reach the transport flush and final drain', async () => {
  await start({ shutdownTimeoutMs: 20_000 })
  const router = TransportRouter.getInstance()!
  const originalFlush = router.flushAll.bind(router)
  const originalShutdown = router.shutdown.bind(router)
  const flushBudgets: number[] = []
  const shutdownBudgets: number[] = []
  router.flushAll = async (budget = 4000) => { flushBudgets.push(budget); await originalFlush(budget) }
  router.shutdown = async (budget = 4000) => { shutdownBudgets.push(budget); return originalShutdown(budget) }
  const result = await shutdown()
  assert.equal(result.timedOut, false)
  assert.ok(flushBudgets.some(budget => budget > 10_000 && budget <= 20_000), String(flushBudgets))
  assert.ok(shutdownBudgets.some(budget => budget > 10_000 && budget <= 20_000), String(shutdownBudgets))
})

it('zero-sampled errors leave lazy stacks untouched while fatal errors still reach the wire', async () => {
  await start()
  SamplingEngine.initialize({ ...TEST_REMOTE_CONFIG.sampling, errors: 0 })
  let stackReads = 0
  const error = new Error('zero-sampled-error')
  Object.defineProperty(error, 'stack', { configurable: true, get() {
    stackReads++
    return 'Error: zero-sampled-error\n    at worker (/app/worker.js:1:1)'
  } })
  captureException(error)
  assert.equal(stackReads, 0)
  captureException(new Error('fatal-sampling-bypass'), 'fatal')
  await flush()
  assert.equal(wire.filter(event => event.type === 'error' && event.message === 'zero-sampled-error').length, 0)
  assert.ok(wire.some(event => event.type === 'error' && event.message === 'fatal-sampling-bypass'))
})

it('F-11: beforeSend timeout drops events during cooldown and retries successfully after expiry', async (t) => {
  let calls = 0
  const beforeSend = (event: Record<string, unknown>) => {
    if (++calls === 1) return new Promise<null>(() => {})
    return { ...event, message: 'privacy-approved' }
  }
  await start({ beforeSend, beforeSendTimeoutMs: 5 })
  assert.equal(await processEventAsync(message('hang')), false)
  assert.equal(client.isBeforeSendHookDisabled(beforeSend), true)
  assert.equal(await processEventAsync(message('cooldown')), false)
  assert.equal(calls, 1)
  // Move the actual cooldown deadline into the past without changing pipeline time.
  const realNow = Date.now()
  const clock = t.mock.method(Date, 'now', () => realNow + 30_001)
  assert.equal(client.isBeforeSendHookDisabled(beforeSend), false)
  clock.mock.restore()
  assert.equal(await processEventAsync(message('recovered')), true)
  await flush()
  assert.deepEqual(
    wire.filter((e) => e.type === 'message').map((e) => e.message),
    ['privacy-approved']
  )
  assert.equal(calls, 2)
})

it('F-09: a remote-parented span exports a complete trace after grace rather than the orphan timeout', async () => {
  await start()
  const parent = { traceId: '1234567890abcdef1234567890abcdef', spanId: '1234567890abcdef', traceFlags: 1, isRemote: true }
  context.with(trace.setSpanContext(ROOT_CONTEXT, parent), () => {
    const span = startSpan('remote-server')
    span.end()
  })
  await flushTracer()
  await new Promise((resolve) => setTimeout(resolve, 300))
  await flush()
  const document = wire.find((e) => e.type === 'trace' && e.traceId === parent.traceId)
  assert.ok(document, 'trace must arrive without the 30s orphan timeout')
  assert.equal(document.isPartial, false)
  assert.equal(document.rootSpan.parentSpanId, parent.spanId)
})

it('F-10: a 200-span trace retains its 20-level tree in the decoded transport payload', async () => {
  await start()
  const root: any = { name: 'wire-root', spanId: 'root', startTime: Date.now(), duration: 10, children: [] }
  let current = root
  for (let i = 1; i < 20; i++) {
    const child = { name: `wire-level-${i}`, spanId: `level-${i}`, children: [] }
    current.children.push(child)
    current = child
  }
  for (let i = 20; i < 200; i++) root.children.push({ name: 'leaf', spanId: `leaf-${i}`, attributes: { password: 'private-value' }, children: [] })
  assert.equal(
    await processEventAsync({
      type: 'trace',
      eventId: 'wire-tree',
      traceId: 'abcdef1234567890abcdef1234567890',
      rootSpan: root,
      spanCount: 200,
      totalDuration: 10,
      isPartial: false
    } as any),
    true
  )
  await flush()
  const document = wire.find((e) => e.eventId === 'wire-tree')
  assert.ok(document)
  let count = 0
  const pending = [document.rootSpan]
  while (pending.length) {
    const node = pending.pop()
    count++
    for (const child of node.children) pending.push(child)
  }
  assert.equal(count, 200)
  current = document.rootSpan
  for (let i = 1; i < 20; i++) {
    current = current.children[0]
    assert.equal(current.name, `wire-level-${i}`)
  }
  assert.ok(!JSON.stringify(document).includes('private-value'))
})

it('F-19: exported metric payloads carry temporality, monotonicity, and histogram buckets', async () => {
  await start()
  const meter = metrics.getMeter('wire-semantics')
  meter.createCounter('wire.counter').add(3)
  meter.createUpDownCounter('wire.active').add(-2)
  meter.createHistogram('wire.bytes').record(128)
  await flush()
  const counter = wire.find((e) => e.metricName === 'wire.counter')
  const gauge = wire.find((e) => e.metricName === 'wire.active')
  const histogram = wire.find((e) => e.metricName === 'wire.bytes')
  assert.ok(counter)
  assert.ok(gauge)
  assert.ok(histogram)
  assert.equal(counter.isMonotonic, true)
  assert.equal(gauge.isMonotonic, false)
  assert.equal(gauge.metricType, 'gauge')
  assert.ok(['delta', 'cumulative'].includes(counter.temporality))
  assert.ok(Array.isArray(histogram.buckets.positiveCounts))
  assert.equal(histogram.count, 1)
})

it('F-13/F-15: telemetry and session IDs continue through repeated emergency flushes', async () => {
  await start({ exitOnUncaughtException: false })
  assert.equal(await processEventAsync(message('before-emergency')), true)
  await emergencyFlush(500)
  assert.equal(await processEventAsync(message('after-emergency')), true)
  await emergencyFlush(500)
  await flush()
  const events = wire.filter((e) => e.type === 'message')
  assert.deepEqual(
    events.map((e) => e.message),
    ['before-emergency', 'after-emergency']
  )
  assert.ok(events[0].sessionId)
  assert.equal(events[0].sessionId, events[1].sessionId)
})

it('F-14: callback, hidden-arity callback, and promise handlers acknowledge only after telemetry flush', async () => {
  await start()
  const handlers = [
    (_event: any, _ctx: any, cb: any) => {
      setTimeout(() => cb(null, 'callback-result'), 10)
    },
    (_event: any, _ctx: any, cb: any = () => {}) => {
      setTimeout(() => cb(null, 'callback-result'), 10)
    },
    (...args: any[]) => {
      setTimeout(() => args[2](null, 'callback-result'), 10)
    }
  ]
  for (const handler of handlers) {
    await processEventAsync(message(`handler-${handler.length}`))
    const before = acknowledgements
    let outerCalls = 0
    let callbackAck = false
    let callbackError: unknown
    let callbackValue: unknown
    const result = await wrapHandler(handler as any)({}, {}, (err: unknown, value: unknown) => {
      callbackError = err
      callbackValue = value
      callbackAck = acknowledgements > before
      outerCalls++
    })
    assert.equal(result, 'callback-result')
    assert.equal(outerCalls, 1)
    assert.equal(callbackError, null)
    assert.equal(callbackValue, 'callback-result')
    assert.equal(callbackAck, true, 'outer callback must follow the backend ACK')
  }
  assert.equal(await wrapHandler(async () => 'promise-result')({}, {}), 'promise-result')
  assert.equal(await wrapHandler(handlers[1] as any, { completionMode: 'callback' })({}, {}), 'callback-result')
})

it('F-21: Drizzle honors query capture, privacy, disable, re-enable, and teardown', async () => {
  await start()
  const inst = createDrizzleInstrumentation(true, { captureQueries: false })!
  inst.logger.logQuery("select 'private'", [])
  inst.disable()
  inst.logger.logQuery('disabled-query', [])
  inst.enable()
  inst.logger.logQuery('reenabled-query', [])
  inst.teardown()
  inst.logger.logQuery('teardown-query', [])
  const capture = createDrizzleInstrumentation(true, { captureQueries: true, captureParams: true }, { body: false } as any)!
  capture.logger.logQuery("select 'secret-literal'", ['secret-param'])
  await flushTracer()
  await flush()
  const spans = wire.filter((e) => e.type === 'span' && e.name === 'drizzle.query')
  assert.equal(spans.length, 3)
  assert.equal(spans[0].attributes['db.statement'], undefined)
  assert.equal(spans[1].attributes['db.statement'], undefined)
  assert.equal(spans[2].attributes['db.statement'], "select '?'")
  assert.ok(!JSON.stringify(spans).includes('secret-param'))
})

it('F-21: Drizzle query observations cannot overwrite an active parent span statement', async () => {
  await start()
  const capture = createDrizzleInstrumentation(true, { captureQueries: true })!
  await withSpan('drizzle-parent', async () => {
    trace.getActiveSpan()!.setAttribute('db.statement', 'host-owned-parent-value')
    capture.logger.logQuery("select 'secret-literal'", [])
    assert.equal((trace.getActiveSpan() as any).attributes['db.statement'], 'host-owned-parent-value')
  })
  await flushTracer()
  await flush()
  assert.ok(JSON.stringify(wire).includes('host-owned-parent-value'))
})

it('F-26: extension results need one normalization, and retained hook objects cannot mutate exported events', async () => {
  const retained: any[] = []
  const pass = (event: any) => {
    retained.push(event)
    return event
  }
  await start({
    plugins: [{ meta: { name: 'clone-regression', version: '1' }, processEvent: pass, beforeSend: pass }],
    eventProcessors: [pass],
    beforeSend: pass
  })
  const before = getNormalizationStats()
  assert.equal(await processEventAsync({ ...message('extensions'), context: { stable: 'original' } }), true)
  const after = getNormalizationStats()
  assert.equal(after.snapshots - before.snapshots, 4, 'one isolated input per hook, no repeated result snapshots')
  assert.equal(after.normalizations - before.normalizations, 6, 'base, four hook results, final privacy boundary')
  for (const event of retained) {
    event.context.stable = 'mutated-later'
  }
  await flush()
  assert.equal(wire.find((e) => e.eventId === 'extensions').context.stable, 'original')
})

it('F-31: Express 4 and 5 layer prototypes are restored by shutdown and patched again after reinit', async () => {
  for (const method of ['handle_request', 'handleRequest']) {
    for (let cycle = 0; cycle < 2; cycle++) {
      await start()
      const proto = { [method]: function original() {} }
      const original = proto[method]
      instrumentExpress({ router: { stack: [Object.create(proto)] } })
      assert.notEqual(proto[method], original)
      await shutdown(2000)
      assert.equal(proto[method], original)
    }
  }
})

it('F-32: resource attributes refresh after shutdown and reinitialization', async () => {
  process.env.AWS_REGION = 'ap-south-1'
  await start()
  assert.equal(detectResources('test')['cloud.region'], 'ap-south-1')
  await shutdown(2000)
  process.env.AWS_REGION = 'eu-west-2'
  await start()
  await processEventAsync(message('fresh-region'))
  await flush()
  assert.equal(detectResources('test')['cloud.region'], 'eu-west-2')
  delete process.env.AWS_REGION
})

it('F-33: a re-admitted error includes the occurrence count on the wire', async () => {
  await start()
  errorDeduplicator.configure({ suppressionWindowMs: 10 })
  const error: any = {
    type: 'error',
    eventId: 'dedup-first',
    message: 'counted',
    name: 'Error',
    severity: 'error',
    fingerprint: 'counted-error',
    timestamp: Date.now()
  }
  assert.equal(await processEventAsync(error), true)
  assert.equal(await processEventAsync({ ...error, eventId: 'dedup-second' }), false)
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(await processEventAsync({ ...error, eventId: 'dedup-third' }), true)
  await flush()
  assert.equal(wire.find((e) => e.eventId === 'dedup-third').occurrenceCount, 2)
})

it('F-34: handled errors preserve span status, while explicit unhandled errors mark ERROR', async () => {
  await start()
  await withSpan('handled-span', async () => {
    captureException(new Error('handled-default'))
    assert.notEqual((trace.getActiveSpan() as any).status.code, SpanStatusCode.ERROR)
    captureException(new Error('unhandled-explicit'), { handled: false })
    assert.equal((trace.getActiveSpan() as any).status.code, SpanStatusCode.ERROR)
  })
  await withSpan('context-inferred-unhandled', async () => {
    const store = createContextStore('context-error', 10, { extra: { handled: false } })
    withContext(store, () => {
      captureException(new Error('inferred-unhandled'))
      assert.equal((trace.getActiveSpan() as any).status.code, SpanStatusCode.ERROR)
    })
  })
})

it('F-35: Fastify never parses error JSON payloads larger than its 64KB cap', async (t) => {
  await start()
  const hooks: Record<string, Function> = {}
  lynktraceFastifyPlugin(
    {
      addHook: (name: string, handler: Function) => {
        hooks[name] = handler
      }
    } as any,
    {},
    () => {}
  )
  const parse = JSON.parse
  let parsedLarge = false
  t.mock.method(JSON, 'parse', (value: string, ...args: any[]) => {
    if (value.length > 65_536) parsedLarge = true
    return parse(value, ...args)
  })
  const request: any = { headers: {}, url: '/large-error', method: 'GET', id: 'large-error', raw: { socket: {} } }
  const reply: any = { statusCode: 500 }
  hooks.onRequest!(request, reply, () => {})
  const payload = JSON.stringify({ message: 'large', detail: 'x'.repeat(70_000) })
  let delivered: unknown
  hooks.onSend!(request, reply, payload, (_err: unknown, value: unknown) => {
    delivered = value
  })
  assert.equal(parsedLarge, false)
  assert.equal(delivered, payload)
})

it('F-36: path-prefixed control-plane base URLs retain their prefix', async () => {
  let requested: string | undefined
  const remote = new RemoteConfigClient({
    apiKey: 'prefix-test',
    baseUrl: `${baseUrl}/proxy/tenant/`,
    initRetries: 0,
    fetchImpl: async (url, options) => {
      requested = String(url)
      return fetch(url, options)
    }
  })
  assert.equal((await remote.initialize()).projectId, 'test-project')
  assert.equal(requested, `${baseUrl}/proxy/tenant/v1/init`)
})

it('F-38: both control-plane and telemetry travel through a real CONNECT proxy and NO_PROXY is honored', async () => {
  const saved = { ...process.env }
  const sockets = new Set<import('node:stream').Duplex>()
  const tunnels: string[] = []
  const proxy = http.createServer()
  proxy.on('connect', (req, socket, head) => {
    tunnels.push(req.url!)
    const upstream = net.connect((server.address() as any).port, '127.0.0.1', () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (head.length) upstream.write(head)
      socket.pipe(upstream)
      upstream.pipe(socket)
    })
    sockets.add(socket)
    sockets.add(upstream)
    socket.on('error', () => upstream.destroy())
    upstream.on('error', () => socket.destroy())
    socket.on('close', () => upstream.destroy())
    upstream.on('close', () => socket.destroy())
  })
  await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve))
  try {
    delete process.env.no_proxy
    delete process.env.NO_PROXY
    process.env.HTTP_PROXY = `http://127.0.0.1:${(proxy.address() as any).port}`
    process.env.SDK_BASE_URL = `http://lynktrace-proxy.invalid:${(server.address() as any).port}`
    await start()
    await processEventAsync(message('via-proxy'))
    await flush()
    assert.ok(tunnels.some((host) => host.startsWith('lynktrace-proxy.invalid:')))
    assert.ok(tunnels.some((host) => host.startsWith('127.0.0.1:')))
    assert.ok(wire.some((event) => event.eventId === 'via-proxy'))
    process.env.NO_PROXY = `.example.test:443,127.0.0.1:${(server.address() as any).port}`
    assert.equal(getProxyDispatcher(baseUrl), undefined)
    assert.equal(getProxyDispatcher('https://api.example.test'), undefined)
    assert.ok(getProxyDispatcher('http://api.example.test'))
  } finally {
    await shutdown(2000)
    resetProxyDispatcher()
    process.env = saved
    for (const socket of sockets) socket.destroy()
    await new Promise<void>((resolve) => proxy.close(() => resolve()))
  }
})

it('F-19/F-46: arbitrary histogram names use configured aggregation and OTel enforces cardinality', async () => {
  const manager = new OtelMetricsManager()
  try {
    manager.init({ service: 'test', release: '1', environment: 'test' } as any, { cardinalityLimit: 2, maxHistogramBuckets: 32 })
    manager.recordHistogram('http.server.request.bytes', 15, { route: 'one' })
    manager.recordHistogram('http.server.request.bytes', 30, { route: 'two' })
    manager.recordHistogram('http.server.request.bytes', 50, { route: 'three' })
    const result = await (manager as any).reader.collect()
    const histogram = result.resourceMetrics.scopeMetrics
      .flatMap((scope: any) => scope.metrics)
      .find((metric: any) => metric.descriptor.name === 'http.server.request.bytes')
    assert.equal(histogram.dataPointType, DataPointType.EXPONENTIAL_HISTOGRAM)
    assert.ok(histogram.dataPoints.length <= 3, 'at most the configured series and overflow series')
    assert.ok(histogram.dataPoints.some((p: any) => p.attributes['otel.metric.overflow'] === true))
  } finally {
    await manager.shutdown()
    metrics.disable()
  }
})
