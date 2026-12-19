import { it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { constants } from 'node:perf_hooks'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseStack } from '../../src/processors/stack-parser.js'
import { normalizeEvent, snapshotEvent } from '../../src/processors/normalizer.js'
import { SecurityScrubber } from '../../src/processors/security-scrubber.js'
import { DEFAULT_PRIVACY } from '../../src/constants/defaults.js'
import { TransportEventQueue } from '../../src/transport/transport-event-queue.js'
import { EventQueue } from '../../src/transport/queue.js'
import { TransportRouter } from '../../src/transport/transport-router.js'
import { BatchManager } from '../../src/transport/batch-manager.js'
import { HealthMonitor } from '../../src/transport/health-monitor.js'
import { QuotaController } from '../../src/core/quota-controller.js'
import { decodeGcKind } from '../../src/subsystems/runtime-metrics-subsystem.js'
import { CardinalityGovernor } from '../../src/utils/cardinality-governor.js'
import { NonBlockingStreamWriter, setLogger } from '../../src/utils/logger.js'
import { requireWithDiagnostics } from '../../src/utils/lazy-require.js'
import { detectResourcesAsync, resetResourceCache } from '../../src/utils/resource-detector.js'
import { PersistentStorage } from '../../src/storage/persistent-storage.js'
import { SessionManager } from '../../src/session/session-manager.js'
import { LynkTraceMetricReader } from '../../src/metrics/pulse-metric-reader.js'
import { AggregationTemporality, DataPointType } from '@opentelemetry/sdk-metrics'
import type { SDKEvent } from '../../src/types/event.js'

afterEach(() => {
  SecurityScrubber.reset()
  resetResourceCache()
})
const event = (id: string): SDKEvent => ({ type: 'message', eventId: id, timestamp: Date.now(), message: id }) as SDKEvent

it('F-02: parsing a lazy Error twice preserves a nonempty stack and restores the host formatter', () => {
  const original = Error.prepareStackTrace
  const error = new Error('stack regression')
  const first = parseStack(undefined, error)
  assert.ok(first.length)
  assert.match(error.stack!, /^Error: stack regression\n\s+at /)
  assert.ok(parseStack(undefined, error).length)
  assert.equal(Error.prepareStackTrace, original)
})

it('F-03: empty and throwing HALF_OPEN pumps release the probe; the next batch heals the route', async (t) => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const health = new HealthMonitor(['events'])
  const queue = new TransportEventQueue({ route: 'events', maxSize: 20, criticalReserve: 0, priority: 'normal', overflowStrategy: 'drop_newest' })
  const manager = new BatchManager({
    route: 'events',
    queue,
    healthMonitor: health,
    connectionManager: { acquire: async () => ({ release() {} }), maxForRoute: () => 2 } as any,
    definition: { route: 'events', method: 'POST', contentType: 'application/json', url: 'http://example.test' },
    fetchImpl: async () => new Response('{}'),
    apiKey: 'test',
    maxBatchSize: 1,
    minBatchSize: 1,
    maxWaitTimeMs: 10_000,
    maxPayloadBytes: 100_000,
    socketTimeoutMs: 200,
    keepAlive: true,
    retry: { enabled: false, maxRetries: 0, backoff: 'fixed', baseDelayMs: 1 }
  })
  for (let i = 0; i < 10; i++) health.recordFailure('events')
  assert.equal(health.getSnapshot('events').circuitState, 'OPEN')
  now += 2000
  ;(manager as any).pump()
  assert.equal(health.canSend('events'), true)
  health.cancelProbe('events')
  queue.enqueue(event('probe'))
  const drainForSendByBytes = queue.drainForSendByBytes.bind(queue)
  queue.drainForSendByBytes = () => {
    throw new Error('drain failure')
  }
  assert.throws(() => (manager as any).pump(), /drain failure/)
  assert.equal(health.canSend('events'), true)
  health.cancelProbe('events')
  queue.drainForSendByBytes = drainForSendByBytes
  await manager.flush(300)
  assert.equal(manager.getStats().totalSent, 1)
  assert.equal(health.getSnapshot('events').circuitState, 'CLOSED')
  const connections = (manager as any).options.connectionManager
  const acquire = connections.acquire
  for (const failure of [async () => null, async () => { throw new Error('acquisition failure') }]) {
    for (let i = 0; i < 10; i++) health.recordFailure('events')
    now += 2000
    queue.enqueue(event('acquisition-retry'))
    connections.acquire = failure
    await manager.flush(100)
    assert.equal(health.canSend('events'), true, 'failed acquisition must release the HALF_OPEN permit')
    health.cancelProbe('events')
    connections.acquire = acquire
    queue.enqueue(event('healthy-after-acquisition-failure'))
    await manager.flush(100)
    assert.equal(health.getSnapshot('events').circuitState, 'CLOSED')
  }
  for (let i = 0; i < 10; i++) health.recordFailure('events')
  now += 2000
  ;(manager as any).options.maxPayloadBytes = 1
  queue.enqueue(event('oversized-probe'))
  await manager.flush(100)
  assert.equal(manager.getStats().totalDropped, 1)
  assert.equal(health.canSend('events'), true, 'serialization drops must release the HALF_OPEN permit')
  health.cancelProbe('events')
  ;(manager as any).options.maxPayloadBytes = 100_000
  queue.enqueue(event('healthy-after-serialization-drop'))
  await manager.flush(100)
  assert.equal(health.getSnapshot('events').circuitState, 'CLOSED')
  await manager.shutdown(50)
})

