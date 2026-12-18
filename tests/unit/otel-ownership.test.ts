import { it } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as tick } from 'node:timers/promises'
import { createContextStore, getRequestContext, withContext } from '../../src/core/context.js'
import { applyScopeToEvent } from '../../src/core/scope.js'
import { TraceAggregator } from '../../src/tracing/trace-aggregator.js'
import { computeExclusiveDuration } from '../../src/tracing/span-duration.js'

it('isolates concurrent owned snapshots and preserves the copy boundary for external callers', async () => {
  await Promise.all(Array.from({ length: 64 }, async (_, i) => {
    const id = String(i)
    const store = createContextStore(id, 4, { tags: { tenant: id }, userId: id })
    await withContext(store, async () => {
      await tick()
      assert.equal(getRequestContext()?.requestId, id)
      const external = { type: 'request' }
      const copy = applyScopeToEvent(external)
      assert.deepEqual(external, { type: 'request' })
      const owned = { ...external }
      assert.equal(applyScopeToEvent(owned, true), owned)
      assert.deepEqual(owned, copy)
      assert.deepEqual(copy.tags, { tenant: id })
      assert.deepEqual(copy.user, { id })
    })
  }))
  assert.equal(getRequestContext(), undefined)
})

it('tracks a remote root ending before a local child on the immediate end path', () => {
  const agg = new TraceAggregator({ gracePeriodMs: 50, maxFinalizationDelayMs: 200 })
  const traceId = 'a'.repeat(32)
  const root = 'b'.repeat(16)
  const child = 'c'.repeat(16)
  agg.onSpanStart(traceId, root)
  agg.onSpanStart(traceId, child)
  agg.addSpan({ traceId, spanId: root, parentSpanId: 'd'.repeat(16), parentIsRemote: true }, true)
  agg.onSpanEnd(traceId, root, true)
  assert.equal(agg.getTraceState(traceId), 'ROOT_ENDED')
  assert.equal(agg.getActiveSpanCount(traceId), 1)
  agg.addSpan({ traceId, spanId: child, parentSpanId: root }, true)
  agg.onSpanEnd(traceId, child, false)
  assert.equal(agg.getTraceState(traceId), 'QUIESCING')
  assert.equal(agg.getActiveSpanCount(traceId), 0)
  agg.stop()
})

it('computes the same clamped coverage for one child as two overlapping children', () => {
  const child = { startTime: 99, endTime: 106 }
  const single = computeExclusiveDuration(100, 110, [child])
  assert.equal(single.exclusiveDuration, 4)
  assert.deepEqual(single, computeExclusiveDuration(100, 110, [child, child]))
})
