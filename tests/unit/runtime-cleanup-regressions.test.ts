import { afterEach, it, mock } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import type { Socket } from 'node:net'
import { constants } from 'node:perf_hooks'
import { AsyncLocalStorage } from 'node:async_hooks'
import { ConnectionManager } from '../../src/transport/connection-manager.js'
import { BatchManager } from '../../src/transport/batch-manager.js'
import { HealthMonitor } from '../../src/transport/health-monitor.js'
import { TransportEventQueue } from '../../src/transport/transport-event-queue.js'
import { ConfigManager } from '../../src/core/config-manager.js'
import { normalizeRemoteConfig } from '../../src/core/config-validator.js'
import { TEST_REMOTE_CONFIG } from '../fixtures/remote-config.js'
import { metricsRegistry } from '../../src/metrics/registry.js'
import { otelMetrics } from '../../src/metrics/otel-adapter.js'
import { RuntimeMetricsSubsystem, decodeGcKind, RUNTIME_METRIC_NAMES } from '../../src/subsystems/runtime-metrics-subsystem.js'
import { invokeAsyncHook, getAsyncHookStats, resetAsyncHooks } from '../../src/utils/observe-async-result.js'
import { createContextStore, withContext, getTraceId, getSpanId } from '../../src/core/context.js'
import { getLogger } from '../../src/utils/logger.js'
import { trace } from '@opentelemetry/api'

afterEach(() => {
  ConfigManager.reset()
  RuntimeMetricsSubsystem.resetInstance()
  metricsRegistry.stop()
  metricsRegistry.reset()
  resetAsyncHooks()
  mock.restoreAll()
})

const tick = () => new Promise<void>(resolve => setImmediate(resolve))

function connectionManager(socketTimeoutMs = 3000, idleConnectionTimeoutMs = 250, connectionTTLMs = 500): ConnectionManager {
  return new ConnectionManager({
    maxTotalConnections: 2,
    maxConnectionsPerRoute: { errors: 1, events: 1, traces: 1, spans: 1, metrics: 1,
      logs: 1, profiles: 1, crons: 1, requests: 1 },
    connectionTimeoutMs: 100,
    socketTimeoutMs,
    connectionTTLMs,
    idleConnectionTimeoutMs,
  })
}

it('P3 connection options: real HTTP pools reuse connections, expire idle sockets and rotate on TTL', async () => {
  const sockets = new Set<Socket>()
  let connections = 0
  const server = http.createServer((_req, res) => res.end('ok'))
  server.on('connection', socket => {
    connections++
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  const manager = connectionManager()
  const first = manager.getDispatcher('events')!
  try {
    for (let i = 0; i < 2; i++) {
      const response = await first.request({ origin, path: '/', method: 'GET' })
      assert.equal(await response.body.text(), 'ok')
    }
    assert.equal(connections, 1, 'successive requests should use the configured keep-alive pool')
    await new Promise(resolve => setTimeout(resolve, 1100))
    assert.equal(sockets.size, 0, 'idleConnectionTimeoutMs must close the idle HTTP socket')
    const replacement = manager.getDispatcher('events')!
    assert.notEqual(replacement, first, 'connectionTTLMs must retire the expired pool')
    const response = await replacement.request({ origin, path: '/', method: 'GET' })
    assert.equal(await response.body.text(), 'ok')
    assert.equal(connections, 2)
  } finally {
    await manager.shutdown()
    for (const socket of sockets) socket.destroy()
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
  assert.equal(await manager.acquire('events'), null)
  assert.equal(manager.getDispatcher('events'), undefined)
})

it('P3 connection socket timeout aborts a real request waiting for response headers', async () => {
  const sockets = new Set<Socket>()
  const server = http.createServer(() => {})
  server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)) })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  const manager = connectionManager(30)
  try {
    await assert.rejects(manager.getDispatcher('events')!.request({ origin, path: '/', method: 'GET' }),
      (error: any) => error.code === 'UND_ERR_HEADERS_TIMEOUT')
  } finally {
    await manager.shutdown()
    for (const socket of sockets) socket.destroy()
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})

