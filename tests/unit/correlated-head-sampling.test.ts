import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { SamplingEngine } from '../../src/core/sampling-engine.js'
import { ConfigManager } from '../../src/core/config-manager.js'
import { FeatureController } from '../../src/core/feature-controller.js'
import { KillswitchEngine } from '../../src/core/killswitch-engine.js'
import { EntitlementGate } from '../../src/core/entitlement-gate.js'
import { evaluateCaptureGate, resolveTraceIdForSampling } from '../../src/instrumentation/request-capture-utils.js'
import { lynktraceMiddleware } from '../../src/instrumentation/express.js'
import { lynktraceFastifyPlugin } from '../../src/instrumentation/fastify.js'
import type { RemoteConfigResponse, SamplingConfig } from '../../src/types/config.js'

function makeSampling(overrides: Partial<SamplingConfig> = {}): SamplingConfig {
  return {
    traces: 0.1,
    requests: 0.1,
    spans: 0,
    errors: 1,
    messages: 1,
    profiles: 0,
    metrics: 1,
    logs: 1,
    events: 1,
    crons: 1,
    routes: {},
    ...overrides,
  }
}

function makeConfig(sampling: SamplingConfig): RemoteConfigResponse {
  return {
    sdk: { release: '3.3.4', configRevision: 1 },
    meta: { configHash: 'test-hash', generatedAt: '2026-01-01T00:00:00Z', generatedBy: 'test' },
    features: {
      errors: true,
      tracing: true,
      requestCapture: true,
      logging: true,
      metrics: true,
      profiling: false,
      crons: true,
      gcMonitoring: false,
      runtimeMetrics: false,
      eventLoopMonitoring: false,
    },
    sampling,
    killswitches: {
      disableSDK: false,
      disableErrors: false,
      disableTracing: false,
      disableMetrics: false,
      disableLogging: false,
      disableProfiling: false,
      disableCrons: false,
    },
    entitlements: {
      errors: true,
      tracing: true,
      requestCapture: true,
      logging: true,
      metrics: true,
      profiling: true,
      crons: true,
      customSpans: true,
      customMetrics: true,
      runtimeMetrics: true,
    },
    privacy: {
      capture: { headers: false, query: false, body: false, response: false, cookies: false },
      scrubbing: { enabled: true, headers: [], fields: [] },
      piiDetection: { enabled: true, maskEmails: true, maskPhones: true, maskIPs: true },
    },
    limits: {
      maxSpansPerTrace: 500,
      maxSpanAttributes: 100,
      maxAttributeLength: 4096,
      maxPayloadSize: 1048576,
      maxQueueSize: 10000,
      maxMemoryMB: 'auto',
    },
    transport: {
      queue: { overflowStrategy: 'drop_oldest', maxSize: 10000, criticalReserve: 1000 },
      retry: { enabled: false, maxRetries: 0, backoff: 'fixed', baseDelayMs: 100 },
      routes: {},
      keepAlive: true,
      connections: { maxTotalConnections: 10, acquireTimeoutMs: 5000, idleConnectionTimeoutMs: 30000 },
    },
    runtime: {},
    instrumentation: true,
  } as unknown as RemoteConfigResponse
}

function makeTraceId(i: number): string {
  return (i + 1).toString(16).padStart(32, 'a')
}

function makeSpanId(i: number): string {
  return (i + 1).toString(16).padStart(16, 'b')
}

