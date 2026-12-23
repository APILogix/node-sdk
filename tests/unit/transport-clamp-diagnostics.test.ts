import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { TEST_REMOTE_CONFIG } from '../fixtures/remote-config.js'
import { TransportRouter, clampRouteConfig, MIN_FLUSH_INTERVAL_MS } from '../../src/transport/transport-router.js'
import { setLogger } from '../../src/utils/logger.js'
import type { TransportRemoteConfig } from '../../src/types/config.js'

function makeTransport(flushIntervalMs: number, batchSize: number): TransportRemoteConfig {
  return {
    ...TEST_REMOTE_CONFIG.transport,
    routes: {
      ...TEST_REMOTE_CONFIG.transport.routes,
      traces: { ...TEST_REMOTE_CONFIG.transport.routes.traces, flushIntervalMs, batchSize },
      requests: { ...TEST_REMOTE_CONFIG.transport.routes.requests, flushIntervalMs, batchSize },
      spans: { ...TEST_REMOTE_CONFIG.transport.routes.spans, flushIntervalMs, batchSize },
      errors: { ...TEST_REMOTE_CONFIG.transport.routes.errors, flushIntervalMs: 100, batchSize: 100 },
      crons: { ...TEST_REMOTE_CONFIG.transport.routes.crons, flushIntervalMs: 0, batchSize: 1 },
    },
  }
}

describe('Item H (#14): flush interval / batch size clamp diagnostics', () => {
  afterEach(async () => {
    setLogger(undefined)
    await TransportRouter.reset()
  })

  it('exposes clampedRoutes in getDebugState() and logs a one-time rate-limited debug message when requested != resolved', async () => {
    const debugLogs: Array<{ msg: string; ctx?: Record<string, unknown> | undefined }> = []
    setLogger({
      debug: (msg, ctx) => { debugLogs.push({ msg, ctx }) },
      info: () => {},
      warn: () => {},
      error: () => {},
    })

    const fetchImpl: typeof fetch = async () => new Response('{"success":true}', { status: 200 })
    const cfg = makeTransport(123, 7)

    const router1 = await TransportRouter.initialize(cfg, 'test-key-123456', fetchImpl, TEST_REMOTE_CONFIG.limits)
    const state = router1.getDebugState()

    // Fix 1 clamps remain intact
    assert.equal(clampRouteConfig('traces', 7, 123, TEST_REMOTE_CONFIG.limits.maxPayloadSize).flushIntervalMs, MIN_FLUSH_INTERVAL_MS)
    assert.equal(state.clampedRoutes.traces?.requestedFlushIntervalMs, 123)
    assert.equal(state.clampedRoutes.traces?.resolvedFlushIntervalMs, MIN_FLUSH_INTERVAL_MS)
    assert.equal(state.clampedRoutes.traces?.requestedBatchSize, 7)
    assert.equal(state.clampedRoutes.traces?.resolvedBatchSize, 100)
    assert.ok(state.clampedRoutes.traces?.reasons.includes('flushIntervalMs_below_min'))
    assert.ok(state.clampedRoutes.traces?.reasons.includes('batchSize_below_floor'))

    // Unchanged immediate routes are omitted from clampedRoutes
    assert.equal(state.clampedRoutes.errors, undefined)
    assert.equal(state.clampedRoutes.crons, undefined)

    const traceDebugCount1 = debugLogs.filter(
      l => l.msg === '[TransportRouter] Requested vs resolved transport batch/flush settings differ' && l.ctx?.route === 'traces'
    ).length
    assert.equal(traceDebugCount1, 1, 'must emit one-time debug log for differing route config')

    // Re-initialize with identical config: debug log must be rate-limited (still 1)
    await TransportRouter.initialize(cfg, 'test-key-123456', fetchImpl, TEST_REMOTE_CONFIG.limits)
    const traceDebugCount2 = debugLogs.filter(
      l => l.msg === '[TransportRouter] Requested vs resolved transport batch/flush settings differ' && l.ctx?.route === 'traces'
    ).length
    assert.equal(traceDebugCount2, 1, 'repeated identical clamp must not spam debug logs')
  })
})
