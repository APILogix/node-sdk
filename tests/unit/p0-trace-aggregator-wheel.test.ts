import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { TraceAggregator, SPAN_RETAINED_BYTES } from '../../src/tracing/trace-aggregator.js'
import { client } from '../../src/core/client.js'
import { ConfigManager } from '../../src/core/config-manager.js'
import { RemoteConfigClient } from '../../src/core/remote-config-client.js'
import {
  drainPendingEventProcessing,
  enqueueEvent,
  getPipelineHeadroom,
  resetEventPipeline,
} from '../../src/core/event-pipeline.js'
import { TEST_REMOTE_CONFIG } from '../fixtures/remote-config.js'

describe('P0-5 TraceAggregator single timer wheel & per-tick finalization cap', () => {
  it('enforces a retained-byte budget and releases bytes when traces finalize', () => {
    const aggregator = new TraceAggregator({ maxBufferedSpanBytes: 4096 })
    const span = { spanId: 'child', parentSpanId: 'root', startTime: 100, endTime: 101,
      duration: 1, status: 'ok', isSampled: false, [SPAN_RETAINED_BYTES]: 2048 }
    try {
      assert.equal(aggregator.addSpan({ ...span, traceId: 'first' }, true), 'buffered')
      assert.equal(aggregator.addSpan({ ...span, traceId: 'second' }, true), 'buffered')
      assert.equal(aggregator.bufferedBytes, 4096)
      assert.equal(aggregator.addSpan({ ...span, traceId: 'third' }, true), 'buffered')
      assert.equal(aggregator.bufferedBytes, 4096)
      assert.equal(aggregator.getTraceState('first'), 'FINALIZED')
      assert.equal(aggregator.addSpan({ ...span, traceId: 'oversized', [SPAN_RETAINED_BYTES]: 5000 }, true), 'ignored')
      aggregator.flushAll()
      assert.equal(aggregator.bufferedBytes, 0)
    } finally {
      aggregator.stop()
      aggregator.flushAll()
    }
  })
  it('does not resurrect a trace when the global span cap evicts it', () => {
    const aggregator = new TraceAggregator()
    const traceId = 'capacity-trace'
    try {
      for (let index = 0; index < 10_000; index++) {
        assert.equal(aggregator.addSpan({ traceId, spanId: `span-${index}`, parentSpanId: 'root',
          startTime: 100, endTime: 101, duration: 1, status: 'ok', isSampled: false }, true), 'buffered')
      }
      assert.equal(aggregator.addSpan({ traceId, spanId: 'overflow' }, true), 'late')
      assert.equal(aggregator.getTraceState(traceId), 'FINALIZED')
      assert.equal(aggregator.pendingCount, 0)
    } finally {
      aggregator.stop()
      aggregator.flushAll()
    }
  })
  it('coalesces 100 pending root traces onto a single timer and yields after maxFinalizationsPerTick', async () => {
    const aggregator = new TraceAggregator({
      gracePeriodMs: 15,
      maxFinalizationDelayMs: 60,
      maxFinalizationsPerTick: 10,
    })

    const origSetTimeout = globalThis.setTimeout
    let setTimeoutCalls = 0
    globalThis.setTimeout = ((...args: Parameters<typeof setTimeout>) => {
      setTimeoutCalls++
      return origSetTimeout(...args)
    }) as typeof setTimeout

    try {
      const baseTime = Date.now()
      for (let i = 0; i < 100; i++) {
        aggregator.addSpan({
          traceId: `wheel-trace-${i}`,
          spanId: `root-${i}`,
          name: 'GET /test',
          startTime: baseTime,
          endTime: baseTime + 5,
          duration: 5,
          status: 'ok',
          isSampled: false,
        })
      }
      // All 100 traces queued within the same bucket should share at most a single armed timer
      // (allow <= 2 if the loop straddles a 10ms bucket boundary).
      assert.ok(setTimeoutCalls <= 2, `expected <= 2 setTimeout calls, got ${setTimeoutCalls}`)
      assert.equal(aggregator.pendingCount, 100)

      // Wait for all yielded setImmediate drain turns to complete (Windows timer tick granularity
      // adds up to ~15ms per idle loop turn when no I/O wakes epoll/IOCP).
      const deadline = Date.now() + 1000
      while (aggregator.pendingCount > 0 && Date.now() < deadline) {
        await new Promise<void>(resolve => origSetTimeout(resolve, 10))
      }
      assert.equal(aggregator.pendingCount, 0)
    } finally {
      globalThis.setTimeout = origSetTimeout
      aggregator.stop()
      aggregator.flushAll()
    }
  })

  it('caps synchronous flush count per drainDueTraces tick and completes over subsequent immediates', async () => {
    const aggregator = new TraceAggregator({
      gracePeriodMs: 10,
      maxFinalizationDelayMs: 50,
      maxFinalizationsPerTick: 8,
    })

    try {
      const baseTime = Date.now()
      for (let i = 0; i < 25; i++) {
        aggregator.addSpan({
          traceId: `cap-trace-${i}`,
          spanId: `root-${i}`,
          name: 'GET /cap',
          startTime: baseTime,
          endTime: baseTime + 2,
          duration: 2,
          status: 'ok',
          isSampled: false,
        })
      }

      // Advance past dueAt, invoke drainDueTraces once synchronously via private hook check
      await new Promise<void>(resolve => setTimeout(resolve, 1))
      const snap = (aggregator as unknown as {
        scheduled: Map<string, number>
        drainDueTraces: () => void
        clearWheelTimers: () => void
      })
      snap.clearWheelTimers()
      const past = performance.now() - 10
      for (const id of snap.scheduled.keys()) snap.scheduled.set(id, past)

      snap.drainDueTraces()
      // Exactly 8 flushed synchronously, leaving 17 for setImmediate continuation
      assert.equal(aggregator.pendingCount, 17)

      const deadline = Date.now() + 1000
      while (aggregator.pendingCount > 0 && Date.now() < deadline) {
        await new Promise<void>(resolve => setTimeout(resolve, 10))
      }
      assert.equal(aggregator.pendingCount, 0)
    } finally {
      aggregator.stop()
      aggregator.flushAll()
    }
  })

  it('scales drain cap above backlog threshold and supports bounded flushBatch chunks', () => {
    const aggregator = new TraceAggregator({
      maxPendingTraces: 1200,
      gracePeriodMs: 10,
      maxFinalizationDelayMs: 50,
      maxFinalizationsPerTick: 8,
    })

    try {
      const baseTime = Date.now()
      for (let i = 0; i < 600; i++) {
        aggregator.addSpan({
          traceId: `backlog-trace-${i}`,
          spanId: `root-${i}`,
          name: 'GET /backlog',
          startTime: baseTime,
          endTime: baseTime + 2,
          duration: 2,
          status: 'ok',
          isSampled: false,
        })
      }

      const snap = (aggregator as unknown as {
        scheduled: Map<string, number>
        drainDueTraces: () => void
        clearWheelTimers: () => void
      })
      snap.clearWheelTimers()
      const past = performance.now() - 10
      for (const id of snap.scheduled.keys()) snap.scheduled.set(id, past)

      snap.drainDueTraces()
      // Backlog >= 25% of 1200 (300) raises effective cap up to 256 instead of starving at 8
      assert.equal(aggregator.pendingCount, 600 - 256)

      // Bounded flushBatch drains chunks cleanly without dropping
      assert.equal(aggregator.flushBatch(100), 100)
      assert.equal(aggregator.pendingCount, 244)
      assert.equal(aggregator.flushBatch(500), 244)
      assert.equal(aggregator.pendingCount, 0)
    } finally {
      aggregator.stop()
      aggregator.flushAll()
    }
  })

  it('caps backlog catch-up using 50% of remaining event-pipeline headroom with a safe minimum drain', async () => {
    const remoteClient = new RemoteConfigClient({
      apiKey: 'test-api-key-1234567890abcdef',
      baseUrl: 'http://127.0.0.1:8000',
    })
    ConfigManager.getInstance().initialize(remoteClient, {
      ...TEST_REMOTE_CONFIG,
      killswitches: { ...TEST_REMOTE_CONFIG.killswitches, disableTransport: true },
    })
    client.setState('initializing')
    client.setState('initialized')

    const aggregator = new TraceAggregator({
      maxPendingTraces: 1200,
      gracePeriodMs: 10,
      maxFinalizationDelayMs: 50,
      maxFinalizationsPerTick: 8,
    })

    try {
      const baseTime = Date.now()
      for (let i = 0; i < 600; i++) {
        aggregator.addSpan({
          traceId: `headroom-trace-${i}`,
          spanId: `root-${i}`,
          name: 'GET /headroom',
          startTime: baseTime,
          endTime: baseTime + 2,
          duration: 2,
          status: 'ok',
          isSampled: false,
        })
      }

      // Synchronously occupy 980 of 1,000 pending pipeline slots -> headroom = 20 -> cap = floor(20 * 0.5) = 10.
      for (let i = 0; i < 980; i++) {
        assert.equal(enqueueEvent({ type: 'log', eventId: `fill-${i}`, message: 'fill', timestamp: baseTime } as any).accepted, true)
      }
      assert.equal(getPipelineHeadroom(), 20)

      const snap = (aggregator as unknown as {
        scheduled: Map<string, number>
        drainDueTraces: () => void
        clearWheelTimers: () => void
      })
      snap.clearWheelTimers()
      const past = performance.now() - 10
      for (const id of snap.scheduled.keys()) snap.scheduled.set(id, past)

      snap.drainDueTraces()
      assert.equal(aggregator.pendingCount, 590)

      // Fill 16 more slots -> headroom = 4 -> floor(4 * 0.5) = 2, floored up to safe minDrain = 8.
      for (let i = 980; i < 996; i++) {
        assert.equal(enqueueEvent({ type: 'log', eventId: `fill-${i}`, message: 'fill', timestamp: baseTime } as any).accepted, true)
      }
      assert.equal(getPipelineHeadroom(), 4)
      snap.clearWheelTimers()
      snap.drainDueTraces()
      assert.equal(aggregator.pendingCount, 582)
    } finally {
      aggregator.stop()
      aggregator.flushAll()
      await drainPendingEventProcessing(true)
      resetEventPipeline()
      if (client.getState() === 'initialized') client.setState('stopping')
      if (client.getState() === 'stopping') client.setState('stopped')
      if (client.getState() === 'stopped') client.setState('created')
      ConfigManager.reset()
    }
  })

  it('handles single-span fast path and multi-span orphan duration aggregation identically', async () => {
    const remoteClient = new RemoteConfigClient({
      apiKey: 'test-api-key-1234567890abcdef',
      baseUrl: 'http://127.0.0.1:8000',
    })
    const emitted: any[] = []
    ConfigManager.getInstance().initialize(remoteClient, {
      ...TEST_REMOTE_CONFIG,
      features: { ...TEST_REMOTE_CONFIG.features, tracing: true },
      sampling: { ...TEST_REMOTE_CONFIG.sampling, traces: 1, spans: 0 },
      killswitches: { ...TEST_REMOTE_CONFIG.killswitches, disableTransport: false },
    })
    client.setState('initializing')
    client.setState('initialized')
    const capturePlugin = {
      meta: { name: 'capture-traces', version: '1.0.0' },
      processEvent(event: any) {
        if (event.type === 'trace') emitted.push(event)
        return null
      },
    }
    client.registerPlugin(capturePlugin)
    const aggregator = new TraceAggregator({ slowTraceThresholdMs: 500 })
    try {
      aggregator.addSpan({
        traceId: 'single-ok', spanId: 'r1', name: 'GET /ok',
        startTime: 100, endTime: 112, duration: 12, status: 'ok', isSampled: true,
        attributes: Object.create(null), events: [], links: [],
      })
      aggregator.flushTraceImmediately('single-ok')

      aggregator.addSpan({
        traceId: 'single-err', spanId: 'r2', name: 'GET /err',
        startTime: 200, endTime: 205, duration: 5, status: 'error', isSampled: false,
        attributes: Object.create(null), events: [], links: [],
      })
      aggregator.flushTraceImmediately('single-err')

      aggregator.addSpan({
        traceId: 'multi-orphan', spanId: 'root', name: 'GET /multi',
        startTime: 100, endTime: 120, duration: 20, status: 'ok', isSampled: true,
        attributes: Object.create(null), events: [], links: [],
      })
      aggregator.addSpan({
        traceId: 'multi-orphan', spanId: 'orphan-child', parentSpanId: 'missing-parent', name: 'db.query',
        startTime: 90, endTime: 150, duration: 60, status: 'ok', isSampled: true,
        attributes: Object.create(null), events: [], links: [],
      })
      aggregator.flushTraceImmediately('multi-orphan')

      await drainPendingEventProcessing(true)
      const ok = emitted.find(e => e.traceId === 'single-ok')
      const err = emitted.find(e => e.traceId === 'single-err')
      const multi = emitted.find(e => e.traceId === 'multi-orphan')
      assert.equal(ok?.spanCount, 1)
      assert.equal(ok?.isPartial, false)
      assert.equal(ok?.totalDuration, 12)
      assert.equal(err?.hasError, true)
      assert.equal(err?.tailSampled, true)
      assert.equal(multi?.spanCount, 2)
      assert.equal(multi?.totalDuration, 60)
      assert.equal(multi?.rootSpan?.children?.length, 1)
      assert.equal(multi?.rootSpan?.children?.[0]?.spanId, 'orphan-child')
      assert.equal(aggregator.bufferedBytes, 0)
    } finally {
      client.unregisterPlugin(capturePlugin)
      aggregator.stop()
      aggregator.flushAll()
      await drainPendingEventProcessing(true)
      resetEventPipeline()
      if (client.getState() === 'initialized') client.setState('stopping')
      if (client.getState() === 'stopping') client.setState('stopped')
      if (client.getState() === 'stopped') client.setState('created')
      ConfigManager.reset()
    }
  })
})
