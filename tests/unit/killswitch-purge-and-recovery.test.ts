import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { init, shutdown, flush, captureMessage } from '../../src/index.js'
import { DEFAULT_REMOTE_CONFIG } from '../../src/constants/defaults.js'
import { ConfigManager } from '../../src/core/config-manager.js'
import { RemoteConfigClient } from '../../src/core/remote-config-client.js'
import { TransportRouter } from '../../src/transport/transport-router.js'
import { eventQueue } from '../../src/transport/queue.js'
import { pressureMetricAggregator } from '../../src/transport/load-shedder.js'
import { sdkBufferBudget } from '../../src/utils/buffer-budget.js'
import type { RemoteConfigResponse } from '../../src/types/config.js'

const TEST_API_KEY = 'pv_test_0123456789abcdef.0123456789abcdef0123456789abcdef'

function makeConfig(
  baseUrl: string,
  revision: number,
  killswitches: Partial<RemoteConfigResponse['killswitches']>,
  ttlSeconds = 300,
): RemoteConfigResponse {
  const base = structuredClone(DEFAULT_REMOTE_CONFIG) as any
  base.sdk = { ...base.sdk, projectId: 'proj_test', environment: 'test', release: '1.0.0', service: 'svc' }
  base.meta = {
    ...base.meta,
    configRevision: revision,
    configHash: `sha256:rev-${revision}`,
    generatedAt: new Date(Date.now() + revision * 1000).toISOString(),
  }
  base.runtime = { configTtlSeconds: ttlSeconds, staleWhileRevalidate: true }
  base.features = {
    ...base.features,
    tracing: false,
    metrics: false,
    logging: false,
    crons: false,
    errors: true,
    requestCapture: false,
    runtimeMetrics: false,
    eventLoopMonitoring: false,
    gcMonitoring: false,
  }
  base.killswitches = { ...base.killswitches, ...killswitches }
  for (const [route, cfg] of Object.entries(base.transport.routes) as Array<[string, any]>) {
    cfg.url = `${baseUrl}/api/v1/${route}`
    cfg.flushIntervalMs = 5_000
    cfg.batchSize = 100
  }
  return base as RemoteConfigResponse
}

async function startServer(handler: http.RequestListener): Promise<{ server: http.Server; baseUrl: string }> {
  const server = http.createServer(handler)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()))
  const addr = server.address() as { port: number }
  return { server, baseUrl: `http://127.0.0.1:${addr.port}` }
}

