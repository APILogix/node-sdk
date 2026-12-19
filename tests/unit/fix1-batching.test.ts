import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { BatchManager, PostRateLimiter } from '../../src/transport/batch-manager.js'
import { TransportEventQueue } from '../../src/transport/transport-event-queue.js'
import { ConnectionManager } from '../../src/transport/connection-manager.js'
import { HealthMonitor } from '../../src/transport/health-monitor.js'
import { TransportRouter, MIN_FLUSH_INTERVAL_MS, DEFAULT_MAX_POSTS_PER_SECOND } from '../../src/transport/transport-router.js'
import type { EnterpriseRoute } from '../../src/transport/route-registry.js'
import type { SDKEvent } from '../../src/types/event.js'
import { CostGovernor } from '../../src/utils/cost-governor.js'
import { getLogger, setLogger, type Logger } from '../../src/utils/logger.js'
import { TEST_REMOTE_CONFIG } from '../fixtures/remote-config.js'

const ALL_ROUTES: EnterpriseRoute[] = ['errors', 'events', 'traces', 'spans', 'metrics', 'logs', 'profiles', 'crons', 'requests']
const CONN_LIMITS = Object.fromEntries(ALL_ROUTES.map(r => [r, 4])) as Record<EnterpriseRoute, number>

function makeTrace(id: string, pad = 0): SDKEvent {
  return {
    type: 'trace',
    eventId: `ev-${id}`,
    traceId: `tr-${id}`,
    timestamp: Date.now(),
    rootSpan: { spanId: `sp-${id}`, name: pad > 0 ? 'x'.repeat(pad) : 'root', startTime: 0, endTime: 1, children: [] },
  } as unknown as SDKEvent
}

function makeManager(opts: {
  route?: EnterpriseRoute
  maxBatchSize?: number
  minBatchSize?: number
  maxWaitTimeMs?: number
  maxPayloadBytes?: number
  maxBatchBytes?: number
  immediate?: boolean
  postRateLimiter?: PostRateLimiter
  fetchImpl: typeof fetch
}) {
  const route = opts.route ?? 'traces'
  const queue = new TransportEventQueue({
    route,
    maxSize: 500,
    criticalReserve: 10,
    priority: 'high',
    overflowStrategy: 'drop_oldest',
  })
  const manager = new BatchManager({
    route,
    definition: { route, method: 'POST', contentType: 'application/json', url: `https://example.test/api/v1/${route}` },
    apiKey: 'test-key',
    queue,
    connectionManager: new ConnectionManager({
      maxTotalConnections: 4,
      maxConnectionsPerRoute: CONN_LIMITS,
      connectionTimeoutMs: 100,
      socketTimeoutMs: 1_000,
      connectionTTLMs: 1_000,
      idleConnectionTimeoutMs: 1_000,
    }),
    healthMonitor: new HealthMonitor(ALL_ROUTES),
    maxBatchSize: opts.maxBatchSize ?? 100,
    ...(opts.minBatchSize !== undefined ? { minBatchSize: opts.minBatchSize } : {}),
    maxWaitTimeMs: opts.maxWaitTimeMs ?? 5_000,
    maxPayloadBytes: opts.maxPayloadBytes ?? 262_144,
    ...(opts.maxBatchBytes !== undefined ? { maxBatchBytes: opts.maxBatchBytes } : {}),
    ...(opts.immediate !== undefined ? { immediate: opts.immediate } : {}),
    ...(opts.postRateLimiter !== undefined ? { postRateLimiter: opts.postRateLimiter } : {}),
    socketTimeoutMs: 1_000,
    compression: 'none',
    keepAlive: true,
    retry: { enabled: false, maxRetries: 0, backoff: 'fixed', baseDelayMs: 1 },
    fetchImpl: opts.fetchImpl,
  })
  return { manager, queue }
}

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

