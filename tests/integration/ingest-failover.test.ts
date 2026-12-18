import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { it } from 'node:test'
import { gunzipSync } from 'node:zlib'
import { RemoteConfigClient } from '../../src/core/remote-config-client.js'
import { normalizeRemoteConfig } from '../../src/core/config-validator.js'
import { TransportRouter } from '../../src/transport/transport-router.js'
import { SerializationPool } from '../../src/transport/serialization-pool.js'
import { sendWithFallback, validFallback } from '../../src/transport/failover.js'
import { TEST_REMOTE_CONFIG } from '../fixtures/remote-config.js'
import type { RemoteConfigResponse } from '../../src/types/config.js'

it('cold starts on the alternate API and sends identical telemetry through a second HTTP listener', async () => {
  const prior = process.env.LYNKTRACE_FALLBACK_ENDPOINT
  const calls: { path: string; body: Buffer; auth?: string | undefined }[] = []
  let config: RemoteConfigResponse = TEST_REMOTE_CONFIG
  const servers = [false, true].map(secondary => createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk)
    calls.push({ path: req.url!, body: Buffer.concat(chunks), auth: req.headers.authorization })
    if (!secondary) { res.writeHead(503).end(); return }
    if (req.url === '/v1/init') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        success: true, projectId: config.sdk.projectId, environment: config.sdk.environment,
        release: config.sdk.release, config,
      }))
    } else res.writeHead(202, { 'X-LynkTrace-Queued': '1' }).end()
  }))
  try {
    const origins = await Promise.all(servers.map(async server => {
      server.listen(0, '127.0.0.1')
      await once(server, 'listening')
      const addr = server.address()
      assert.ok(addr && typeof addr === 'object')
      return 'http://127.0.0.1:' + addr.port
    }))
    const path = '/api/v1/events'
    process.env.LYNKTRACE_FALLBACK_ENDPOINT = origins[1]!
    config = { ...config, transport: { ...config.transport, routes: { ...config.transport.routes,
      events: { ...config.transport.routes.events, url: origins[0] + path, fallbackUrl: origins[1] + path },
    } } }
    const apiKey = 'test-delivery-local'
    const response = await new RemoteConfigClient({ baseUrl: origins[0]!, apiKey, initRetries: 0 }).initialize()
    const remote = normalizeRemoteConfig(response.config)
    const router = await TransportRouter.initialize(remote.transport, apiKey, fetch, remote.limits)
    assert.ok(router.send({ type: 'message', message: 'check', severity: 'info', eventId: 'same-id', timestamp: Date.now() }))
    await router.flushAll(5000)
    assert.deepEqual(calls.map(c => c.path), ['/v1/init', '/v1/init', path, path])
    assert.deepEqual(calls[2]!.body, calls[3]!.body)
    assert.equal(calls[3]!.auth, 'Bearer ' + apiKey)
    const data = calls[3]!.body
    assert.equal(JSON.parse((data[0] === 31 ? gunzipSync(data) : data).toString()).events[0].eventId, 'same-id')
  } finally {
    if (prior === undefined) delete process.env.LYNKTRACE_FALLBACK_ENDPOINT
    else process.env.LYNKTRACE_FALLBACK_ENDPOINT = prior
    await TransportRouter.getInstance()?.shutdown()
    await SerializationPool.reset()
    for (const server of servers) { server.close(); server.closeAllConnections() }
  }
})

it('reserves time for failover, rejects incomplete receipts and respects auth and backoff responses', async () => {
  const a = 'https://one.test/events', b = 'https://two.test/events'
  assert.equal(validFallback(a, 'http://localhost/events'), false)
  assert.equal(validFallback(a, a), false)
  assert.equal(validFallback(a, b + '/wrong'), false)
  const send = (fn: typeof fetch) => sendWithFallback(fn, a, b, { method: 'POST' }, new AbortController().signal, 100, 2)
  for (const status of [301, 400, 401, 403, 429, 503]) {
    let count = 0
    await send(async () => { count++; return new Response(null, { status, headers: status === 503 ? { 'retry-after': '30' } : {} }) })
    assert.equal(count, 1)
  }
  await assert.rejects(send(async () => new Response(null, {status: 202, headers: { 'x-lynktrace-queued': '1' }})), /receipt/)
  const keepAlive = setTimeout(() => {}, 1000)
  try {
    const result = await send(async (url, init) => {
      if (url === a) return new Promise<Response>((_, reject) => init!.signal!.addEventListener('abort', () => reject(new Error('timeout'))))
      return new Response(null, { status: 202, headers: { 'x-lynktrace-queued': '2' } })
    })
    assert.equal(result.status, 202)
  } finally { clearTimeout(keepAlive) }
})
