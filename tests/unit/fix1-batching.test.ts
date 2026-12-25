import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { BatchManager, ByteRateLimiter, PostRateLimiter } from '../../src/transport/batch-manager.js'
import { TransportEventQueue } from '../../src/transport/transport-event-queue.js'
import { ConnectionManager } from '../../src/transport/connection-manager.js'
import { HealthMonitor } from '../../src/transport/health-monitor.js'
import {
  TransportRouter,
  MIN_FLUSH_INTERVAL_MS,
  MIN_MAX_BATCH_BYTES,
  DEFAULT_MAX_BYTES_PER_SECOND,
  DEFAULT_MAX_POSTS_PER_SECOND,
  DEFAULT_MAX_POSTS_PER_ROUTE_PER_SECOND,
  DEFAULT_MAX_GLOBAL_POSTS_PER_SECOND,
  FATAL_MAX_POSTS_PER_WINDOW,
  FATAL_WINDOW_MS,
} from '../../src/transport/transport-router.js'
import { DEFAULT_TRANSPORT_ROUTES } from '../../src/constants/defaults.js'
import type { EnterpriseRoute } from '../../src/transport/route-registry.js'
import type { SDKEvent } from '../../src/types/event.js'
import { CostGovernor } from '../../src/utils/cost-governor.js'
import { getLogger, setLogger, type Logger } from '../../src/utils/logger.js'
import { TEST_REMOTE_CONFIG } from '../fixtures/remote-config.js'

