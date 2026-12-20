import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { TraceAggregator } from '../../src/tracing/trace-aggregator.js'
import { enqueueEvent, drainPendingEventProcessing, resetEventPipeline } from '../../src/core/event-pipeline.js'
import { loadShedder } from '../../src/transport/load-shedder.js'
import { init } from '../../src/core/init.js'
import { shutdown } from '../../src/core/lifecycle.js'
import { TEST_REMOTE_CONFIG } from '../fixtures/remote-config.js'

describe('Fix 4: O(1) markFinalized and cached classifyEvent', () => {
  const origFetch = globalThis.fetch
  const origPulseBaseUrl = process.env['PULSE_BASE_URL']

  afterEach(async () => {
    globalThis.fetch = origFetch
    if (origPulseBaseUrl === undefined) delete process.env['PULSE_BASE_URL']
    else process.env['PULSE_BASE_URL'] = origPulseBaseUrl
    resetEventPipeline()
    await shutdown(2_000)
  })

  it('evicts oldest finalized traces in FIFO order in O(1) without finalizedOrder array or duplicate bloat', () => {
    const agg = new TraceAggregator({ orphanTimeoutMs: 60_000, sweepIntervalMs: 60_000 })
    try {
      const mark = (agg as unknown as { markFinalized: (id: string) => void }).markFinalized.bind(agg)
      assert.equal('finalizedOrder' in (agg as object), false, 'finalizedOrder array must be removed')

      for (let i = 0; i < 10_000; i++) mark(`t-${i}`)
      // Re-marking an existing traceId must not bloat or prematurely evict oldest entries.
      mark('t-0')
      mark('t-1')
      assert.equal(agg.isFinalized('t-0'), true)

      mark('t-10000')
      assert.equal(agg.isFinalized('t-0'), false, 'oldest traceId must be evicted FIFO')
      assert.equal(agg.isFinalized('t-1'), true)
      assert.equal(agg.isFinalized('t-10000'), true)

      mark('t-10001')
      assert.equal(agg.isFinalized('t-1'), false)
      assert.equal(agg.isFinalized('t-2'), true)
      assert.equal(agg.isFinalized('t-10001'), true)
    } finally {
      agg.stop()
    }
  })

  it('calls loadShedder.classifyEvent exactly once per event across enqueue, shouldShed, and routeProcessed', async t => {
    process.env['PULSE_BASE_URL'] = 'http://localhost:8000'
    globalThis.fetch = (async (url: RequestInfo | URL) => {
      if (String(url).includes('/v1/init')) {
        return new Response(JSON.stringify({
          success: true,
          ...TEST_REMOTE_CONFIG.sdk,
          config: TEST_REMOTE_CONFIG,
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return new Response('{"accepted":true}', { status: 200, headers: { 'content-type': 'application/json' } })
    }) as typeof fetch

    await init({ apiKey: 'fix4-classify-cache-key', handleSignals: false, offlineQueue: false })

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
})
