import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { init, shutdown, captureMessage, setLogger, getLogger } from '../../src/index.js'
import { closePipelineWorker, dispatchPipeline } from '../../src/processors/pipeline-dispatch.js'
import { SecurityScrubber } from '../../src/processors/security-scrubber.js'
import { TEST_REMOTE_CONFIG } from '../fixtures/remote-config.js'
import type { EventMetadata, SDKEvent } from '../../src/types/event.js'

const TEST_KEY = 'pv_test_0123456789abcdef.0123456789abcdef0123456789abcdef'

describe('beta open-issue regressions', () => {
  const originalEndpoint = process.env.LYNKTRACE_ENDPOINT
  const originalLogger = getLogger()

  afterEach(async () => {
    if (originalEndpoint === undefined) delete process.env.LYNKTRACE_ENDPOINT
    else process.env.LYNKTRACE_ENDPOINT = originalEndpoint
    closePipelineWorker()
    await shutdown(5000).catch(() => {})
    setLogger(originalLogger)
  })

  it('logs dropped (not saved locally) when offlineQueue is false and shutdown has unsent events', async () => {
    const sockets = new Set<import('node:net').Socket>()
    const hangServer = http.createServer((req) => {
      // Accept connection and intentionally hold open so shutdown exits with a residual event.
      req.resume()
    })
    hangServer.on('connection', (sock) => {
      sockets.add(sock)
      sock.on('close', () => sockets.delete(sock))
    })
    await new Promise<void>(resolve => hangServer.listen(0, '127.0.0.1', resolve))
    const hangOrigin = `http://127.0.0.1:${(hangServer.address() as { port: number }).port}`
    const routes = Object.fromEntries(
      Object.entries(TEST_REMOTE_CONFIG.transport.routes).map(([name, route]) => [
        name,
        { ...route, url: `${hangOrigin}/api/v1/${name}`, batchSize: 100, flushIntervalMs: 10_000 },
      ]),
    )
    const server = http.createServer((req, res) => {
      req.resume()
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        success: true,
        projectId: 'beta-test',
        environment: 'test',
        release: '1.0.0',
        config: {
          ...TEST_REMOTE_CONFIG,
          sdk: { ...TEST_REMOTE_CONFIG.sdk, projectId: 'beta-test', environment: 'test', release: '1.0.0' },
          sampling: { ...TEST_REMOTE_CONFIG.sampling, messages: 1, events: 1 },
          transport: { ...TEST_REMOTE_CONFIG.transport, routes },
        },
      }))
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const initPort = (server.address() as { port: number }).port

    const warns: string[] = []
    const errors: string[] = []
    const debugs: string[] = []
    setLogger({
      debug: (msg: string, ctx?: Record<string, unknown>) => { debugs.push(`${msg} ${ctx ? JSON.stringify(ctx) : ''}`) },
      info: () => {},
      warn: (msg: string) => { warns.push(msg) },
      error: (msg: string) => { errors.push(msg) },
    })

    try {
      process.env.LYNKTRACE_ENDPOINT = `http://127.0.0.1:${initPort}`
      const ok = await init({
        apiKey: TEST_KEY,
        offlineQueue: false,
        handleSignals: false,
        initTimeoutMs: 5000,
        initRetries: 0,
      })
      assert.ok(ok, `init failed; errors=${JSON.stringify(errors)} warns=${JSON.stringify(warns)} debugs=${JSON.stringify(debugs.slice(-5))}`)
      captureMessage('unsent-offline-disabled', 'info')
      // Poll briefly after short shutdown timeout so exclusive cleanup finishes logging.
      await shutdown(1000)
      const waitEnd = Date.now() + 3000
      while (!warns.some(w => w.includes('could not be sent before shutdown')) && Date.now() < waitEnd) {
        await new Promise(r => setTimeout(r, 50))
      }

      const persistenceLog = warns.find(w => w.includes('could not be sent before shutdown'))
      assert.ok(persistenceLog, `expected unsent-events shutdown warning, got: ${JSON.stringify(warns)}`)
      assert.ok(persistenceLog!.includes('dropped (offlineQueue is disabled)'), `unexpected message: ${persistenceLog}`)
      assert.equal(persistenceLog!.includes('saved locally'), false, `must not claim saved locally: ${persistenceLog}`)
    } finally {
      for (const sock of sockets) sock.destroy()
      await new Promise<void>(resolve => hangServer.close(() => resolve()))
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  })

  it('closePipelineWorker() resets backoff so next dispatch is accepted immediately', async () => {
    const policy = SecurityScrubber.createIsolated(TEST_REMOTE_CONFIG.privacy)
    const metadata = Object.freeze({ projectId: 'worker-reset', sdkVersion: 'test' } as EventMetadata)
    const event = {
      type: 'request',
      eventId: 'reset-1',
      timestamp: Date.now(),
      url: '/ok',
      method: 'GET',
      headers: {},
    } as unknown as SDKEvent

    closePipelineWorker()
    const job = dispatchPipeline({ event }, metadata, policy)
    assert.ok(job, 'dispatchPipeline should accept work after closePipelineWorker()')
    const out = await job
    assert.ok(typeof out === 'string' && out.includes('reset-1'))
  })
})
