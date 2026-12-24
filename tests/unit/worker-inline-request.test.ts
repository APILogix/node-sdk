import assert from 'node:assert/strict'
import http from 'node:http'
import { once } from 'node:events'
import { it } from 'node:test'
import { gunzipSync } from 'node:zlib'
import { init, captureRequest, flush, shutdown } from '../../src/index.js'
import { pipelineStats } from '../../src/processors/pipeline-dispatch.js'
import { drainPendingEventProcessing } from '../../src/core/event-pipeline.js'
import { TEST_REMOTE_CONFIG } from '../fixtures/remote-config.js'

it('scrubs small scalar requests locally and uses the worker for a larger payload', async () => {
  const config = structuredClone(TEST_REMOTE_CONFIG)
  Object.assign(config.features, { tracing: true, requestCapture: true })
  Object.assign(config.sampling, { traces: 0, requests: 1, spans: 0 })
  Object.assign(config.privacy.capture, { query: true, body: true })
  const requestEvents: Array<{ requestId: string; query?: Record<string, unknown> }> = []
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(Buffer.from(chunk))
    res.setHeader('Content-Type', 'application/json')
    if (req.url === '/v1/init') {
      res.end(JSON.stringify({ success: true, ...config.sdk, config }))
      return
    }
    const bytes = Buffer.concat(chunks)
    if (req.url === '/api/v1/requests') {
      const body = JSON.parse((req.headers['content-encoding'] === 'gzip' ? gunzipSync(bytes) : bytes).toString())
      requestEvents.push(...body.events)
    }
    res.end('{"success":true}')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  for (const [name, route] of Object.entries(config.transport.routes)) Object.assign(route, { url: `${origin}/api/v1/${name}` })
  const previous = process.env.LYNKTRACE_ENDPOINT
  process.env.LYNKTRACE_ENDPOINT = origin
  try {
    assert.ok(await init({ apiKey: 'inline-request-test', offlineQueue: false, tailSampling: false,
      resourceDetection: { cloudMetadata: false } }))
    const initial = pipelineStats()
    const common = { type: 'request' as const, method: 'GET', statusCode: 200, latency: 1,
      timestamp: Date.now(), url: '/products', traceId: 'a'.repeat(32), spanId: 'b'.repeat(16) }
    captureRequest({ ...common, requestId: 'small', query: { page: '1', token: 'private-small' } })
    await drainPendingEventProcessing()
    assert.equal(pipelineStats().completed, initial.completed)
    captureRequest({ ...common, requestId: 'large', query: { filter: 'x'.repeat(3000), token: 'private-large' } })
    await drainPendingEventProcessing()
    assert.equal(pipelineStats().completed, initial.completed + 1)
    await flush(8000)
    assert.equal(requestEvents.length, 2)
    assert.ok(!JSON.stringify(requestEvents).includes('private-'))
    assert.equal(requestEvents.find(event => event.requestId === 'small')?.query?.page, '1')

    // Regression: Express middleware must not attach an own enumerable `tenantId: undefined`
    // property on store.extra, which would populate `event.extra` and bypass inlineFast/worker offload.
    const express = (await import('express')).default
    const { lynktraceMiddleware } = await import('../../src/instrumentation/express.js')
    const app = express()
    app.use(lynktraceMiddleware())
    app.get('/mw-test', (_req, res) => { res.end('ok') })
    const appServer = app.listen(0, '127.0.0.1')
    await once(appServer, 'listening')
    try {
      const appPort = (appServer.address() as { port: number }).port
      await new Promise<void>((resolve, reject) => {
        http.get({ host: '127.0.0.1', port: appPort, path: `/mw-test?filter=${'y'.repeat(3000)}` }, res => {
          res.resume()
          res.on('end', () => resolve())
        }).on('error', reject)
      })
      await drainPendingEventProcessing()
      await flush(8000)
      assert.equal(pipelineStats().completed, initial.completed + 2)
    } finally {
      appServer.closeAllConnections()
      appServer.close()
    }
  } finally {
    await shutdown()
    if (previous === undefined) delete process.env.LYNKTRACE_ENDPOINT
    else process.env.LYNKTRACE_ENDPOINT = previous
    server.closeAllConnections()
    server.close()
  }
})