const ALL_ROUTES: EnterpriseRoute[] = ['errors', 'events', 'traces', 'spans', 'metrics', 'logs', 'crons', 'requests']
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
    const debugs: Array<{ message: string; ctx?: Record<string, unknown> | undefined }> = []
    const logger: Logger = {
      debug(message, ctx) { debugs.push({ message, ctx }) },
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
    assert.equal(
      debug.resolvedRoutes.traces.maxBatchBytes,
      Math.min(MIN_MAX_BATCH_BYTES, Math.floor(TEST_REMOTE_CONFIG.limits.maxPayloadSize * 0.9)),
      'maxBatchBytes must stay capped at 90% of server-declared maxPayloadSize (up to 1 MiB floor)',
    )
    assert.equal(debug.resolvedRoutes.traces.maxPayloadBytes, TEST_REMOTE_CONFIG.limits.maxPayloadSize)
    assert.ok(debug.resolvedRoutes.traces.maxBatchBytes < debug.resolvedRoutes.traces.maxPayloadBytes)
    assert.equal(debug.resolvedRoutes.crons.flushIntervalMs, 0, 'immediate route crons keeps 0ms')
    assert.equal(debug.resolvedRoutes.crons.immediate, true)
    assert.equal(debug.resolvedRoutes.errors.immediate, true)
    assert.equal(debug.maxPostsPerSecond, DEFAULT_MAX_POSTS_PER_SECOND)
    assert.equal(debug.maxGlobalPostsPerSecond, DEFAULT_MAX_GLOBAL_POSTS_PER_SECOND)
    assert.ok(debugs.some(l => l.message.includes('Resolved transport config')))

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
    const limiter = new PostRateLimiter(5, 1_000, () => clock)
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

  it('enforces per-route 5/s and global 20/s limits while deferring and growing batches without drops', async () => {
    const clock = 10_000
    const globalLimiter = new PostRateLimiter(20, 1_000, () => clock)
    const routeLimiters = Array.from({ length: 5 }, () => new PostRateLimiter(5, 1_000, () => clock))
    let acquired = 0
    for (let r = 0; r < 5; r++) {
      for (let i = 0; i < 6; i++) {
        if (routeLimiters[r]!.msUntilAvailable() === 0 && globalLimiter.msUntilAvailable() === 0) {
          routeLimiters[r]!.tryAcquire()
          globalLimiter.tryAcquire()
          acquired++
        }
      }
    }
    assert.equal(acquired, 20, '5 routes x 5/s must still be capped at global 20/s')
    assert.equal(globalLimiter.msUntilAvailable() > 0, true)

    let posts = 0
    let received = 0
    const routeLimiter = new PostRateLimiter(5, 1_000)
    const gLimiter = new PostRateLimiter(20, 1_000)
    const { manager, queue } = makeManager({
      route: 'traces',
      maxBatchSize: 2,
      maxWaitTimeMs: 5_000,
      postRateLimiter: routeLimiter,
      fetchImpl: async (_url, init) => {
        posts++
        const body = JSON.parse(Buffer.from(init!.body as Uint8Array).toString('utf8'))
        received += body.events.length
        return new Response('{}', { status: 200 })
      },
    })
    ;(manager as any).options.globalRateLimiter = gLimiter
    try {
      for (let i = 0; i < 16; i++) manager.enqueue(makeTrace(`pg-${i}`))
      await wait(120)
      assert.equal(posts, 5, 'per-route limiter caps at 5 POSTs/s')
      assert.equal(queue.droppedCount(), 0, 'rate limiter must never drop events')
      assert.ok(queue.size() > 0, 'deferred events remain queued so batch grows')
      await manager.flush(2_000, 'shutdown')
      assert.equal(received, 16)
      assert.equal(queue.droppedCount(), 0)
    } finally {
      await manager.shutdown(100)
    }
  })

  it('batches non-fatal errors on flushIntervalMs while fatal errors bypass per-route limiter with 5 per 10 s cap', async () => {
    let posts = 0
    const routeLimiter = new PostRateLimiter(1, 60_000)
    // Exhaust the per-route limiter completely.
    assert.equal(routeLimiter.tryAcquire(), true)
    assert.equal(routeLimiter.msUntilAvailable() > 0, true)
    const fatalLimiter = new PostRateLimiter(FATAL_MAX_POSTS_PER_WINDOW, FATAL_WINDOW_MS)
    const { manager, queue } = makeManager({
      route: 'errors',
      maxBatchSize: 100,
      maxWaitTimeMs: 5_000,
      immediate: true,
      postRateLimiter: routeLimiter,
      fetchImpl: async () => {
        posts++
        return new Response('{}', { status: 200 })
      },
    })
    ;(manager as any).options.fatalRateLimiter = fatalLimiter
    try {
      // Non-fatal error stays batched (does not flush immediately).
      manager.enqueue({ type: 'error', eventId: 'nf-1', timestamp: Date.now(), message: 'non-fatal', severity: 'error' } as SDKEvent)
      await wait(40)
      assert.equal(posts, 0, 'non-fatal error must wait for flushIntervalMs')

      // Fatal errors flush immediately bypassing exhausted per-route limiter, capped at 5 per 10 s.
      for (let i = 0; i < 8; i++) {
        manager.enqueue({ type: 'error', eventId: `f-${i}`, timestamp: Date.now(), message: 'fatal', severity: 'fatal' } as SDKEvent)
        await wait(20)
      }
      await wait(80)
      assert.equal(posts, 5, 'fatal errors must bypass per-route limiter and cap at 5 per 10 s')
      assert.equal(queue.droppedCount(), 0, 'deferred fatal errors must not be dropped')
      await manager.flush(2_000, 'shutdown')
      assert.ok(posts >= 6)
    } finally {
      await manager.shutdown(100)
    }
  })

  it('registers beforeExit flush handler with once-guard and leaves exit listener intact', () => {
    // Run in an isolated child process so node:test's own beforeExit listener
    // does not abort the test as a dangling async promise on Node 20/22.
    const script = `
      import { TransportRouter } from './dist/transport/transport-router.js';
      import { registerBeforeExitFlushHandler, resetBeforeExitFlushHandler } from './dist/core/lifecycle.js';
      import { TEST_REMOTE_CONFIG } from './dist-tests/tests/fixtures/remote-config.js';
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      let posts = 0;
      const router = await TransportRouter.initialize(
        TEST_REMOTE_CONFIG.transport,
        'test-key',
        async () => { posts++; return new Response('{}', { status: 200 }); },
        TEST_REMOTE_CONFIG.limits,
      );
      registerBeforeExitFlushHandler();
      const makeTrace = (id) => ({
        type: 'trace', eventId: id, traceId: id, spanCount: 1, totalDuration: 1, isPartial: false,
        rootSpan: { spanId: id + '-s', traceId: id, name: 'op', kind: 'server', startTime: 1, endTime: 2, duration: 1, status: 'ok', attributes: {}, events: [], links: [], children: [] },
      });
      try {
        router.send(makeTrace('be-1'));
        process.emit('beforeExit', 0);
        await wait(80);
        const afterFirst = posts;
        router.send(makeTrace('be-2'));
        process.emit('beforeExit', 0);
        await wait(80);
        const afterSecond = posts;
        console.log(JSON.stringify({ afterFirst, afterSecond }));
      } finally {
        resetBeforeExitFlushHandler();
      }
      process.exit(0);
    `
    const res = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      encoding: 'utf8',
      timeout: 15_000,
    })
    assert.equal(res.status, 0, `child failed: status=${res.status} stderr=${res.stderr}`)
    const line = (res.stdout || '').trim().split(/\r?\n/).pop() || '{}'
    const parsed = JSON.parse(line)
    assert.equal(parsed.afterFirst, 1, 'beforeExit must flush queued telemetry')
    assert.equal(parsed.afterSecond, 1, 'beforeExit once-guard must prevent second flush')
  })

  it('sets default batchSize=2000 for traces/spans/requests and 10MiB/s + 20/route + 50/global constants', () => {
    assert.equal(DEFAULT_TRANSPORT_ROUTES.traces.batchSize, 2000)
    assert.equal(DEFAULT_TRANSPORT_ROUTES.spans.batchSize, 2000)
    assert.equal(DEFAULT_TRANSPORT_ROUTES.requests.batchSize, 2000)
    assert.equal(DEFAULT_TRANSPORT_ROUTES.traces.flushIntervalMs, 5000)
    assert.equal(DEFAULT_TRANSPORT_ROUTES.spans.flushIntervalMs, 5000)
    assert.equal(DEFAULT_TRANSPORT_ROUTES.requests.flushIntervalMs, 5000)
    assert.equal(DEFAULT_MAX_BYTES_PER_SECOND, 10 * 1024 * 1024)
    assert.equal(DEFAULT_MAX_POSTS_PER_ROUTE_PER_SECOND, 20)
    assert.equal(DEFAULT_MAX_GLOBAL_POSTS_PER_SECOND, 50)
  })

  it('defers on ByteRateLimiter without dropping and grows batch past configured batchSize up to clamp max (5,000)', async () => {
    let clock = 50_000
    const byteLimiter = new ByteRateLimiter(1_000, 1_000, () => clock)
    assert.equal(byteLimiter.msUntilAvailable(600), 0)
    byteLimiter.record(600)
    assert.ok(byteLimiter.msUntilAvailable(600) > 0, 'second 600B batch must defer within 1000B/s window')
    clock += 1_000
    assert.equal(byteLimiter.msUntilAvailable(600), 0)

    const sentSizes: number[] = []
    const realByteLimiter = new ByteRateLimiter(2_000, 1_000)
    // Pre-consume budget so initial flush defers.
    realByteLimiter.record(2_000)
    const { manager, queue } = makeManager({
      route: 'traces',
      maxBatchSize: 5,
      maxWaitTimeMs: 5_000,
      maxPayloadBytes: 2_000_000,
      maxBatchBytes: 1_048_576,
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(Buffer.from(init!.body as Uint8Array).toString('utf8'))
        sentSizes.push(body.events.length)
        return new Response('{}', { status: 200 })
      },
    })
    ;(manager as any).options.byteRateLimiter = realByteLimiter
    try {
      for (let i = 0; i < 20; i++) manager.enqueue(makeTrace(`grow-${i}`))
      await wait(40)
      assert.equal(sentSizes.length, 0, 'byte limiter must defer flush')
      assert.ok(manager.getStats().rateLimitDeferrals >= 1, 'deferral counter must increment')
      assert.equal(manager.getStats().queueHighWaterMark, 20, 'high-water mark must track queued events')
      assert.equal(queue.droppedCount(), 0, 'must never drop on rate limit')

      // Flush drains all 20 events in ONE batch (> configured maxBatchSize=5), proving deferred batch growth!
      await manager.flush(2_000, 'shutdown')
      assert.deepEqual(sentSizes, [20], `expected deferred batch to grow past maxBatchSize=5, got ${JSON.stringify(sentSizes)}`)
      assert.equal(queue.droppedCount(), 0)
    } finally {
      await manager.shutdown(100)
    }
  })

  it('tracks droppedByRoute accurately beyond the 500-entry dropped ring cap', async () => {
    const tinyTransport = structuredClone(TEST_REMOTE_CONFIG.transport)
    ;(tinyTransport.queue as any).maxSize = 10
    ;(tinyTransport.queue as any).criticalReserve = 0
    const router = await TransportRouter.initialize(
      tinyTransport,
      'test-key',
      async () => new Response('{}', { status: 200 }),
      TEST_REMOTE_CONFIG.limits,
    )
    for (let i = 0; i < 650; i++) {
      router.send(makeTrace(`drop-${i}`))
    }
    const debug = router.getDebugState()
    assert.equal(debug.droppedEvents.length, 500, 'ring stays bounded at 500')
    assert.ok(debug.droppedByRoute.traces >= 600, `droppedByRoute must not cap at 500, got ${debug.droppedByRoute.traces}`)
    assert.equal(debug.queueHighWaterMark.traces, 10)
    assert.equal(debug.maxBytesPerSecond, DEFAULT_MAX_BYTES_PER_SECOND)
    assert.equal(debug.maxPostsPerRoutePerSecond, DEFAULT_MAX_POSTS_PER_ROUTE_PER_SECOND)
    assert.equal(debug.maxGlobalPostsPerSecond, DEFAULT_MAX_GLOBAL_POSTS_PER_SECOND)
  })
})