it('P3 connection shutdown deadline aborts current and TTL-retired stalled requests after graceful close', async () => {
  const sockets = new Set<Socket>()
  let observedRequest!: () => void
  let received = new Promise<void>(resolve => { observedRequest = resolve })
  const server = http.createServer(() => observedRequest())
  server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)) })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  const manager = connectionManager(30_000, 250, 1)
  const old = manager.getDispatcher('events')!
  const first = assert.rejects(old.request({ origin, path: '/', method: 'GET' }), /shutdown deadline reached/)
  let guard: NodeJS.Timeout | undefined
  try {
    await received
    await new Promise(resolve => setTimeout(resolve, 5))
    const replacement = manager.getDispatcher('events')!
    assert.notEqual(replacement, old)
    received = new Promise<void>(resolve => { observedRequest = resolve })
    const second = assert.rejects(replacement.request({ origin, path: '/', method: 'GET' }), /shutdown deadline reached/)
    await received
    const before = performance.now()
    await manager.shutdown(25)
    await Promise.race([
      Promise.all([first, second]),
      new Promise<never>((_resolve, reject) => { guard = setTimeout(() => reject(new Error('stalled requests were not aborted')), 400) }),
    ])
    assert.ok(performance.now() - before < 500, 'a 25ms shutdown budget must not inherit the socket timeout')
  } finally {
    if (guard) clearTimeout(guard)
    await manager.shutdown(0)
    for (const socket of sockets) socket.destroy()
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})

it('P3 connection socket timeout aborts a response body that stops producing bytes', async () => {
  const sockets = new Set<Socket>()
  const server = http.createServer((_req, res) => {
    res.writeHead(200)
    res.write('started')
  })
  server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)) })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  const manager = connectionManager(30)
  try {
    const response = await manager.getDispatcher('events')!.request({ origin, path: '/', method: 'GET' })
    await assert.rejects(response.body.text(), (error: any) => error.code === 'UND_ERR_BODY_TIMEOUT')
  } finally {
    await manager.shutdown(100)
    for (const socket of sockets) socket.destroy()
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})

it('oversized batches stay split on the next dequeue and deliver every fitting event within flush budget', async () => {
  const queue = new TransportEventQueue({ route: 'events', maxSize: 20, criticalReserve: 0,
    priority: 'normal', overflowStrategy: 'drop_newest' })
  const captured: { bytes: number; ids: string[] }[] = []
  const manager = new BatchManager({
    route: 'events', queue, healthMonitor: new HealthMonitor(['events']),
    connectionManager: { acquire: async () => ({ release() {} }), maxForRoute: () => 1 } as any,
    definition: { route: 'events', method: 'POST', contentType: 'application/json', url: 'http://example.test' },
    fetchImpl: async (_url, options) => {
      const body = Buffer.from(options!.body as Uint8Array)
      captured.push({ bytes: body.byteLength, ids: JSON.parse(body.toString()).events.map((event: any) => event.eventId) })
      return new Response('{}')
    },
    apiKey: 'test', maxBatchSize: 4, minBatchSize: 4, maxWaitTimeMs: 10_000,
    maxPayloadBytes: 3500, socketTimeoutMs: 200, keepAlive: true, compression: 'none',
    retry: { enabled: false, maxRetries: 0, backoff: 'fixed', baseDelayMs: 1 },
  })
  const ids = Array.from({ length: 4 }, (_, i) => `split-event-${i}`)
  for (const eventId of ids) queue.enqueue({ eventId, type: 'message', message: 'x'.repeat(1200), timestamp: new Date().toISOString() } as any)
  try {
    await manager.flush(500)
    assert.equal(queue.size(), 0, 'split halves must not recombine into an indefinitely oversized batch')
    assert.equal(manager.getStats().inFlightSends, 0)
    assert.equal(manager.getStats().totalSent, 4)
    assert.equal(manager.getStats().totalDropped, 0)
    assert.ok(captured.length > 1)
    assert.ok(captured.every(batch => batch.bytes <= 3500))
    assert.deepEqual(captured.flatMap(batch => batch.ids), ids)
    const smallerIds = Array.from({ length: 20 }, (_, i) => `small-event-${i}`)
    const largerBatchOffset = captured.length
    for (const eventId of smallerIds) queue.enqueue({ eventId, type: 'message', message: 'small', timestamp: new Date().toISOString() } as any)
    await manager.flush(500)
    const laterBatches = captured.slice(largerBatchOffset)
    assert.ok(laterBatches.some(batch => batch.ids.length === 4), 'small later payloads should restore the configured batch size')
    assert.deepEqual(laterBatches.flatMap(batch => batch.ids), smallerIds)
    assert.ok(laterBatches.every(batch => batch.bytes <= 3500))
    assert.equal(manager.getStats().totalSent, 24)
  } finally {
    await manager.shutdown(100)
  }
})