describe('Fix 1: Batching, clamps, rate limiter, and CostGovernor warn window', () => {
  const originalLogger = getLogger()

  afterEach(async () => {
    setLogger(originalLogger)
    await TransportRouter.reset()
  })

  it('does not flush below maxBatchSize/maxBatchBytes/timer even past legacy MIN_BATCH_SIZE=10', async () => {
    let posts = 0
    const { manager, queue } = makeManager({
      route: 'traces',
      maxBatchSize: 100,
      minBatchSize: 10,
      maxWaitTimeMs: 5_000,
      fetchImpl: async () => {
        posts++
        return new Response('{}', { status: 200 })
      },
    })
    try {
      for (let i = 0; i < 25; i++) manager.enqueue(makeTrace(String(i)))
      await wait(80)
      assert.equal(posts, 0, '25 events must not flush when maxBatchSize=100 and timer=5000ms')
      assert.equal(queue.size(), 25)
    } finally {
      await manager.shutdown(100)
    }
  })

  it('flushes on maxWaitTimeMs timer and records flushReasons.timer', async () => {
    let posts = 0
    const received: number[] = []
    const { manager } = makeManager({
      route: 'traces',
      maxBatchSize: 100,
      maxWaitTimeMs: 60,
      fetchImpl: async (_url, init) => {
        posts++
        const body = JSON.parse(Buffer.from(init!.body as Uint8Array).toString('utf8'))
        received.push(body.events.length)
        return new Response('{}', { status: 200 })
      },
    })
    try {
      for (let i = 0; i < 3; i++) manager.enqueue(makeTrace(`t-${i}`))
      assert.equal(posts, 0)
      await wait(140)
      assert.equal(posts, 1)
      assert.deepEqual(received, [3])
      assert.equal(manager.getStats().flushReasons.timer, 1)
    } finally {
      await manager.shutdown(100)
    }
  })

  it('flushes immediately on maxBatchSize and records flushReasons.size', async () => {
    let posts = 0
    const { manager } = makeManager({
      route: 'traces',
      maxBatchSize: 5,
      maxWaitTimeMs: 5_000,
      fetchImpl: async () => {
        posts++
        return new Response('{}', { status: 200 })
      },
    })
    try {
      for (let i = 0; i < 5; i++) manager.enqueue(makeTrace(`s-${i}`))
      await wait(40)
      assert.equal(posts, 1)
      assert.equal(manager.getStats().flushReasons.size, 1)
    } finally {
      await manager.shutdown(100)
    }
  })

  it('flushes immediately on maxBatchBytes below maxBatchSize and records flushReasons.bytes', async () => {
    let posts = 0
    const { manager } = makeManager({
      route: 'traces',
      maxBatchSize: 500,
      maxWaitTimeMs: 5_000,
      maxPayloadBytes: 10_000,
      maxBatchBytes: 3_000,
      fetchImpl: async () => {
        posts++
        return new Response('{}', { status: 200 })
      },
    })
    try {
      for (let i = 0; i < 4; i++) manager.enqueue(makeTrace(`b-${i}`, 1_100))
      await wait(50)
      assert.ok(posts >= 1, `expected byte-triggered flush, got ${posts}`)
      assert.ok(manager.getStats().flushReasons.bytes >= 1)
    } finally {
      await manager.shutdown(100)
    }
  })

  it('resets firstQueuedAt after a max-wait flush so a small subsequent enqueue does not flush immediately (Patch 11)', async () => {
    const sentCounts: number[] = []
    const { manager, queue } = makeManager({
      route: 'traces',
      maxBatchSize: 100,
      maxWaitTimeMs: 120,
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(Buffer.from(init!.body as Uint8Array).toString('utf8'))
        sentCounts.push(body.events.length)
        return new Response('{}', { status: 200 })
      },
    })
    try {
      manager.enqueue(makeTrace('w1'))
      await wait(190)
      assert.deepEqual(sentCounts, [1], 'first event should flush on timer')

      // Enqueue a small batch right after drain; it must wait for a fresh timer window.
      manager.enqueue(makeTrace('w2'))
      manager.enqueue(makeTrace('w3'))
      await wait(45)
      assert.deepEqual(sentCounts, [1], 'post-drain enqueue must not flush immediately')
      assert.equal(queue.size(), 2)

      await wait(160)
      assert.deepEqual(sentCounts, [1, 2], 'second small batch should flush after fresh timer window')
      assert.equal(manager.getStats().flushReasons.timer, 2)
    } finally {
      await manager.shutdown(100)
    }
  })

  it('clamps hostile remote config (batchSize 10, flushIntervalMs 0) and logs once', async () => {
    const warnings: Array<{ message: string; ctx?: Record<string, unknown> | undefined }> = []
    const infos: Array<{ message: string; ctx?: Record<string, unknown> | undefined }> = []
    const logger: Logger = {
      debug() {},
      info(message, ctx) { infos.push({ message, ctx }) },
      warn(message, ctx) { warnings.push({ message, ctx }) },
      error() {},
    }
    setLogger(logger)

    const hostileRoutes = structuredClone(TEST_REMOTE_CONFIG.transport.routes)
    ;(hostileRoutes.traces as any).batchSize = 10
    ;(hostileRoutes.traces as any).flushIntervalMs = 0
    ;(hostileRoutes.spans as any).batchSize = 10
    ;(hostileRoutes.spans as any).flushIntervalMs = 0
    ;(hostileRoutes.requests as any).batchSize = 10
    ;(hostileRoutes.requests as any).flushIntervalMs = 0
    ;(hostileRoutes.crons as any).flushIntervalMs = 0

    const router = await TransportRouter.initialize(
      { ...TEST_REMOTE_CONFIG.transport, routes: hostileRoutes },
      'test-key',
      async () => new Response('{}', { status: 200 }),
      TEST_REMOTE_CONFIG.limits,
    )
    const debug = router.getDebugState()
    assert.equal(debug.resolvedRoutes.traces.batchSize, 100)
    assert.equal(debug.resolvedRoutes.traces.flushIntervalMs, MIN_FLUSH_INTERVAL_MS)
    assert.equal(debug.resolvedRoutes.traces.clamped, true)
    assert.ok(debug.resolvedRoutes.traces.maxBatchBytes < TEST_REMOTE_CONFIG.limits.maxPayloadSize)
    assert.equal(debug.resolvedRoutes.crons.flushIntervalMs, 0, 'immediate route crons keeps 0ms')
    assert.equal(debug.resolvedRoutes.crons.immediate, true)
    assert.equal(debug.resolvedRoutes.errors.immediate, true)
    assert.equal(debug.maxPostsPerSecond, DEFAULT_MAX_POSTS_PER_SECOND)
    assert.ok(infos.some(l => l.message.includes('Resolved transport config')))

    const traceClampWarns = warnings.filter(
      w => w.message.includes('Clamped out-of-range') && w.ctx?.route === 'traces',
    )
    assert.equal(traceClampWarns.length, 1)

    // Re-init with identical hostile config must not repeat the clamp warning.
    await TransportRouter.initialize(
      { ...TEST_REMOTE_CONFIG.transport, routes: hostileRoutes },
      'test-key',
      async () => new Response('{}', { status: 200 }),
      TEST_REMOTE_CONFIG.limits,
    )
    const traceClampWarnsAfter = warnings.filter(
      w => w.message.includes('Clamped out-of-range') && w.ctx?.route === 'traces',
    )
    assert.equal(traceClampWarnsAfter.length, 1)
  })

  it('enforces per-transport POST rate limiter without losing events', async () => {
    let clock = 1_000
    const limiter = new PostRateLimiter(5, () => clock)
    for (let i = 0; i < 5; i++) assert.equal(limiter.tryAcquire(), true)
    assert.equal(limiter.tryAcquire(), false)
    assert.equal(limiter.msUntilAvailable(), 1_000)
    clock += 1_000
    assert.equal(limiter.tryAcquire(), true)

    let posts = 0
    let received = 0
    const realLimiter = new PostRateLimiter(5)
    const { manager } = makeManager({
      route: 'traces',
      maxBatchSize: 2,
      maxWaitTimeMs: 5_000,
      postRateLimiter: realLimiter,
      fetchImpl: async (_url, init) => {
        posts++
        const body = JSON.parse(Buffer.from(init!.body as Uint8Array).toString('utf8'))
        received += body.events.length
        return new Response('{}', { status: 200 })
      },
    })
    try {
      for (let i = 0; i < 16; i++) manager.enqueue(makeTrace(`rl-${i}`))
      await wait(120)
      assert.ok(posts <= 5, `rate limiter must cap posts/s at 5, got ${posts}`)
      await manager.flush(2_000, 'shutdown')
      assert.equal(received, 16, 'deferred events must still flush without loss')
    } finally {
      await manager.shutdown(100)
    }
  })

  it('flushes pending events on shutdown reason and records flushReasons.shutdown', async () => {
    let posts = 0
    const router = await TransportRouter.initialize(
      TEST_REMOTE_CONFIG.transport,
      'test-key',
      async () => {
        posts++
        return new Response('{}', { status: 200 })
      },
      TEST_REMOTE_CONFIG.limits,
    )
    router.send(makeTrace('sd-1'))
    router.send(makeTrace('sd-2'))
    assert.equal(posts, 0)
    await router.flushAll(2_000, 'shutdown')
    assert.equal(posts, 1)
    assert.equal(router.getDebugState().flushReasons.traces.shutdown, 1)
  })

  it('rate-limits CostGovernor budget warning to once per window with suppressed count', async () => {
    const warns: Array<{ message: string; ctx?: Record<string, unknown> | undefined }> = []
    setLogger({
      debug() {},
      info() {},
      warn(message, ctx) { warns.push({ message, ctx }) },
      error() {},
    })

    const gov = new CostGovernor({ bytesBudgetPerMinute: 100, budgetWarnWindowMs: 80 })
    for (let i = 0; i < 10; i++) gov.recordBytesSent(50)
    assert.equal(warns.length, 1, 'only one warning allowed inside a window')
    assert.equal(warns[0]!.ctx?.suppressed, 0)

    await wait(100)
    gov.recordBytesSent(50)
    assert.equal(warns.length, 2, 'second warning emitted after window elapses')
    assert.equal(warns[1]!.ctx?.suppressed, 7, 'remaining 7 suppressed warnings must be reported')
  })
})
