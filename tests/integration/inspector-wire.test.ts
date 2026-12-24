import { it } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { once } from 'node:events'
import { Worker } from 'node:worker_threads'
import { RouteRegistry } from '../../src/transport/route-registry.js'
import { normalizeEvent, snapshotEvent } from '../../src/processors/normalizer.js'
import type { SDKEvent } from '../../src/types/event.js'
import { TEST_REMOTE_CONFIG } from '../fixtures/remote-config.js'

it('round-trips all eight active inspector samples through normalization and the serialization worker', async () => {
  const html = await readFile('sdk-events.html', 'utf8')
  const json = html.match(/<script id="samples" type="application\/json">([\s\S]*?)<\/script>/)?.[1]
  assert.ok(json)
  const samples = (JSON.parse(json) as Array<SDKEvent | { type: string }>)
    .filter((entry): entry is SDKEvent => entry.type !== 'profile')
  const routes = new RouteRegistry(TEST_REMOTE_CONFIG.transport)
  const seen = new Set<string>()
  const worker = new Worker(new URL('../../src/transport/serialization-worker.js', import.meta.url))
  try {
    for (const sample of samples) {
      const { route } = routes.resolve(sample)
      assert.ok(sample.metadata)
      const event = normalizeEvent(snapshotEvent(sample), sample.metadata)
      seen.add(route)
      const reply = once(worker, 'message')
      worker.postMessage({
        id: seen.size, route, timestamp: sample.timestamp, events: [event],
        privacyConfig: TEST_REMOTE_CONFIG.privacy, compression: 'none',
      })
      const [result] = await reply
      assert.equal(result.error, undefined)
      const payload = JSON.parse(Buffer.from(result.buffer).toString())
      assert.equal(payload.route, route)
      assert.deepEqual(payload.events, [sample], sample.type)
    }
    assert.deepEqual(seen, new Set(routes.getRoutes()))
  } finally {
    await worker.terminate()
  }
})