it('P3 async hooks: finite bursts above four execute completely with bounded concurrency', async () => {
  let active = 0
  let maxActive = 0
  const completed: number[] = []
  for (let i = 0; i < 40; i++) {
    invokeAsyncHook('plugin.afterSend', async () => {
      active++
      maxActive = Math.max(maxActive, active)
      await tick()
      completed.push(i)
      active--
    }, 'afterSend')
  }
  assert.equal(getAsyncHookStats().queued, 36)
  for (let i = 0; i < 30 && completed.length < 40; i++) await tick()
  assert.equal(completed.length, 40)
  assert.deepEqual(completed, Array.from({ length: 40 }, (_, i) => i))
  assert.equal(maxActive, 4)
  assert.deepEqual(getAsyncHookStats(), { pending: 0, queued: 0, completed: 40, overflow: 0 })
})

it('P3 async hooks: rejected jobs release slots and stuck hooks have explicit bounded overflow', async () => {
  const warnings: string[] = []
  mock.method(getLogger(), 'warn', (message: string) => warnings.push(message))
  let invoked = 0
  for (let i = 0; i < 10; i++) invokeAsyncHook('rejecting', async () => { invoked++; throw new Error('fixture') }, 'hook')
  for (let i = 0; i < 12; i++) await tick()
  assert.equal(invoked, 10)
  assert.equal(getAsyncHookStats().pending, 0)
  for (let i = 0; i < 1030; i++) invokeAsyncHook('stuck', () => new Promise(() => {}), 'hook')
  assert.equal(getAsyncHookStats().pending, 4)
  assert.equal(getAsyncHookStats().queued, 1024)
  assert.equal(getAsyncHookStats().overflow, 2)
  assert.equal(warnings.filter(message => /queue is full/.test(message)).length, 1)
})

it('P3 async hooks: shutdown drops deferred closures and stale completions cannot run them', async () => {
  const releases: Array<() => void> = []
  let invoked = 0
  for (let i = 0; i < 8; i++) invokeAsyncHook('old-lifecycle', () => {
    invoked++
    return new Promise<void>(resolve => releases.push(resolve))
  }, 'hook')
  assert.equal(invoked, 4)
  resetAsyncHooks()
  for (const resolve of releases) resolve()
  await tick()
  assert.equal(invoked, 4)
  assert.deepEqual(getAsyncHookStats(), { pending: 0, queued: 0, completed: 0, overflow: 0 })
})

it('P3 async hooks: deferred callbacks retain their originating async context', async () => {
  const storage = new AsyncLocalStorage<string>()
  const releases: Array<() => void> = []
  for (let i = 0; i < 4; i++) storage.run('first-batch', () => {
    invokeAsyncHook('context-hook', () => new Promise<void>(resolve => releases.push(resolve)), 'hook')
  })
  let observed: string | undefined
  storage.run('next-batch', () => {
    invokeAsyncHook('context-hook', () => { observed = storage.getStore() }, 'hook')
  })
  for (const resolve of releases) resolve()
  await tick()
  assert.equal(observed, 'next-batch')
})

it('P3 metrics stats distinguish accepted records from completed flushes', async () => {
  metricsRegistry.start()
  mock.method(otelMetrics, 'isInitialized', () => true)
  mock.method(otelMetrics, 'incrementCounter', () => {})
  let release!: () => void
  mock.method(otelMetrics, 'flush', () => new Promise<void>(resolve => { release = resolve }))
  metricsRegistry.incrementCounter('stats.fixture', 1)
  metricsRegistry.incrementCounter('stats.fixture', 2)
  assert.equal(metricsRegistry.getStats().totalRecorded, 2)
  assert.equal(metricsRegistry.getStats().totalFlushed, 0)
  const flushing = metricsRegistry.flush()
  assert.equal(metricsRegistry.getStats().totalFlushed, 0)
  release()
  await flushing
  assert.equal(metricsRegistry.getStats().totalFlushed, 1)
  assert.equal(metricsRegistry.getStats().totalRecorded, 2)
})

