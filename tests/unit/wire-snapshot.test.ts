import assert from 'node:assert/strict'
import { it } from 'node:test'
import { SecurityScrubber } from '../../src/processors/security-scrubber.js'
import { SamplingEngine } from '../../src/core/sampling-engine.js'
import { encodeScrubbedBatch, rememberScrubbed, snapshotBytes } from '../../src/transport/wire-snapshot.js'
import type { ConfigDiff } from '../../src/types/config.js'
import type { SDKEvent } from '../../src/types/event.js'
import { TEST_REMOTE_CONFIG as config } from '../fixtures/remote-config.js'
import { TransportEventQueue } from '../../src/transport/transport-event-queue.js'
import { assembleWire, encodeWire, prepareScrubbedBatch, restoreEvent } from '../../src/transport/wire-snapshot.js'
import { SerializationPool } from '../../src/transport/serialization-pool.js'
import { gunzipSync } from 'node:zlib'
import { setTimeout as wait } from 'node:timers/promises'

it('writes large multilingual batches byte-for-byte without changing framing', () => {
  const envelope = JSON.stringify({ route: 'spans', timestamp: 123, resource: { service: 'जयपुर' } })
  const parts = Array.from({ length: 500 }, (_, i) => JSON.stringify({
    eventId: String(i), message: i % 3 ? 'ASCII value' : '🚀\nनमस्ते\u0000"\\',
  }))
  const batch = { envelope, parts, chars: parts.reduce((sum, part) => sum + part.length, 0) }
  assert.ok(batch.chars > 8192)
  assert.deepEqual(encodeWire(batch), Buffer.from(assembleWire(batch)))
})

it('restores complete scrubbed records on exit, policy rotation, requeue and drain', () => {
  const policy = SecurityScrubber.createIsolated(config.privacy)
  const queue = new TransportEventQueue({ route: 'requests', maxSize: 3, criticalReserve: 0, priority: 'high', overflowStrategy: 'drop_oldest' })
  const source = policy.scrub({ type: 'request', eventId: 'r1', body: { city: 'Jaipur', password: 'private' } } as unknown as SDKEvent)
  rememberScrubbed(source, policy)
  assert.ok(queue.enqueue(source))
  const expected = JSON.parse(JSON.stringify(source))
  assert.ok(!JSON.stringify(expected).includes('private'))
  assert.deepEqual(queue.snapshot(), [expected])
  const batch = queue.drainForSend(1)
  assert.ok(!('body' in batch[0]!))
  assert.ok(prepareScrubbedBatch(batch, policy, 'requests', {}))
  policy.handleConfigChange({} as ConfigDiff, config)
  assert.equal(prepareScrubbedBatch(batch, policy, 'requests', {}), undefined)
  assert.deepEqual(restoreEvent(batch[0]!), expected)
  queue.requeueFront(batch)
  assert.deepEqual(queue.drain(1), [expected])
})

it('worker assembly preserves UTF-8, size limits and local fallback after shutdown', async () => {
  const policy = SecurityScrubber.createIsolated(config.privacy)
  const event = policy.scrub({ type: 'request', eventId: 'x', url: '/जयपुर' } as unknown as SDKEvent)
  rememberScrubbed(event, policy)
  const parts = prepareScrubbedBatch([event], policy, 'requests', { service: 'test' })!
  const pool = new SerializationPool(1)
  try {
    assert.equal(await pool.tryPrepared(parts, 'gzip', 8192), undefined)
    let reply = await pool.tryPrepared(parts, 'gzip', 8192, true)
    for (let i = 0; i < 100 && !reply; i++) {
      await wait(50)
      reply = await pool.tryPrepared(parts, 'gzip', 8192)
    }
    assert.ok(reply)
    assert.equal(gunzipSync(reply.buffer).toString(), assembleWire(parts))
    assert.equal((await pool.tryPrepared(parts, 'gzip', 5))?.tooLarge, true)
  } finally {
    await pool.shutdown()
  }
  assert.equal(await pool.tryPrepared(parts, 'gzip', 8192), undefined)
})

it('uses only immutable scrubbed bytes from the same policy and invalidates on refresh', () => {
  const policy = SecurityScrubber.createIsolated(config.privacy)
  const raw = { type: 'request', body: { password: 'secret-value', city: 'Jaipur' } } as unknown as SDKEvent
  const event = policy.scrub(raw)
  rememberScrubbed(event, policy)
  assert.ok(snapshotBytes(event) > 0)
  const encode = () => encodeScrubbedBatch([event], policy, 'requests', {})
  assert.equal(encodeScrubbedBatch([event, raw], policy, 'requests', {}), undefined)
  assert.equal(encodeScrubbedBatch([event], SecurityScrubber.createIsolated(config.privacy), 'requests', {}), undefined)
  Object.assign(event, { body: { password: 'secret-value' } })
  const json = encode()!.toString()
  assert.ok(!json.includes('secret-value'))
  assert.equal(JSON.parse(json).events[0].body.city, 'Jaipur')
  policy.handleConfigChange({} as ConfigDiff, config)
  assert.equal(encode(), undefined)
})

it('keeps standalone spans when a route overrides a zero global rate', () => {
  const engine = SamplingEngine.initialize(config.sampling)
  try {
    assert.equal(engine.standaloneSpansDisabled(), true)
    engine.handleConfigChange({} as ConfigDiff, {
      ...config, sampling: { ...config.sampling, routes: { '/orders': { spans: 1 } } },
    })
    assert.equal(engine.standaloneSpansDisabled(), false)
    assert.ok(engine.shouldSampleSpan('span', '/orders').sampled)
  } finally { SamplingEngine.reset() }
})