it('F-04: GCE obtains region from authenticated metadata and ignores unavailable or oversized metadata', async () => {
  const env = { ...process.env }
  try {
    for (const key of ['AWS_REGION', 'AWS_DEFAULT_REGION', 'GOOGLE_CLOUD_REGION', 'CLOUD_RUN_REGION', 'OTEL_RESOURCE_ATTRIBUTES'])
      delete process.env[key]
    delete process.env.K_SERVICE
    process.env.GOOGLE_CLOUD_PROJECT = 'gce-test'
    const resource = await detectResourcesAsync('test', async (url, options) => {
      assert.equal(String(url), 'http://metadata.google.internal/computeMetadata/v1/instance/zone')
      assert.equal(new Headers(options?.headers).get('metadata-flavor'), 'Google')
      return new Response('projects/123/zones/asia-south1-a', { headers: { 'Metadata-Flavor': 'Google' } })
    })
    assert.equal(resource['cloud.region'], 'asia-south1')
    resetResourceCache()
    assert.equal(
      (await detectResourcesAsync('test', async () => new Response('x'.repeat(2048), { headers: { 'Metadata-Flavor': 'Google' } })))['cloud.region'],
      undefined
    )
    resetResourceCache()
    const start = Date.now()
    assert.equal((await detectResourcesAsync('test', async () => new Promise(() => {})))['cloud.region'], undefined)
    assert.ok(Date.now() - start < 1000)
  } finally {
    process.env = env
  }
})

it('F-13/F-37: crash snapshots preserve queued events and flush respects a short caller budget', async () => {
  const queue = new TransportEventQueue({ route: 'events', maxSize: 20, criticalReserve: 0, priority: 'normal', overflowStrategy: 'drop_newest' })
  const manager = new BatchManager({
    route: 'events',
    queue,
    healthMonitor: new HealthMonitor(['events']),
    connectionManager: { acquire: async () => ({ release() {} }), maxForRoute: () => 1 } as any,
    definition: { route: 'events', method: 'POST', contentType: 'application/json', url: 'http://example.test' },
    fetchImpl: async (_url, options) =>
      new Promise((_resolve, reject) => {
        options?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
      }),
    apiKey: 'test',
    maxBatchSize: 10,
    minBatchSize: 10,
    maxWaitTimeMs: 10_000,
    maxPayloadBytes: 100_000,
    socketTimeoutMs: 5000,
    keepAlive: true,
    retry: { enabled: false, maxRetries: 0, backoff: 'fixed', baseDelayMs: 1 }
  })
  queue.enqueue(event('retained'))
  assert.equal(manager.drainForExit(true)[0]!.eventId, 'retained')
  assert.equal(queue.size(), 1)
  const keepAlive = setInterval(() => {}, 1000)
  try {
    const start = Date.now()
    await manager.flush(25)
    assert.ok(Date.now() - start < 500, 'flush must not wait for the old 4000ms deadline')
    assert.equal(manager.drainForExit(true)[0]!.eventId, 'retained')
  } finally {
    await manager.shutdown(100)
    clearInterval(keepAlive)
  }
})

it('F-08: synchronous ESM loading failures produce actionable diagnostics for public factories', () => {
  const messages: string[] = []
  setLogger({
    debug() {},
    info() {},
    warn() {},
    error: (message) => {
      messages.push(message)
    }
  })
  try {
    const error = Object.assign(new Error('unsupported'), { code: 'ERR_REQUIRE_ESM' })
    assert.throws(
      () =>
        requireWithDiagnostics(() => {
          throw error
        }, './instrumentation/graphql.js'),
      (e) => e === error
    )
    assert.match(messages.join(' '), /graphql.*Node.js/)
    assert.match(messages.join(' '), /20.19.0/)
  } finally {
    setLogger(null as any)
  }
})

