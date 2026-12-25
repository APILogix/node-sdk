import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { trace } from '@opentelemetry/api'
import { TEST_REMOTE_CONFIG } from '../fixtures/remote-config.js'
import { LoadShedder, loadShedder } from '../../src/transport/load-shedder.js'
import { AdaptivePressureMonitor, adaptivePressure } from '../../src/utils/adaptive-pressure.js'
import { ConfigManager } from '../../src/core/config-manager.js'
import { SamplingEngine } from '../../src/core/sampling-engine.js'
import { FeatureController } from '../../src/core/feature-controller.js'
import { KillswitchEngine } from '../../src/core/killswitch-engine.js'
import { EntitlementGate } from '../../src/core/entitlement-gate.js'
import { LimitsEngine } from '../../src/core/limits-engine.js'
import { SecurityScrubber } from '../../src/processors/security-scrubber.js'
import { TransportRouter } from '../../src/transport/transport-router.js'
import { initTracer, shutdownTracer } from '../../src/tracing/tracer.js'
import { resetTraceAggregator } from '../../src/tracing/trace-aggregator.js'
import { resetEventPipeline, drainPendingEventProcessing } from '../../src/core/event-pipeline.js'
import { client } from '../../src/core/client.js'

describe('Item K (#15): early pre-allocation load shedding under pressure', () => {
  afterEach(() => {
    // Nothing global mutated
  })

  it('sheds non-error P2 spans early under CRITICAL pressure with deterministic group consistency and accurate counters', () => {
    const shedder = new LoadShedder(() => 'CRITICAL')
    let shed = 0
    let kept = 0
    for (let i = 0; i < 400; i++) {
      const traceId = `trace-early-${i}`
      const first = shedder.shouldShedEarlySpan(traceId, false)
      const second = shedder.shouldShedEarlySpan(traceId, false)
      // Same traceId gets the same decision (except counters increment on each shed span)
      assert.equal(first, second)
      if (first) shed++
      else kept++
    }
    assert.ok(shed > 200, `expected majority of P2 traces shed under CRITICAL, got shed=${shed}`)
    assert.ok(kept > 0, 'deterministic keep sample must retain some healthy traces')

    const stats = shedder.getStats()
    assert.equal(stats.totalShed, shed * 2)
    assert.equal(stats.droppedByPriority.p2_request, shed * 2)
    assert.equal(stats.groupsShed, shed)
  })

  it('never sheds error spans or spans belonging to an error trace group under CRITICAL pressure', () => {
    const shedder = new LoadShedder(() => 'CRITICAL')
    // Find a traceId that would normally be shed
    let target = ''
    for (let i = 0; i < 200; i++) {
      const probe = new LoadShedder(() => 'CRITICAL')
      if (probe.shouldShedEarlySpan(`err-trace-${i}`, false)) {
        target = `err-trace-${i}`
        break
      }
    }
    assert.ok(target.length > 0)

    // Error span itself is preserved and promotes the trace group
    assert.equal(shedder.shouldShedEarlySpan(target, true), false)
    assert.equal(shedder.shouldShedEarlySpan(target, false), false)
    assert.equal(shedder.getStats().totalShed, 0)
  })

  it('does not shed spans early when state is HEALTHY, ELEVATED, or PRESSURED', () => {
    for (const state of ['HEALTHY', 'ELEVATED', 'PRESSURED', 'RECOVERING'] as const) {
      const shedder = new LoadShedder(() => state)
      for (let i = 0; i < 50; i++) {
        assert.equal(shedder.shouldShedEarlySpan(`t-${i}`, false), false)
      }
      assert.equal(shedder.getStats().totalShed, 0)
    }
  })

  it('rejects completed healthy requests before payload work and preserves error groups', () => {
    const healthy = new LoadShedder(() => 'HEALTHY')
    assert.equal(healthy.shouldShedCompletedRequest(200, () => { throw new Error('unexpected lookup') }), false)
    const critical = new LoadShedder(() => 'CRITICAL')
    const group = Array.from({ length: 100 }, (_, index) => `request-${index}`)
      .find(id => new LoadShedder(() => 'CRITICAL').shouldShedEarlySpan(id))!
    assert.ok(group)
    assert.equal(critical.shouldShedCompletedRequest(200, () => group), true)
    assert.equal(critical.shouldShedCompletedRequest(500, () => group), false)
    assert.equal(critical.shouldShedCompletedRequest(200, () => group), false)
  })

  it('transitions AdaptivePressureMonitor to CRITICAL when p99 event-loop lag reaches overload threshold (>=150 ms) for 3 consecutive polls', () => {
    const monitor = new AdaptivePressureMonitor({
      runtimeMetrics: false,
      eventLoopMonitoring: true,
      gcMonitoring: false,
      warmupMs: 0,
      requiredConsecutiveBadSamples: 3,
    })
    // Simulate severe event-loop lag without waiting for real blocking
    ;(monitor as unknown as { lagMonitor: { getStats: () => { p99: number } } }).lagMonitor = {
      getStats: () => ({ p99: 184 }),
    }
    monitor.poll()
    assert.equal(monitor.getState(), 'HEALTHY')
    monitor.poll()
    assert.equal(monitor.getState(), 'HEALTHY')
    monitor.poll()
    assert.equal(monitor.getState(), 'CRITICAL')
  })

  it('keeps host HTTP requests unaffected (200 OK) while AggregatorSpanProcessor sheds spans early under synthetic CRITICAL pressure', async () => {
    const prevGetState = adaptivePressure.getState.bind(adaptivePressure)
    let sentTraces = 0
    const cfg = {
      ...TEST_REMOTE_CONFIG,
      features: { ...TEST_REMOTE_CONFIG.features, tracing: true, requestCapture: false, errors: false, metrics: false },
      sampling: { ...TEST_REMOTE_CONFIG.sampling, traces: 1, requests: 0, spans: 1, routes: {} },
    }
    const server = http.createServer((_req, res) => {
      const span = trace.getTracer('item-k-http').startSpan('http-work')
      span.end()
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('{"ok":true}')
    })

    try {
      await shutdownTracer()
      resetTraceAggregator()
      resetEventPipeline()
      loadShedder.reset()
      ConfigManager.reset()
      SamplingEngine.reset()
      FeatureController.reset()
      KillswitchEngine.reset()
      EntitlementGate.reset()
      LimitsEngine.reset()
      SecurityScrubber.reset()
      await TransportRouter.reset()
      client.clearConfig()
      if (client.getState() === 'initialized' || client.getState() === 'initializing') {
        client.setState('stopping')
        client.setState('stopped')
      }
      if (client.getState() !== 'created') client.setState('created')

      ConfigManager.getInstance().initialize({} as never, cfg)
      KillswitchEngine.initialize(cfg.killswitches)
      SamplingEngine.initialize(cfg.sampling)
      FeatureController.initialize(cfg.features)
      LimitsEngine.initialize(cfg.limits)
      SecurityScrubber.initialize(cfg.privacy)
      EntitlementGate.initialize(cfg.entitlements)
      const router = await TransportRouter.initialize(
        cfg.transport,
        'test-key-123456',
        async (url) => {
          if (String(url).includes('/traces')) sentTraces++
          return new Response('{"success":true}', { status: 200 })
        },
        cfg.limits,
      )
      initTracer(cfg)
      client.setState('initializing')
      client.markInitialized()

      adaptivePressure.getState = () => 'CRITICAL'

      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
      const addr = server.address() as { port: number }
      const totalRequests = 60
      let okCount = 0
      for (let i = 0; i < totalRequests; i++) {
        const status = await new Promise<number>((resolve, reject) => {
          const req = http.get({ host: '127.0.0.1', port: addr.port, path: `/probe-${i}` }, (res) => {
            res.resume()
            res.once('end', () => resolve(res.statusCode ?? 0))
          })
          req.on('error', reject)
        })
        if (status === 200) okCount++
      }
      await drainPendingEventProcessing()
      await router.flushAll()

      assert.equal(okCount, totalRequests, 'all host HTTP requests must return 200 OK under synthetic CRITICAL pressure')
      const stats = loadShedder.getStats()
      assert.ok(stats.totalShed > 0, `expected early span shedding under CRITICAL pressure, got totalShed=${stats.totalShed}`)
      assert.equal(stats.droppedByPriority.p2_request, stats.totalShed)
      assert.ok(stats.groupsShed > 0, 'expected groupsShed counter to increment')
      assert.ok(stats.totalShed < totalRequests, 'deterministic keep sample must still allow some spans through')
      assert.ok(sentTraces >= 0)
    } finally {
      adaptivePressure.getState = prevGetState
      await new Promise<void>(resolve => server.close(() => resolve()))
      await drainPendingEventProcessing()
      await shutdownTracer()
      resetTraceAggregator()
      resetEventPipeline()
      loadShedder.reset()
      await TransportRouter.reset()
      SamplingEngine.reset()
      FeatureController.reset()
      KillswitchEngine.reset()
      EntitlementGate.reset()
      LimitsEngine.reset()
      SecurityScrubber.reset()
      ConfigManager.reset()
      client.clearConfig()
      if (client.getState() === 'initialized' || client.getState() === 'initializing') {
        client.setState('stopping')
        client.setState('stopped')
      }
      if (client.getState() !== 'created') client.setState('created')
    }
  })
})