describe('Correlated request & trace head-sampling', () => {
  const prevGetConfig = ConfigManager.getInstance

  beforeEach(() => {
    const cfg = makeConfig(makeSampling())
    const fakeCfgMgr = { getConfig: () => cfg } as unknown as ConfigManager
    ;(ConfigManager as unknown as { getInstance: () => ConfigManager | null }).getInstance = () => fakeCfgMgr
    SamplingEngine.initialize(cfg.sampling)
    FeatureController.initialize(cfg.features)
    KillswitchEngine.initialize(cfg.killswitches)
    EntitlementGate.initialize(cfg.entitlements)
  })

  afterEach(() => {
    ;(ConfigManager as unknown as { getInstance: typeof prevGetConfig }).getInstance = prevGetConfig
  })

  it('produces zero unpaired decisions across 1,000 IDs when requests === traces === 0.1', () => {
    const engine = SamplingEngine.getInstance()!
    let sampledPairs = 0
    let unpaired = 0

    for (let i = 0; i < 1000; i++) {
      const traceId = makeTraceId(i)
      const headers = { traceparent: `00-${traceId}-${makeSpanId(i)}-01`, 'x-request-id': `unrelated-req-${i}` }
      const resolvedKey = resolveTraceIdForSampling(headers)
      assert.equal(resolvedKey, traceId)

      const traceDecision = engine.shouldSampleTrace(traceId, '/api/orders').sampled
      const gateDecision = evaluateCaptureGate({
        path: '/api/orders',
        method: 'GET',
        sampleKey: resolvedKey,
      }).capture

      if (traceDecision !== gateDecision) unpaired++
      if (traceDecision && gateDecision) sampledPairs++
    }

    assert.equal(unpaired, 0)
    assert.ok(sampledPairs > 50 && sampledPairs < 150, `expected ~100 sampled pairs, got ${sampledPairs}`)
  })

  it('retains HTTP request for every sampled trace when requests >= traces', () => {
    const cfg = makeConfig(makeSampling({ traces: 0.1, requests: 0.5 }))
    SamplingEngine.initialize(cfg.sampling)
    const engine = SamplingEngine.getInstance()!

    let traceSampled = 0
    let traceWithoutRequest = 0
    for (let i = 0; i < 1000; i++) {
      const traceId = makeTraceId(i)
      const t = engine.shouldSampleTrace(traceId, '/api/items').sampled
      const r = engine.shouldSampleRequest(traceId, '/api/items').sampled
      if (t) {
        traceSampled++
        if (!r) traceWithoutRequest++
      }
    }

    assert.ok(traceSampled > 50)
    assert.equal(traceWithoutRequest, 0)
  })

  it('prefers active span traceId, then W3C traceparent, and ignores invalid zero traceId', () => {
    const activeTraceId = '11111111111111111111111111111111'
    const headerTraceId = '22222222222222222222222222222222'
    const fakeSpan = {
      spanContext: () => ({ traceId: activeTraceId, spanId: 'aaaaaaaaaaaaaaaa', traceFlags: 0 }),
    }
    const invalidSpan = {
      spanContext: () => ({ traceId: '00000000000000000000000000000000', spanId: '0000000000000000', traceFlags: 0 }),
    }

    assert.equal(
      resolveTraceIdForSampling({ traceparent: `00-${headerTraceId}-bbbbbbbbbbbbbbbb-01` }, fakeSpan),
      activeTraceId,
    )
    assert.equal(
      resolveTraceIdForSampling({ traceparent: `00-${headerTraceId}-bbbbbbbbbbbbbbbb-01` }, invalidSpan),
      headerTraceId,
    )
    assert.equal(
      resolveTraceIdForSampling({ traceparent: '00-00000000000000000000000000000000-0000000000000000-00' }),
      undefined,
    )
  })

  it('keeps errors at 100%, standalone spans at 0, and route/killswitch overrides authoritative', () => {
    const cfg = makeConfig(makeSampling({
      traces: 0.1,
      requests: 0.1,
      spans: 0,
      errors: 1,
      routes: {
        '/health': { traces: 0, requests: 0 },
        '/payments': { traces: 1, requests: 1 },
      },
    }))
    ;(ConfigManager as unknown as { getInstance: () => ConfigManager | null }).getInstance = () => ({ getConfig: () => cfg } as unknown as ConfigManager)
    SamplingEngine.initialize(cfg.sampling)
    const engine = SamplingEngine.getInstance()!

    assert.equal(engine.standaloneSpansDisabled(), true)
    for (let i = 0; i < 200; i++) {
      const traceId = makeTraceId(i)
      assert.equal(engine.shouldSampleError(`err-${i}`).sampled, true)
      assert.equal(engine.shouldSampleSpan(`${traceId}:${makeSpanId(i)}`, '/api/orders').sampled, false)
      assert.equal(evaluateCaptureGate({ path: '/health', method: 'GET', sampleKey: traceId }).capture, false)
      assert.equal(evaluateCaptureGate({ path: '/payments', method: 'GET', sampleKey: traceId }).capture, true)
    }

    KillswitchEngine.initialize({ ...cfg.killswitches, disableTracing: true })
    assert.equal(evaluateCaptureGate({ path: '/payments', method: 'GET', sampleKey: makeTraceId(1) }).capture, false)
  })

  it('correlates Express and Fastify middleware capture decisions via incoming traceparent', () => {
    const engine = SamplingEngine.getInstance()!
    const expressMw = lynktraceMiddleware({ instrumentMiddleware: false })

    const hooks: Record<string, (...args: unknown[]) => void> = {}
    const fakeFastify = {
      addHook(name: string, fn: (...args: unknown[]) => void) {
        hooks[name] = fn
      },
    }
    lynktraceFastifyPlugin(fakeFastify as never, {}, () => {})

    let mismatchExpress = 0
    let mismatchFastify = 0
    for (let i = 0; i < 200; i++) {
      const traceId = makeTraceId(i)
      const expected = engine.shouldSampleTrace(traceId, '/api/orders').sampled
      const headers = {
        traceparent: `00-${traceId}-${makeSpanId(i)}-01`,
        'x-request-id': `divergent-id-${i * 97}`,
      }

      const req: Record<string, unknown> = {
        method: 'GET',
        url: '/api/orders',
        originalUrl: '/api/orders',
        path: '/api/orders',
        headers,
        socket: { remoteAddress: '127.0.0.1' },
      }
      let expressCaptured = false
      const res: Record<string, unknown> = {
        once(event: string) {
          if (event === 'finish') expressCaptured = true
        },
        statusCode: 200,
      }
      expressMw(req as never, res as never, () => {})
      if (expressCaptured !== expected) mismatchExpress++

      const fReq: Record<string, unknown> = {
        id: `fastify-id-${i * 53}`,
        method: 'GET',
        url: '/api/orders',
        headers,
        socket: { remoteAddress: '127.0.0.1' },
      }
      hooks['onRequest']!(fReq, {}, () => {})
      if (Boolean(fReq['lynktrace']) !== expected) mismatchFastify++
    }

    assert.equal(mismatchExpress, 0)
    assert.equal(mismatchFastify, 0)
  })
})