it('P3 runtime metrics use public resource enumeration and preserve the GC high-water baseline', () => {
  const subsystem = RuntimeMetricsSubsystem.getInstance()
  subsystem.start({ gcMonitoring: false, eventLoopMonitoring: false, cpuMonitoring: false,
    storageMonitoring: false, gpuMonitoring: false })
  ;(subsystem as any).lastHeapUsedForGc = 100_000
  const realMemory = process.memoryUsage()
  let heapUsed = 20_000
  mock.method(process, 'memoryUsage', Object.assign(() => ({ ...realMemory, heapUsed }), { rss: process.memoryUsage.rss }))
  let publicCalls = 0
  mock.method(process, 'getActiveResourcesInfo', () => { publicCalls++; return ['Timeout'] })
  const privateMethod = (process as any)._getActiveHandles
  ;(process as any)._getActiveHandles = () => { throw new Error('private handle polling forbidden') }
  try {
    subsystem.collect()
    assert.equal((subsystem as any).lastHeapUsedForGc, 100_000, 'a lower periodic sample must not erase the pre-GC heap peak')
    heapUsed = 150_000
    subsystem.collect()
    assert.equal((subsystem as any).lastHeapUsedForGc, 150_000)
    assert.equal(publicCalls, 2)
    assert.equal(RUNTIME_METRIC_NAMES.resources, 'runtime.resources.active')
    assert.equal(decodeGcKind(constants.NODE_PERFORMANCE_GC_MAJOR), 'mark_sweep_compact')
    if (![constants.NODE_PERFORMANCE_GC_MAJOR, constants.NODE_PERFORMANCE_GC_MINOR,
      constants.NODE_PERFORMANCE_GC_INCREMENTAL, constants.NODE_PERFORMANCE_GC_WEAKCB].includes(2)) {
      assert.equal(decodeGcKind(2), 'gc_2')
    }
  } finally {
    ;(process as any)._getActiveHandles = privateMethod
  }
})

it('P3 config normalization is live, strict, canonical and jittered before TTL expiry', () => {
  assert.throws(() => normalizeRemoteConfig({}), /Remote config validation failed/)
  const config = structuredClone(TEST_REMOTE_CONFIG) as any
  delete config.schemaVersion
  delete config.sdk.service
  config.meta.configHash = 'untrusted-server-hash'
  config.runtime = { configTtlSeconds: 60 }
  const delays: number[] = []
  mock.method(globalThis, 'setTimeout', ((_callback: unknown, delay: number) => {
    delays.push(delay)
    return { unref() {} }
  }) as any)
  mock.method(globalThis, 'clearTimeout', () => {})
  mock.method(Math, 'random', () => 0)
  let manager = ConfigManager.getInstance()
  const normalized = manager.initialize({} as any, config)
  assert.equal(normalized.schemaVersion, 1)
  assert.equal(normalized.sdk.service, normalized.sdk.projectId)
  assert.match(normalized.meta.configHash!, /^sha256:[a-f0-9]{64}$/)
  assert.equal(Object.isFrozen(normalized), true)
  ConfigManager.reset()
  mock.method(Math, 'random', () => 0.999)
  manager = ConfigManager.getInstance()
  manager.initialize({} as any, config)
  assert.ok(delays[0]! >= 48_000 && delays[0]! <= 60_000)
  assert.ok(delays[1]! >= 48_000 && delays[1]! <= 60_000)
  assert.notEqual(delays[0], delays[1], 'fleet refreshes must spread across the TTL window')
})

it('P3 context correlation fields are explicitly mutable caches without unsafe readonly casts', () => {
  const store = createContextStore('mutable-correlation', 10)
  mock.method(trace, 'getActiveSpan', () => ({
    spanContext: () => ({ traceId: 'a'.repeat(32), spanId: 'b'.repeat(16), traceFlags: 1 }),
    setAttributes() {},
  } as any))
  withContext(store, () => {
    assert.equal(getTraceId(), 'a'.repeat(32))
    assert.equal(getSpanId(), 'b'.repeat(16))
  })
  assert.equal(store.traceId, 'a'.repeat(32))
  assert.equal(store.spanId, 'b'.repeat(16))
})
