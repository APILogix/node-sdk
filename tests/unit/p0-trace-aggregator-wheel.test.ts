import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { TraceAggregator } from '../../src/tracing/trace-aggregator.js'

describe('P0-5 TraceAggregator single timer wheel & per-tick finalization cap', () => {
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
})
