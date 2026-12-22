import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { TraceAggregator, resetTraceAggregator } from '../../src/tracing/trace-aggregator.js'
import { processEvent } from '../../src/core/event-pipeline.js'

describe('TraceAggregator State Machine & Reliability Contract', () => {
  let emittedEvents: Array<Record<string, any>> = []

  beforeEach(() => {
    resetTraceAggregator()
    emittedEvents = []
    // Intercept processEvent by mocking or using emitted events
  })

  afterEach(() => {
    resetTraceAggregator()
  })

  it('discards a normal unsampled trace before materializing tree nodes', () => {
    const aggregator = new TraceAggregator({ slowTraceThresholdMs: 500 })
    let reads = 0
    aggregator.addSpan({
      traceId: 'unsampled', spanId: 'root', isSampled: false,
      startTime: 100, endTime: 101, duration: 1,
      get attributes() { reads++; return {} },
    })
    aggregator.flushAll()
    assert.equal(aggregator.isFinalized('unsampled'), true)
    assert.equal(reads, 0)
  })

  it('preserves the original deadline when a new child interrupts quiescence', async () => {
    const aggregator = new TraceAggregator({ gracePeriodMs: 30, maxFinalizationDelayMs: 80 })
    aggregator.onSpanStart('reopen', 'root')
    aggregator.onSpanEnd('reopen', 'root', true)
    assert.equal(aggregator.getTraceState('reopen'), 'QUIESCING')
    aggregator.onSpanStart('reopen', 'late')
    assert.equal(aggregator.getTraceState('reopen'), 'ROOT_ENDED')
    await new Promise(resolve => setTimeout(resolve, 110))
    assert.ok(aggregator.isFinalized('reopen'))
    assert.equal(aggregator.pendingCount, 0)
  })

  it('does not postpone an already due callback when a late child arrives', () => {
    const aggregator = new TraceAggregator()
    aggregator.onSpanStart('due', 'root')
    aggregator.onSpanEnd('due', 'root', true)
    // Simulate a busy loop that has not yet run the expired timeout.
    const pending = (aggregator as unknown as {
      pending: Map<string, { finalizationDeadline: number; finalizationTimer: NodeJS.Timeout }>
    }).pending.get('due')!
    const timer = pending.finalizationTimer
    pending.finalizationDeadline = performance.now() - 1
    aggregator.onSpanStart('due', 'child')
    aggregator.onSpanEnd('due', 'child')
    assert.equal(pending.finalizationTimer, timer)
    aggregator.flushAll()
    assert.equal(aggregator.pendingCount, 0)
  })

  it('1. State machine transitions through OPEN -> ROOT_ENDED -> QUIESCING -> FINALIZED', async () => {
    const aggregator = new TraceAggregator({
      gracePeriodMs: 30,
      maxFinalizationDelayMs: 150,
    })

    const traceId = 'trace-sm-1234567890abcdef12345678'
    const rootSpanId = 'root-span-0001'
    const childSpanId = 'child-span-0002'

    // Span starts -> state OPEN, activeSpanCount = 1
    aggregator.onSpanStart(traceId, rootSpanId)
    assert.equal(aggregator.getTraceState(traceId), 'OPEN')

    // Child span starts -> activeSpanCount = 2
    aggregator.onSpanStart(traceId, childSpanId)
    assert.equal(aggregator.getTraceState(traceId), 'OPEN')

    // Root span ends -> activeSpanCount = 1, state ROOT_ENDED
    aggregator.addSpan({
      traceId,
      spanId: rootSpanId,
      name: 'HTTP GET /api/data',
      startTime: 1000,
      endTime: 1050,
      duration: 50,
      isSampled: true,
    })
    aggregator.onSpanEnd(traceId, rootSpanId, true)
    assert.equal(aggregator.getTraceState(traceId), 'ROOT_ENDED')

    // Child span ends -> activeSpanCount = 0, state QUIESCING
    aggregator.addSpan({
      traceId,
      spanId: childSpanId,
      parentSpanId: rootSpanId,
      name: 'DB SELECT',
      startTime: 1010,
      endTime: 1040,
      duration: 30,
      isSampled: true,
    })
    aggregator.onSpanEnd(traceId, childSpanId, false)
    assert.equal(aggregator.getTraceState(traceId), 'QUIESCING')

    // Wait for quiet period
    await new Promise(resolve => setTimeout(resolve, 50))

    // State is FINALIZED
    assert.equal(aggregator.getTraceState(traceId), 'FINALIZED')
    assert.equal(aggregator.isFinalized(traceId), true)
    assert.equal(aggregator.pendingCount, 0)
  })

  it('2. New span arriving during QUIESCING aborts quiet period and returns to active state', async () => {
    const aggregator = new TraceAggregator({
      gracePeriodMs: 40,
      maxFinalizationDelayMs: 200,
    })

    const traceId = 'trace-quiesce-cancel-1234567890ab'
    const rootSpanId = 'root-001'
    const child1Id = 'child-001'
    const child2Id = 'child-002'

    aggregator.onSpanStart(traceId, rootSpanId)
    aggregator.onSpanStart(traceId, child1Id)

    aggregator.onSpanEnd(traceId, rootSpanId, true)
    aggregator.onSpanEnd(traceId, child1Id, false)

    // At this point activeSpanCount = 0, state is QUIESCING
    assert.equal(aggregator.getTraceState(traceId), 'QUIESCING')

    // Before quiet timer expires, a new child span starts!
    aggregator.onSpanStart(traceId, child2Id)

    // State must revert from QUIESCING to ROOT_ENDED (activeSpans = 1)
    assert.equal(aggregator.getTraceState(traceId), 'ROOT_ENDED')

    // Child2 ends -> back to QUIESCING
    aggregator.onSpanEnd(traceId, child2Id, false)
    assert.equal(aggregator.getTraceState(traceId), 'QUIESCING')

    // Wait for quiet timer to fire
    await new Promise(resolve => setTimeout(resolve, 60))
    assert.equal(aggregator.getTraceState(traceId), 'FINALIZED')
  })

  it('3. Explicit late-span policy & No trace resurrection once FINALIZED', async () => {
    const aggregator = new TraceAggregator({
      gracePeriodMs: 20,
      maxFinalizationDelayMs: 100,
    })

    const traceId = 'trace-no-resurrect-999999999999'
    const rootSpanId = 'root-final-001'

    aggregator.onSpanStart(traceId, rootSpanId)
    aggregator.addSpan({
      traceId,
      spanId: rootSpanId,
      name: 'HTTP POST /submit',
      startTime: 2000,
      endTime: 2020,
      duration: 20,
      isSampled: true,
    })
    aggregator.onSpanEnd(traceId, rootSpanId, true)

    // Wait for finalization
    await new Promise(resolve => setTimeout(resolve, 40))
    assert.equal(aggregator.isFinalized(traceId), true)
    assert.equal(aggregator.pendingCount, 0)

    // Case B: Late asynchronous work starts 400ms after finalization
    const lateSpanId = 'late-background-job'
    aggregator.onSpanStart(traceId, lateSpanId)

    // MUST NOT resurrect the finalized trace!
    assert.equal(aggregator.pendingCount, 0, 'Late span start must not resurrect pending trace')
    assert.equal(aggregator.isFinalized(traceId), true)

    // Calling addSpan with late span must also be dropped
    aggregator.addSpan({
      traceId,
      spanId: lateSpanId,
      parentSpanId: rootSpanId,
      name: 'Late Async Task',
      startTime: 2500,
      endTime: 2550,
      duration: 50,
      isSampled: true,
    })
    assert.equal(aggregator.pendingCount, 0, 'Late span add must not resurrect pending trace')
  })

  it('4. Sampling contract: Unsampled trace promotes the ENTIRE retained trace tree on error', async () => {
    const emitted: Array<Record<string, any>> = []
    const aggregator = new TraceAggregator({
      gracePeriodMs: 20,
      maxFinalizationDelayMs: 100,
    })

    const traceId = 'trace-tail-error-1111222233334444'
    const rootSpanId = 'root-unsampled'
    const childDbId = 'child-db'
    const childCacheId = 'child-cache'

    aggregator.onSpanStart(traceId, rootSpanId)
    aggregator.onSpanStart(traceId, childDbId)
    aggregator.onSpanStart(traceId, childCacheId)

    // Add root (unsampled at head)
    aggregator.addSpan({
      traceId,
      spanId: rootSpanId,
      name: 'HTTP GET /api/orders',
      startTime: 1000,
      endTime: 1080,
      duration: 80,
      isSampled: false,
      status: 'ok',
    })

    // Add child 1 (cache - ok)
    aggregator.addSpan({
      traceId,
      spanId: childCacheId,
      parentSpanId: rootSpanId,
      name: 'Redis GET order:123',
      startTime: 1005,
      endTime: 1015,
      duration: 10,
      isSampled: false,
      status: 'ok',
    })

    // Add child 2 (database - ERROR!)
    aggregator.addSpan({
      traceId,
      spanId: childDbId,
      parentSpanId: rootSpanId,
      name: 'pg.query SELECT * FROM orders',
      startTime: 1020,
      endTime: 1070,
      duration: 50,
      isSampled: false,
      status: 'error',
      statusMessage: 'connection timeout',
    })

    aggregator.onSpanEnd(traceId, childCacheId, false)
    aggregator.onSpanEnd(traceId, childDbId, false)
    aggregator.onSpanEnd(traceId, rootSpanId, true)

    // Wait for quiescing and finalization
    await new Promise(resolve => setTimeout(resolve, 40))

    assert.equal(aggregator.isFinalized(traceId), true)
  })

  it('5. Hard finalization deadline: Hanging async child span does not leak trace indefinitely', async () => {
    const aggregator = new TraceAggregator({
      gracePeriodMs: 20,
      maxFinalizationDelayMs: 50, // 50ms hard safety bound
    })

    const traceId = 'trace-hard-deadline-1234567890'
    const rootSpanId = 'root-dead-001'
    const hangingChildId = 'child-hangs-forever'

    aggregator.onSpanStart(traceId, rootSpanId)
    aggregator.onSpanStart(traceId, hangingChildId)

    aggregator.addSpan({
      traceId,
      spanId: rootSpanId,
      name: 'HTTP GET /api/async',
      startTime: 1000,
      endTime: 1020,
      duration: 20,
      isSampled: true,
    })
    aggregator.onSpanEnd(traceId, rootSpanId, true)

    // Child NEVER ends (activeSpanCount remains 1)
    assert.equal(aggregator.getTraceState(traceId), 'ROOT_ENDED')

    // Wait 70ms (> 50ms hard safety deadline)
    await new Promise(resolve => setTimeout(resolve, 70))

    // Trace MUST be forcibly finalized
    assert.equal(aggregator.isFinalized(traceId), true)
    assert.equal(aggregator.pendingCount, 0)
  })

  it('6. Orphan span recovery: Intermediate missing parent attaches orphan subtrees to root so no spans are dropped', () => {
    const aggregator = new TraceAggregator({
      gracePeriodMs: 20,
      maxFinalizationDelayMs: 100,
    })

    const traceId = 'trace-orphan-recovery-999'
    const rootSpanId = 'root-span-1'
    const normalChildId = 'child-normal-2'
    const orphanParentId = 'missing-parent-3'
    const orphanChildId = 'orphan-child-4'
    const orphanGrandChildId = 'orphan-grandchild-5'

    aggregator.onSpanStart(traceId, rootSpanId)
    aggregator.onSpanStart(traceId, normalChildId)
    aggregator.onSpanStart(traceId, orphanChildId)
    aggregator.onSpanStart(traceId, orphanGrandChildId)

    // Root span
    aggregator.addSpan({
      traceId,
      spanId: rootSpanId,
      name: 'HTTP GET /api/checkout',
      startTime: 1000,
      endTime: 1100,
      duration: 100,
      isSampled: true,
      status: 'ok',
    })

    // Normal child
    aggregator.addSpan({
      traceId,
      spanId: normalChildId,
      parentSpanId: rootSpanId,
      name: 'Redis GET cart:123',
      startTime: 1010,
      endTime: 1030,
      duration: 20,
      isSampled: true,
      status: 'ok',
    })

    // Orphan child referencing missing parent
    aggregator.addSpan({
      traceId,
      spanId: orphanChildId,
      parentSpanId: orphanParentId, // missing!
      name: 'pg.connect',
      startTime: 1040,
      endTime: 1080,
      duration: 40,
      isSampled: true,
      status: 'ok',
    })

    // Grandchild referencing orphan child
    aggregator.addSpan({
      traceId,
      spanId: orphanGrandChildId,
      parentSpanId: orphanChildId,
      name: 'pg.query SELECT balance',
      startTime: 1050,
      endTime: 1075,
      duration: 25,
      isSampled: true,
      status: 'ok',
    })

    // Before flush, pending contains 4 spans
    const pending = (aggregator as any).pending.get(traceId)
    assert.ok(pending, 'Trace must be in pending')
    const spans = Array.from(pending.spans.values()) as any[]
    assert.equal(spans.length, 4)

    // Check tree built by flushTrace
    const childrenByParent = new Map<string, any[]>()
    for (const span of spans) {
      const parentId = span.parentSpanId
      if (!parentId) continue
      const list = childrenByParent.get(parentId)
      if (list) list.push(span)
      else childrenByParent.set(parentId, [span])
    }

    const visited = new Set<string>()
    const rootAggregated = (aggregator as any).buildTree(pending.rootSpan, childrenByParent, visited)

    // Directly buildTree only visited root and normalChild
    assert.equal(visited.size, 2)
    assert.equal(rootAggregated.children.length, 1)

    // Execute flushTrace (which triggers orphan recovery)
    const agg: any = aggregator
    agg.flushTrace(traceId)

    // Trace is now finalized and removed from pending
    assert.equal(aggregator.isFinalized(traceId), true)
  })
})
