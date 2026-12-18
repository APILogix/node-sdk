import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { it } from 'node:test'
import { gunzipSync } from 'node:zlib'
import { TransportRouter } from '../../src/transport/transport-router.js'
import { SerializationPool } from '../../src/transport/serialization-pool.js'
import { TEST_REMOTE_CONFIG as config } from '../fixtures/remote-config.js'
import { SecurityScrubber } from '../../src/processors/security-scrubber.js'
import { rememberScrubbed } from '../../src/transport/wire-snapshot.js'
import type { RequestEvent } from '../../src/types/event.js'

it('preserves full scrubbed request payloads and IDs across a packed batch retry', async () => {
  const policy = SecurityScrubber.initialize(config.privacy)
  const received: RequestEvent[][] = []
  const receiver: typeof fetch = async (_url, init) => {
    const body = Buffer.from(init!.body as Uint8Array)
    const payload = JSON.parse((body[0] === 31 ? gunzipSync(body) : body).toString())
    received.push(payload.events)
    return new Response('{}', { status: received.length === 1 ? 503 : 202 })
  }
  const keepAlive = setInterval(() => undefined, 1000)
  try {
    const router = await TransportRouter.initialize({
      ...config.transport, retry: { ...config.transport.retry, baseDelayMs: 25 },
    }, 'local-retry-only', receiver, config.limits)
    const expected = Array.from({length: 8}, (_, i) => policy.scrub<RequestEvent>({
      type: 'request', eventId: 'event-' + i, requestId: 'req-' + i, url: '/orders',
      method: 'POST', statusCode: 200, timestamp: Date.now(), latency: 1,
      body: { password: 'private-value', city: 'Jaipur' },
    }))
    for (const event of expected) {
      rememberScrubbed(event, policy)
      assert.ok(router.send(event))
    }
    await router.flushAll(5000)
    const wire = JSON.parse(JSON.stringify(expected))
    assert.ok(!JSON.stringify(wire).includes('private-value'))
    assert.deepEqual(received[0], wire)
    assert.deepEqual(received.slice(1).flat().sort((a,b) => a.requestId.localeCompare(b.requestId)), wire)
  } finally {
    clearInterval(keepAlive)
    await TransportRouter.getInstance()?.shutdown()
    await SerializationPool.reset()
    SecurityScrubber.reset()
  }
})

it('flush waits for a 54-event retry after the receiver resets the first connection', async () => {
  const batches: string[][] = []
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk)
    const buf = Buffer.concat(chunks)
    const data = JSON.parse((buf[0] === 31 ? gunzipSync(buf) : buf).toString())
    batches.push(data.events.map((event: {eventId: string}) => event.eventId))
    if (batches.length === 1) { req.socket.destroy(); return }
    res.writeHead(202).end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const addr = server.address()
    assert.ok(addr && typeof addr === 'object')
    const { routes, retry } = config.transport
    const events = { ...routes.events, url: 'http://127.0.0.1:' + addr.port + '/api/v1/events', batchSize: 100 }
    const router = await TransportRouter.initialize({
      ...config.transport, routes: { ...routes, events }, retry: { ...retry, baseDelayMs: 50 },
    }, 'test-only-key', fetch, config.limits)
    const ids = Array.from({ length: 54 }, (_, i) => 'reset-' + i)
    for (const eventId of ids) {
      assert.ok(router.send({ type: 'message', severity: 'info', message: 'test', eventId, timestamp: Date.now() }))
    }
    await router.flushAll(5000)
    assert.deepEqual(batches[0], ids)
    // The health monitor may shrink subsequent batches after a reset.
    // Check every retried ID exactly once across all successful requests.
    assert.deepEqual(batches.slice(1).flat().sort(), [...ids].sort())
  } finally {
    await TransportRouter.getInstance()?.shutdown()
    await SerializationPool.reset()
    server.closeAllConnections()
    server.close()
  }
})
