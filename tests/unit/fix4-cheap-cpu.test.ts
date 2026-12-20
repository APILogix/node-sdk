import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { trace, context as otelContext } from '@opentelemetry/api'
import { TraceAggregator, getTraceAggregator, getTraceAggregatorCounters, resetTraceAggregator } from '../../src/tracing/trace-aggregator.js'
import { enqueueEvent, drainPendingEventProcessing, resetEventPipeline } from '../../src/core/event-pipeline.js'
import { loadShedder } from '../../src/transport/load-shedder.js'
import { quotaController } from '../../src/core/quota-controller.js'
import { adaptivePressure } from '../../src/utils/adaptive-pressure.js'
import { createContextStore, withContext } from '../../src/core/context.js'
import { client } from '../../src/core/client.js'
import { init } from '../../src/core/init.js'
import { shutdown } from '../../src/core/lifecycle.js'
import { TEST_REMOTE_CONFIG } from '../fixtures/remote-config.js'

function mockInitFetch(configOverrides: Record<string, unknown> = {}) {
  const cfg = { ...TEST_REMOTE_CONFIG, ...configOverrides }
  return (async (url: RequestInfo | URL) => {
    if (String(url).includes('/v1/init')) {
      return new Response(JSON.stringify({
        success: true,
        ...cfg.sdk,
        config: cfg,
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    return new Response('{"accepted":true}', { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
}

describe('Fix 4: O(1) markFinalized and cached classifyEvent', () => {
  const origFetch = globalThis.fetch
  const origPulseBaseUrl = process.env['PULSE_BASE_URL']

  afterEach(async () => {
    globalThis.fetch = origFetch
    if (origPulseBaseUrl === undefined) delete process.env['PULSE_BASE_URL']
    else process.env['PULSE_BASE_URL'] = origPulseBaseUrl
    resetTraceAggregator()
    resetEventPipeline()
    await shutdown(2_000)
  })

  // ─── A1: Ring buffer tests for markFinalized ──────────────────────────────

  it('A1: retains the 10,000th id and evicts the oldest on the 10,001st without finalizedOrder array', () => {
    const agg = new TraceAggregator({ orphanTimeoutMs: 60_000, sweepIntervalMs: 60_000 })
    try {
      const mark = (agg as unknown as { markFinalized: (id: string) => void }).markFinalized.bind(agg)
      assert.equal('finalizedOrder' in (agg as object), false, 'finalizedOrder array must be removed')

      for (let i = 0; i < 10_000; i++) mark(`t-${i}`)
      assert.equal(agg.isFinalized('t-0'), true)
      assert.equal(agg.isFinalized('t-9999'), true)

      mark('t-10000')
      assert.equal(agg.isFinalized('t-0'), false, '10,001st id must evict oldest (t-0)')
      assert.equal(agg.isFinalized('t-1'), true)
      assert.equal(agg.isFinalized('t-9999'), true)
      assert.equal(agg.isFinalized('t-10000'), true)
    } finally {
      agg.stop()
    }
  })

  it('A1: wraps around past 25,000 distinct ids, evicting oldest FIFO and retaining newest 10,000', () => {
    const agg = new TraceAggregator({ orphanTimeoutMs: 60_000, sweepIntervalMs: 60_000 })
    try {
      const mark = (agg as unknown as { markFinalized: (id: string) => void }).markFinalized.bind(agg)
      const total = 25_000
      for (let i = 0; i < total; i++) mark(`w-${i}`)

      for (let i = 0; i < total - 10_000; i++) {
        assert.equal(agg.isFinalized(`w-${i}`), false, `expected w-${i} to be evicted`)
      }
      for (let i = total - 10_000; i < total; i++) {
        assert.equal(agg.isFinalized(`w-${i}`), true, `expected w-${i} to be retained`)
      }
    } finally {
      agg.stop()
    }
  })

  it('A1: duplicate finalize does not occupy two slots, evict early, or leave stale ring slots', () => {
    const agg = new TraceAggregator({ orphanTimeoutMs: 60_000, sweepIntervalMs: 60_000 })
    try {
      const mark = (agg as unknown as { markFinalized: (id: string) => void }).markFinalized.bind(agg)
      for (let i = 0; i < 9_999; i++) mark(`d-${i}`)

      // Finalize existing ids repeatedly before hitting cap.
      mark('d-0')
      mark('d-1')
      mark('d-5000')
      assert.equal(agg.isFinalized('d-0'), true, 'duplicates must not evict d-0 early')

      // Adding the 10,000th distinct id must still fit with zero evictions.
      mark('d-9999')
      assert.equal(agg.isFinalized('d-0'), true, '10,000th distinct id must not evict d-0')

      // 10,001st evicts d-0 only once; subsequent ids must evict d-1, d-2, ...
      // without hitting any stale ring slot for d-0, d-1, or d-5000.
      mark('d-10000')
      assert.equal(agg.isFinalized('d-0'), false)
      assert.equal(agg.isFinalized('d-1'), true)

      mark('d-10001')
      assert.equal(agg.isFinalized('d-1'), false)
      assert.equal(agg.isFinalized('d-2'), true)

      // Advance past slot 5000 and verify d-5000 stays live until its true FIFO turn.
      for (let i = 10_002; i < 15_000; i++) mark(`d-${i}`)
      assert.equal(agg.isFinalized('d-5000'), true, 'd-5000 must stay live until FIFO turn')
      mark('d-15000')
      assert.equal(agg.isFinalized('d-5000'), false, 'd-5000 evicted strictly in FIFO order')
      assert.equal(agg.isFinalized('d-5001'), true)
    } finally {
      agg.stop()
    }
  })

  it('A1: evicted id behaves as unknown on addSpan while retained finalized id returns late', () => {
    const agg = new TraceAggregator({ orphanTimeoutMs: 60_000, sweepIntervalMs: 60_000 })
    try {
      const mark = (agg as unknown as { markFinalized: (id: string) => void }).markFinalized.bind(agg)
      for (let i = 0; i < 10_001; i++) mark(`e-${i}`)

      // e-0 was evicted; e-1 and e-10000 are retained.
      assert.equal(agg.getTraceState('e-0'), 'UNKNOWN')
      assert.equal(agg.getTraceState('e-1'), 'FINALIZED')
      assert.equal(agg.getTraceState('e-10000'), 'FINALIZED')

      const evictedResult = agg.addSpan({
        traceId: 'e-0', spanId: 'sp-evicted', name: 'child', startTime: 1, endTime: 2, duration: 1,
      }, true)
      assert.equal(evictedResult, 'buffered', 'evicted traceId must behave as unknown, not late-after-finalize')

      const retainedResult = agg.addSpan({
        traceId: 'e-1', spanId: 'sp-retained', name: 'late-child', startTime: 1, endTime: 2, duration: 1,
      }, true)
      assert.equal(retainedResult, 'late', 'retained finalized traceId must return late')
    } finally {
      agg.stop()
    }
  })

  it('A1: late span for a retained finalized id is still counted in lateSpansEmitted and emitted standalone', async () => {
    process.env['PULSE_BASE_URL'] = 'http://localhost:8000'
    const captured: Array<Record<string, unknown>> = []
    globalThis.fetch = mockInitFetch({
      features: { ...TEST_REMOTE_CONFIG.features, tracing: true },
      sampling: { ...TEST_REMOTE_CONFIG.sampling, traces: 1, spans: 0 },
    })

    await init({
      apiKey: 'fix4-late-span-ring-key',
      handleSignals: false,
      offlineQueue: false,
      beforeSend: (ev: Record<string, unknown>) => { captured.push(ev); return ev },
    })

    const tracer = trace.getTracer('fix4-late')
    const agg = getTraceAggregator()
    agg.resetCounters()

    const parent = tracer.startSpan('parent-op')
    const lateChild = tracer.startSpan('late-op', undefined, trace.setSpan(otelContext.active(), parent))
    const traceId = parent.spanContext().traceId
    parent.end()
    agg.flushTraceImmediately(traceId)
    assert.equal(agg.isFinalized(traceId), true)

    // Add 9,999 more finalized traces so traceId sits at the oldest retained slot (still retained!).
    const mark = (agg as unknown as { markFinalized: (id: string) => void }).markFinalized.bind(agg)
    for (let i = 0; i < 9_999; i++) mark(`pad-${i}`)
    assert.equal(agg.isFinalized(traceId), true, 'traceId must still be retained at slot 10,000')

    lateChild.end()
    await drainPendingEventProcessing()

    assert.equal(getTraceAggregatorCounters().lateSpansEmitted, 1, 'late span must increment lateSpansEmitted')
    assert.equal(
      captured.filter(e => e['type'] === 'span' && e['traceId'] === traceId && e['name'] === 'late-op').length,
      1,
      'late span for retained finalized id must be emitted standalone',
    )
  })

  // ─── A2: classifyEvent cache & invalidation tests ─────────────────────────

  it('A2: unmodified event keeps cached value and calls loadShedder.classifyEvent exactly once', async t => {
    process.env['PULSE_BASE_URL'] = 'http://localhost:8000'
    globalThis.fetch = mockInitFetch()
    await init({ apiKey: 'fix4-classify-once-key', handleSignals: false, offlineQueue: false })

    const spy = t.mock.method(loadShedder, 'classifyEvent')
    const receipt = enqueueEvent({
      type: 'message',
      message: 'classify-once-check',
      level: 'info',
      timestamp: Date.now(),
    } as any)
    assert.equal(receipt.accepted, true)
    await receipt.processed
    await drainPendingEventProcessing()

    assert.equal(spy.mock.callCount(), 1, `expected classifyEvent to be called once, got ${spy.mock.callCount()}`)
  })

  it('A2: reclassifies when beforeSend downgrades an event, so shedding and routing use the new priority', async t => {
    process.env['PULSE_BASE_URL'] = 'http://localhost:8000'
    globalThis.fetch = mockInitFetch({
      features: { ...TEST_REMOTE_CONFIG.features, errors: true },
      sampling: { ...TEST_REMOTE_CONFIG.sampling, errors: 1, messages: 1 },
    })

    // Under PRESSURED state, p1_error passes admission while p3_low must be shed.
    t.mock.method(adaptivePressure, 'getState', () => 'PRESSURED')

    await init({
      apiKey: 'fix4-beforesend-downgrade-key',
      handleSignals: false,
      offlineQueue: false,
      beforeSend: (ev: Record<string, unknown>) => {
        if (ev['type'] === 'error') {
          return { ...ev, type: 'message', message: 'downgraded-by-beforeSend', severity: 'info' }
        }
        return ev
      },
    })

    const classifySpy = t.mock.method(loadShedder, 'classifyEvent')
    const shedSpy = t.mock.method(loadShedder, 'shouldShed')
    const quotaSpy = t.mock.method(quotaController, 'shouldAdmit')

    const receipt = enqueueEvent({
      type: 'error',
      message: 'will-be-downgraded',
      severity: 'error',
      timestamp: Date.now(),
    } as any)
    assert.equal(receipt.accepted, true, 'initial p1_error passes admission')
    const routed = await receipt.processed
    assert.equal(routed, false, 'downgraded p3_low event must be shed after reclassification under PRESSURED')
    assert.equal(classifySpy.mock.callCount(), 2, 'must reclassify after beforeSend modified event')
    assert.equal(shedSpy.mock.callCount(), 2, 'must re-run shouldShed with the new priority')
    assert.equal(quotaSpy.mock.calls[0]?.arguments[0], 'p1_error')
    assert.equal(shedSpy.mock.calls[1]?.arguments[1], 'p3_low')
  })

  it('A2: reclassifies when an eventProcessor upgrades an event, so routing/quota uses the new priority', async t => {
    process.env['PULSE_BASE_URL'] = 'http://localhost:8000'
    globalThis.fetch = mockInitFetch({
      features: { ...TEST_REMOTE_CONFIG.features, errors: true },
      sampling: { ...TEST_REMOTE_CONFIG.sampling, errors: 1, messages: 1 },
    })

    await init({
      apiKey: 'fix4-extension-upgrade-key',
      handleSignals: false,
      offlineQueue: false,
    })

    client.registerEventProcessor((ev: any) => {
      if (ev.type === 'message') {
        return { ...ev, type: 'error', severity: 'fatal', mechanism: 'uncaughtException' }
      }
      return ev
    })

    const classifySpy = t.mock.method(loadShedder, 'classifyEvent')
    const quotaSpy = t.mock.method(quotaController, 'shouldAdmit')

    const receipt = enqueueEvent({
      type: 'message',
      message: 'upgrade-me',
      timestamp: Date.now(),
    } as any)
    assert.equal(receipt.accepted, true)
    const routed = await receipt.processed
    assert.equal(routed, true)
    assert.equal(classifySpy.mock.callCount(), 2, 'must reclassify after eventProcessor modified event')
    assert.deepEqual(
      quotaSpy.mock.calls.map(c => c.arguments[0]),
      ['p3_low', 'p0_critical'],
      'routing quota check must observe upgraded p0_critical priority',
    )
  })

  it('A2: invalidates cache when normalizer lowercases uppercase log.level (ERROR -> error)', async t => {
    process.env['PULSE_BASE_URL'] = 'http://localhost:8000'
    globalThis.fetch = mockInitFetch({
      features: { ...TEST_REMOTE_CONFIG.features, logging: true },
      sampling: { ...TEST_REMOTE_CONFIG.sampling, logs: 1 },
    })

    await init({ apiKey: 'fix4-log-level-case-key', handleSignals: false, offlineQueue: false })

    const classifySpy = t.mock.method(loadShedder, 'classifyEvent')
    const quotaSpy = t.mock.method(quotaController, 'shouldAdmit')

    const receipt = enqueueEvent({
      type: 'log',
      level: 'ERROR',
      message: 'uppercase error log',
      timestamp: Date.now(),
    } as any)
    assert.equal(receipt.accepted, true)
    await receipt.processed

    assert.equal(classifySpy.mock.callCount(), 2, 'normalizer changing log.level case must invalidate cache')
    assert.deepEqual(
      quotaSpy.mock.calls.map(c => c.arguments[0]),
      ['p3_low', 'p1_error'],
      'routing quota check must use normalized p1_error priority',
    )
  })

  it('A2: invalidates cache when enrichFromContext overwrites requestId onto a correlated error group', async t => {
    process.env['PULSE_BASE_URL'] = 'http://localhost:8000'
    globalThis.fetch = mockInitFetch({
      features: { ...TEST_REMOTE_CONFIG.features, tracing: true },
      sampling: { ...TEST_REMOTE_CONFIG.sampling, traces: 1, spans: 1 },
    })

    await init({ apiKey: 'fix4-context-reqid-key', handleSignals: false, offlineQueue: false })

    // Prime groupTracker so req-err has an active error.
    loadShedder.classifyEvent({ type: 'error', requestId: 'req-err', eventId: 'err-1' })

    const classifySpy = t.mock.method(loadShedder, 'classifyEvent')
    const quotaSpy = t.mock.method(quotaController, 'shouldAdmit')

    const store = createContextStore('req-err', 10)
    const receipt = withContext(store, () => enqueueEvent({
      type: 'span',
      eventId: 'sp-1',
      spanId: 's-1',
      requestId: 'req-other',
      name: 'db.query',
      startTime: Date.now(),
      endTime: Date.now() + 5,
      duration: 5,
      status: 'ok',
      attributes: {},
      events: [],
      links: [],
    } as any))
    assert.equal(receipt.accepted, true)
    await receipt.processed

    assert.equal(classifySpy.mock.callCount(), 2, 'enrichFromContext changing requestId must invalidate cache')
    assert.deepEqual(
      quotaSpy.mock.calls.map(c => c.arguments[0]),
      ['p2_request', 'p1_error'],
      'reclassification must promote span to p1_error for the overwritten requestId group',
    )
  })

  it('A2: cached priority never leaks across concurrent enqueues of different event priorities', async t => {
    process.env['PULSE_BASE_URL'] = 'http://localhost:8000'
    globalThis.fetch = mockInitFetch({
      features: { ...TEST_REMOTE_CONFIG.features, errors: true, logging: true, tracing: true, requestCapture: true },
      sampling: { ...TEST_REMOTE_CONFIG.sampling, errors: 1, logs: 1, messages: 1, requests: 1 },
    })

    await init({ apiKey: 'fix4-no-leak-key', handleSignals: false, offlineQueue: false })

    const quotaSpy = t.mock.method(quotaController, 'shouldAdmit')
    const classifySpy = t.mock.method(loadShedder, 'classifyEvent')

    const receipts = [
      enqueueEvent({ type: 'error', eventId: 'c-fatal', severity: 'fatal', mechanism: 'uncaughtException', message: 'f', timestamp: Date.now() } as any),
      enqueueEvent({ type: 'message', eventId: 'c-msg', message: 'm', timestamp: Date.now() } as any),
      enqueueEvent({ type: 'request', eventId: 'c-req', requestId: 'r-1', method: 'GET', url: '/ok', statusCode: 200, duration: 1, timestamp: Date.now() } as any),
      enqueueEvent({ type: 'error', eventId: 'c-err', severity: 'error', message: 'e', timestamp: Date.now() } as any),
    ]
    for (const r of receipts) assert.equal(r.accepted, true)
    await Promise.all(receipts.map(r => r.processed))
    await drainPendingEventProcessing()

    assert.equal(classifySpy.mock.callCount(), 4, 'each unmodified concurrent event must classify exactly once')
    const seenPriorities = quotaSpy.mock.calls.map(c => c.arguments[0])
    assert.deepEqual(
      seenPriorities.slice(0, 4),
      ['p0_critical', 'p3_low', 'p2_request', 'p1_error'],
      'admission quota checks must match each enqueued event priority',
    )
    assert.equal(seenPriorities.length, 8, 'expected 4 admission + 4 routing quota checks')
    assert.deepEqual(
      [...seenPriorities.slice(4)].sort(),
      ['p0_critical', 'p1_error', 'p2_request', 'p3_low'],
      'routing quota checks must preserve all 4 distinct priorities without cross-event leakage',
    )
  })
})
