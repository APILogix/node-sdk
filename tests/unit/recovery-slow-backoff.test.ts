import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { BackgroundRecoveryWorker, DEFAULT_SLOW_BASE_DELAY_MS, DEFAULT_SLOW_MAX_DELAY_MS } from '../../src/core/recovery-worker.js'
import { RemoteConfigClient } from '../../src/core/remote-config-client.js'
import { DEFAULT_REMOTE_CONFIG } from '../../src/constants/defaults.js'
import { client } from '../../src/core/client.js'

const TEST_API_KEY = 'pv_test_0123456789abcdef.0123456789abcdef0123456789abcdef'

function validInitBody() {
  const cfg = structuredClone(DEFAULT_REMOTE_CONFIG) as any
  cfg.sdk = { ...cfg.sdk, projectId: 'proj_test', environment: 'test', release: '1.0.0', service: 'svc' }
  cfg.meta = { ...cfg.meta, configRevision: 1, configHash: 'sha256:ok', generatedAt: new Date().toISOString() }
  return {
    success: true,
    projectId: 'proj_test',
    environment: 'test',
    release: '1.0.0',
    config: cfg,
  }
}

async function startServer(handler: http.RequestListener): Promise<{ server: http.Server; baseUrl: string }> {
  const server = http.createServer(handler)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()))
  const addr = server.address() as { port: number }
  return { server, baseUrl: `http://127.0.0.1:${addr.port}` }
}

describe('Slow backoff recovery for 404 and invalid config', () => {
  const prevEndpoint = process.env['LYNKTRACE_ENDPOINT']

  afterEach(() => {
    BackgroundRecoveryWorker.stop()
    if (client.getState() !== 'created') client.setState('created')
    if (prevEndpoint === undefined) delete process.env['LYNKTRACE_ENDPOINT']
    else process.env['LYNKTRACE_ENDPOINT'] = prevEndpoint
  })

  it('does not fast-retry 404 or invalid JSON in RemoteConfigClient.initialize()', async () => {
    let hits = 0
    const srv = await startServer((_req, res) => {
      hits++
      res.writeHead(hits === 1 ? 404 : 200, { 'content-type': 'application/json' })
      res.end(hits === 1 ? JSON.stringify({ error: 'not found' }) : 'not-json')
    })
    try {
      const rc = new RemoteConfigClient({ apiKey: TEST_API_KEY, baseUrl: srv.baseUrl, initRetries: 3, initTimeoutMs: 2_000 })
      await assert.rejects(() => rc.initialize())
      assert.equal(hits, 1, '404 must fail fast to slow background recovery without hammering initRetries')

      await assert.rejects(() => rc.initialize())
      assert.equal(hits, 2, 'invalid JSON must fail fast to slow background recovery without hammering initRetries')
    } finally {
      srv.server.close()
    }
  })

  it('uses slow base/max backoff constants (60s base, 10m max) for initial slowBackoff scheduling', async (t) => {
    assert.equal(DEFAULT_SLOW_BASE_DELAY_MS, 60_000)
    assert.equal(DEFAULT_SLOW_MAX_DELAY_MS, 600_000)

    t.mock.timers.enable({ apis: ['setTimeout'] })
    const origRandom = Math.random
    Math.random = () => 0.5 // jitter 1.0 -> exact 60,000ms
    const delays: number[] = []
    const origSetTimeout = globalThis.setTimeout
    globalThis.setTimeout = ((fn: any, ms?: number, ...args: any[]) => {
      if (typeof ms === 'number') delays.push(ms)
      return origSetTimeout(fn, ms, ...args)
    }) as typeof setTimeout
    try {
      const worker = new BackgroundRecoveryWorker({ apiKey: TEST_API_KEY }, { initialSlowBackoff: true })
      worker.start()
      worker.stop()
      assert.equal(delays[0], 60_000, `expected 60000ms slow backoff delay, got ${delays[0]}`)
    } finally {
      globalThis.setTimeout = origSetTimeout
      Math.random = origRandom
    }
  })

  it('retries 404 and invalid config in BackgroundRecoveryWorker and activates once backend recovers', async () => {
    let attempts = 0
    let activated = false
    const srv = await startServer((_req, res) => {
      attempts++
      if (attempts === 1) {
        res.writeHead(404, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: 'missing route' }))
        return
      }
      if (attempts === 2) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ broken: true }))
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(validInitBody()))
    })
    process.env['LYNKTRACE_ENDPOINT'] = srv.baseUrl

    try {
      const worker = BackgroundRecoveryWorker.start(
        { apiKey: TEST_API_KEY },
        {
          baseDelayMs: 20,
          maxDelayMs: 50,
          slowBaseDelayMs: 40,
          slowMaxDelayMs: 120,
          initialSlowBackoff: true,
          activateFn: async () => { activated = true },
        },
      )

      const deadline = Date.now() + 3_000
      while (!activated && Date.now() < deadline) {
        await new Promise(r => setTimeout(r, 20))
      }
      assert.equal(activated, true, 'expected recovery after 404 and invalid config')
      assert.equal(attempts, 3)
      assert.equal(worker.isStopped(), true)
    } finally {
      srv.server.close()
    }
  })
})