describe('Killswitch purge and automatic TTL recovery', () => {
  const prevEndpoint = process.env['LYNKTRACE_ENDPOINT']

  afterEach(async () => {
    try { await shutdown(1_000) } catch {}
    if (prevEndpoint === undefined) delete process.env['LYNKTRACE_ENDPOINT']
    else process.env['LYNKTRACE_ENDPOINT'] = prevEndpoint
  })

  it('drops queued events on disableTransport and never sends them on shutdown', async () => {
    const received: Array<{ path: string; body: string }> = []
    let baseUrl = ''
    const srv = await startServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', c => chunks.push(c))
      req.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8')
        if (req.url === '/v1/init') {
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({
            success: true,
            projectId: 'proj_test',
            environment: 'test',
            release: '1.0.0',
            config: makeConfig(baseUrl, 1, { disableTransport: false }, 300),
          }))
          return
        }
        if (req.url === '/v1/sdk-config') {
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ config: makeConfig(baseUrl, 2, { disableTransport: true }, 300) }))
          return
        }
        received.push({ path: req.url ?? '', body })
        res.writeHead(202, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ status: 202 }))
      })
    })
    baseUrl = srv.baseUrl
    process.env['LYNKTRACE_ENDPOINT'] = baseUrl

    try {
      await init({ apiKey: TEST_API_KEY, offlineQueue: false, handleSignals: false })
      const router = TransportRouter.getInstance()!
      router.send({ type: 'message', eventId: 'killed-msg-1', message: 'SHOULD_NOT_SEND', severity: 'info', timestamp: Date.now() } as any)
      eventQueue.add({ type: 'message', eventId: 'killed-legacy-1', message: 'LEGACY_SHOULD_NOT_SEND', severity: 'info', timestamp: Date.now() } as any)
      pressureMetricAggregator.recordCounter('killed.metric', 5)
      assert.equal(router.getTotalBufferedBytes() > 0, true)

      // Trigger disableTransport killswitch via telemetry ACK path (no manual disable call).
      ConfigManager.getInstance().handleTelemetryResponse(202, { config_u: true })
      await ConfigManager.getInstance().waitForRefresh()

      assert.equal(router.isDisabled(), true)
      assert.equal(router.getTotalBufferedBytes(), 0)
      assert.equal(eventQueue.size(), 0)
      assert.equal(pressureMetricAggregator.size, 0)

      await shutdown(1_000)
      assert.equal(received.length, 0, `expected 0 telemetry POSTs after disableTransport + shutdown, got ${received.length}`)
      assert.equal(sdkBufferBudget.usedBytes, 0)
    } finally {
      srv.server.close()
    }
  })

  for (const ks of ['disableTransport', 'disableSDK'] as const) {
    it(`recovers automatically from ${ks} with no forced refresh via TTL timer`, async () => {
      const received: string[] = []
      let baseUrl = ''
      let configFetches = 0
      const srv = await startServer((req, res) => {
        const chunks: Buffer[] = []
        req.on('data', c => chunks.push(c))
        req.on('end', () => {
          if (req.url === '/v1/init') {
            res.writeHead(200, { 'content-type': 'application/json' })
            res.end(JSON.stringify({
              success: true,
              projectId: 'proj_test',
              environment: 'test',
              release: '1.0.0',
              config: makeConfig(baseUrl, 1, { [ks]: true }, 1),
            }))
            return
          }
          if (req.url === '/v1/sdk-config') {
            configFetches++
            res.writeHead(200, { 'content-type': 'application/json' })
            res.end(JSON.stringify({ config: makeConfig(baseUrl, 2, { [ks]: false }, 60) }))
            return
          }
          received.push(req.url ?? '')
          res.writeHead(202, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ status: 202 }))
        })
      })
      baseUrl = srv.baseUrl
      process.env['LYNKTRACE_ENDPOINT'] = baseUrl

      try {
        const startedAt = Date.now()
        await init({ apiKey: TEST_API_KEY, offlineQueue: false, handleSignals: false })
        const router = TransportRouter.getInstance()!
        assert.equal(router.isDisabled(), true)

        // Attempt to send while killed -> must be dropped immediately.
        router.send({ type: 'message', eventId: `drop-${ks}`, message: 'DROP_ME', severity: 'info', timestamp: Date.now() } as any)
        assert.equal(router.getTotalBufferedBytes(), 0)
        assert.equal(received.length, 0)

        // Wait with NO forced refresh until TTL fires automatically.
        const deadline = Date.now() + 3_000
        while (router.isDisabled() && Date.now() < deadline) {
          await new Promise(r => setTimeout(r, 25))
        }
        const recoveryMs = Date.now() - startedAt
        assert.equal(configFetches >= 1, true, `${ks} should auto-fetch /v1/sdk-config`)
        assert.equal(router.isDisabled(), false, `${ks} should auto-recover without forced refresh`)
        console.log(`[auto-recovery] ${ks} (ttl=1s) recovered in ${recoveryMs}ms`)

        // New event after recovery MUST deliver normally, and dropped event MUST never appear.
        captureMessage(`AFTER_RECOVERY_${ks}`)
        await flush(2_000)
        assert.ok(received.length >= 1, `expected post-recovery delivery for ${ks}`)
        await shutdown(1_000)
      } finally {
        srv.server.close()
      }
    })
  }

  it('schedules default configTtlSeconds=300 auto-recovery between 240s and 300s with no forced refresh', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    let fetches = 0
    const fakeClient = {
      fetchLatest: async () => {
        fetches++
        return { config: makeConfig('http://127.0.0.1:1', 2, { disableSDK: false, disableTransport: false }, 300) }
      },
    } as unknown as RemoteConfigClient
    const origRandom = Math.random
    Math.random = () => 0.5 // 0.8 + 0.5 * 0.2 = 0.9 -> 270,000ms
    try {
      const manager = ConfigManager.getInstance()
      const cfg = makeConfig('http://127.0.0.1:1', 1, { disableSDK: true, disableTransport: true }, 300)
      manager.initialize(fakeClient, cfg)
      assert.equal(manager.getConfig().runtime?.configTtlSeconds, 300)
      t.mock.timers.tick(269_999)
      await Promise.resolve()
      assert.equal(fetches, 0)
      t.mock.timers.tick(10)
      await new Promise(r => setImmediate(r))
      assert.equal(fetches, 1)
    } finally {
      Math.random = origRandom
      ConfigManager.reset()
    }
  })
})