it('F-10: a 20-level, 200-span tree survives snapshot, normalize, scrub, and queue admission with PII removed', () => {
  const root: any = { spanId: 'root', name: 'root', children: [] }
  let parent = root
  for (let depth = 1; depth < 20; depth++) {
    const child = { spanId: `depth-${depth}`, name: `level-${depth}`, children: [] }
    parent.children.push(child)
    parent = child
  }
  for (let i = 20; i < 200; i++)
    root.children.push({
      spanId: `leaf-${i}`,
      name: 'leaf',
      attributes: { password: 'hidden-value', a: 'a', b: 'b', c: 'c', d: 'd', e: 'e' },
      children: []
    })
  const scrubber = SecurityScrubber.initialize(DEFAULT_PRIVACY)
  const result = scrubber.scrub(
    normalizeEvent(snapshotEvent({ ...event('tree'), type: 'trace', rootSpan: root, spanCount: 200 } as any), {} as any)
  ) as any
  let count = 0
  const pending = [result.rootSpan]
  while (pending.length) {
    const node = pending.pop()
    count++
    for (const child of node.children) pending.push(child)
  }
  assert.equal(count, 200)
  parent = result.rootSpan
  for (let i = 1; i < 20; i++) {
    parent = parent.children[0]
    assert.equal(parent.name, `level-${i}`)
  }
  assert.ok(!JSON.stringify(result).includes('hidden-value'))
  const queue = new TransportEventQueue({ route: 'traces', maxSize: 10, criticalReserve: 0, priority: 'normal', overflowStrategy: 'drop_newest' })
  assert.equal(queue.enqueue(result), true)
  assert.equal(queue.drain(1)[0], result)
})

it('F-19: metric event conversion preserves sum monotonicity, temporality, explicit and exponential buckets', () => {
  const reader = new LynkTraceMetricReader({}) as any
  const metric = (type: number, value: any, extra = {}) => ({
    descriptor: { name: 'custom.bytes', unit: 'By' },
    aggregationTemporality: AggregationTemporality.DELTA,
    dataPointType: type,
    dataPoints: [{ value, attributes: {} }],
    ...extra
  })
  for (const monotonic of [true, false]) {
    const point = reader.processMetricData(metric(DataPointType.SUM, 7, { isMonotonic: monotonic }))[0]
    const wire = reader.dataPointToEvent(point)
    assert.equal(wire.metricType, monotonic ? 'counter' : 'gauge')
    assert.equal(wire.temporality, 'delta')
    assert.equal(wire.isMonotonic, monotonic)
  }
  const point = reader.processMetricData(metric(DataPointType.HISTOGRAM, { count: 2, sum: 5, buckets: { boundaries: [3], counts: [1, 1] } }))[0]
  assert.deepEqual(reader.dataPointToEvent(point).buckets.boundaries, [3])
  const exp = reader.processMetricData(
    metric(DataPointType.EXPONENTIAL_HISTOGRAM, { count: 1, sum: 2, scale: 2, positive: { offset: 1, bucketCounts: [1] }, zeroCount: 0 })
  )[0]
  assert.deepEqual(reader.dataPointToEvent(exp).buckets.positiveCounts, [1])
})

it('F-20: every supported GC kind matches the running Node perf_hooks constants', () => {
  assert.equal(decodeGcKind(constants.NODE_PERFORMANCE_GC_MAJOR), 'mark_sweep_compact')
  assert.equal(decodeGcKind(constants.NODE_PERFORMANCE_GC_MINOR), 'scavenge')
  assert.equal(decodeGcKind(constants.NODE_PERFORMANCE_GC_INCREMENTAL), 'incremental')
  assert.equal(decodeGcKind(constants.NODE_PERFORMANCE_GC_WEAKCB), 'weak_callback')
})

it('F-22: successful ACKs clear only their own quota bucket, including untagged and errors ACKs', () => {
  const quota = new QuotaController()
  try {
    quota.inspectResponse(429, { 'Retry-After': '60' }, 'logs')
    quota.inspectResponse(429, { 'Retry-After': '60' }, 'metrics')
    quota.inspectResponse(200, {}, 'logs')
    assert.equal(quota.isExhausted('logs'), false)
    for (const route of [undefined, 'errors']) {
      quota.inspectResponse(200, {}, route)
      assert.equal(quota.isExhausted('metrics'), true)
    }
  } finally {
    quota.destroy()
  }
})

