import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { gunzipSync } from 'node:zlib'
import { context, trace } from '@opentelemetry/api'
import { TEST_REMOTE_CONFIG } from '../fixtures/remote-config.js'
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
import { costGovernor } from '../../src/utils/cost-governor.js'
import { setLogger } from '../../src/utils/logger.js'
import type { RemoteConfigResponse } from '../../src/types/config.js'

function makeConfig(spansRate: number): RemoteConfigResponse {
  return {
    ...TEST_REMOTE_CONFIG,
    features: {
      ...TEST_REMOTE_CONFIG.features,
      tracing: true,
      requestCapture: false,
      errors: false,
      metrics: false,
    },
    sampling: {
      ...TEST_REMOTE_CONFIG.sampling,
      traces: 1,
      requests: 0,
      spans: spansRate,
      routes: {},
    },
  }
}

describe('Item B (#17): zero span-overload warnings when sampling.spans === 0', () => {
  const warnings: string[] = []
  const sentByRoute = new Map<string, number>()

  beforeEach(async () => {
    warnings.length = 0
    sentByRoute.clear()
    await shutdownTracer()
    resetTraceAggregator()
    resetEventPipeline()
    costGovernor.shutdown()
    costGovernor.reset()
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
    if (client.getState() !== 'created') {
      client.setState('created')
    }

    setLogger({
      debug: () => {},
      info: () => {},
      warn: (msg: string, meta?: Record<string, unknown>) => {
        warnings.push(`${msg} ${meta ? JSON.stringify(meta) : ''}`)
      },
      error: (msg: string, meta?: Record<string, unknown>) => {
        warnings.push(`ERROR: ${msg} ${meta ? JSON.stringify(meta) : ''}`)
      },
    })
  })

  afterEach(async () => {
    setLogger(undefined)
    await drainPendingEventProcessing()
    await shutdownTracer()
    resetTraceAggregator()
    resetEventPipeline()
    costGovernor.shutdown()
    costGovernor.reset()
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
    if (client.getState() !== 'created') {
      client.setState('created')
    }
  })

  async function setup(spansRate: number) {
    const cfg = makeConfig(spansRate)
    ConfigManager.getInstance().initialize({} as any, cfg)
    KillswitchEngine.initialize(cfg.killswitches)
    SamplingEngine.initialize(cfg.sampling)
    FeatureController.initialize(cfg.features)
    LimitsEngine.initialize(cfg.limits)
    SecurityScrubber.initialize(cfg.privacy)
    EntitlementGate.initialize(cfg.entitlements)
    costGovernor.updateFromConfig({
      maxSpansPerTrace: cfg.limits.maxSpansPerTrace,
      maxTraceDurationMs: 300_000,
    })
    const fetchImpl: typeof fetch = async (url, init) => {
      const route = new URL(String(url)).pathname.split('/').pop() || 'unknown'
      let count = 0
      try {
        const body = init?.body ? Buffer.from(init.body as Uint8Array) : Buffer.alloc(0)
        if (body.length > 0) {
          const raw = body[0] === 31 ? gunzipSync(body) : body
          count = (JSON.parse(raw.toString('utf8')).events ?? []).length
        }
      } catch {}
      sentByRoute.set(route, (sentByRoute.get(route) ?? 0) + count)
      return new Response('{"success":true}', { status: 200, headers: { 'content-type': 'application/json' } })
    }
    const router = await TransportRouter.initialize(cfg.transport, 'test-key-123456', fetchImpl, cfg.limits)
    initTracer(cfg)
    client.setState('initializing')
    client.markInitialized()
    return router
  }

  it('emits zero span-overload or cost-governor warnings and sends zero standalone spans when spans=0', async () => {
    const router = await setup(0)
    assert.equal(SamplingEngine.getInstance()?.standaloneSpansDisabled(), true)

    const tracer = trace.getTracer('item-b-test')
    for (let i = 0; i < 400; i++) {
      const root = tracer.startSpan(`req-${i}`)
      const child = tracer.startSpan(`db-${i}`, undefined, trace.setSpan(context.active(), root))
      child.end()
      root.end()
    }
    await drainPendingEventProcessing()
    await router.flushAll()

    const spanWarnings = warnings.filter(w =>
      /span.*limit|span.*overload|pipeline overloaded|cost.?governor|exceeded max duration/i.test(w)
    )
    assert.equal(spanWarnings.length, 0, `unexpected span/overload warnings: ${spanWarnings.join('\n')}`)
    assert.equal(sentByRoute.get('spans') ?? 0, 0, 'standalone spans route must receive 0 batches when spans=0')
  })

  it('preserves standalone span export when spans=1', async () => {
    const router = await setup(1)
    assert.equal(SamplingEngine.getInstance()?.standaloneSpansDisabled(), false)

    const tracer = trace.getTracer('item-b-test')
    for (let i = 0; i < 25; i++) {
      const root = tracer.startSpan(`req-${i}`)
      root.end()
    }
    await drainPendingEventProcessing()
    await router.flushAll()

    assert.ok((sentByRoute.get('spans') ?? 0) > 0, 'standalone spans route must receive spans when spans=1')
  })
})