it('F-23: all built CommonJS modules retain use strict as their first directive', () => {
  const root = join(process.cwd(), 'dist', 'cjs')
  const files = readdirSync(root, { recursive: true }).filter((file) => String(file).endsWith('.js'))
  assert.ok(files.length > 100)
  for (const file of files) assert.match(readFileSync(join(root, String(file)), 'utf8'), /^(?:"use strict"|'use strict');/, String(file))
})

it('F-24: the router can drain 100,000 queued events without spreading arguments', () => {
  const events = Array.from({ length: 100_000 }, (_, i) => event(String(i)))
  const fake = { queues: new Map([['events', { size: () => events.length, drain: () => events }]]) }
  const drained = TransportRouter.prototype.drainAllQueues.call(fake as any)
  assert.equal(drained.length, 100_000)
  assert.equal(drained[99_999]!.eventId, '99999')
})

it('F-25: clearing an EventQueue retains its configured capacity', () => {
  const queue = new EventQueue(10)
  queue.add(event('before') as any)
  queue.clear()
  for (let i = 0; i < 50; i++) queue.add(event(String(i)) as any)
  assert.ok(queue.size() <= 10)
})

it('F-27: normalizer and scrubber truncation never leave lone UTF-16 surrogates', () => {
  const text = 'x' + '😀'.repeat(40_000)
  const normalized = normalizeEvent({ ...event('unicode'), message: text } as any, {} as any) as any
  const scrubber = SecurityScrubber.initialize(DEFAULT_PRIVACY)
  for (const value of [normalized.message, scrubber.scrubValue(text)]) assert.equal(String(value).isWellFormed(), true)
})

it('F-15: sessions count errors once per session and compute crash-free rate without timers', () => {
  const manager = new SessionManager()
  manager.recordActivity()
  manager.recordError()
  manager.recordError()
  assert.equal(manager.getCrashFreeRate(), 0)
  manager.endSession()
  manager.recordActivity()
  assert.equal(manager.getCrashFreeRate(), 0.5)
  assert.equal(manager.getSessionHealth().crashedSessions, 1)
})

it('F-43: cardinality dimension retention is independent of insertion order', () => {
  const governor = new CardinalityGovernor({ maxDimensionsPerMetric: 2 })
  assert.deepEqual(governor.sanitizeAttributes('m', { z: '3', a: '1', b: '2' }), governor.sanitizeAttributes('m', { b: '2', a: '1', z: '3' }))
})

it('F-45: stream close and error release backpressure for every writer and replacement streams', () => {
  let stream: any = new EventEmitter()
  stream.write = () => false
  const writer = new NonBlockingStreamWriter(() => stream)
  const second = new NonBlockingStreamWriter(() => stream)
  for (const w of [writer, second]) {
    w.write('first')
    w.write('queued')
  }
  stream.emit('close')
  assert.equal(writer.getBufferSize(), 0)
  assert.equal(second.getBufferSize(), 0)
  const written: string[] = []
  stream = new EventEmitter()
  stream.write = (line: string) => {
    written.push(line)
    return true
  }
  writer.write('recovered')
  assert.deepEqual(written, ['recovered\n'])
  stream.write = () => false
  writer.write('blocked')
  writer.write('buffered')
  stream.emit('error', Object.assign(new Error('broken pipe'), { code: 'EPIPE' }))
  assert.equal(writer.getBufferSize(), 0)
  writer.write('old-stream-blocked')
  writer.write('old-stream-queued')
  const previous = stream
  stream = new EventEmitter()
  stream.write = (line: string) => { written.push(line); return true }
  writer.write('replacement-without-close')
  previous.emit('close')
  assert.equal(writer.getBufferSize(), 0)
  assert.deepEqual(written.slice(-2), ['old-stream-queued\n', 'replacement-without-close\n'])
})

it('F-47: flushSync skips throwing rows, persists later rows, and counts only durable rows', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'lynktrace-corrupt-row-'))
  const storage = new PersistentStorage()
  try {
    storage.configure({ directory })
    await storage.init()
    const corrupt = new Proxy(
      {},
      {
        ownKeys: () => {
          throw new Error('corrupt row')
        },
        get: () => {
          throw new Error('corrupt row')
        }
      }
    )
    storage.flushSync([event('good-1'), corrupt, event('good-2'), null] as any)
    const file = readdirSync(directory).find((name) => name.endsWith('.ndjson') || name.endsWith('.jsonl'))!
    const lines = readFileSync(join(directory, file), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
    assert.deepEqual(
      lines.map((row) => row.event.eventId),
      ['good-1', 'good-2']
    )
    assert.equal(storage.getStats().totalPersisted, 2)
  } finally {
    await storage.shutdown()
    rmSync(directory, { recursive: true, force: true })
  }
})
