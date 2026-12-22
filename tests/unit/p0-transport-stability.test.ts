import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { gunzipSync } from 'node:zlib'
import { setTimeout as wait } from 'node:timers/promises'
import { compressGzip, getGzipConcurrencyState } from '../../src/utils/compression.js'
import { SecurityScrubber } from '../../src/processors/security-scrubber.js'
import { SerializationPool } from '../../src/transport/serialization-pool.js'
import { assembleWire, prepareScrubbedBatch, rememberScrubbed } from '../../src/transport/wire-snapshot.js'
import type { SDKEvent } from '../../src/types/event.js'
import { TEST_REMOTE_CONFIG as config } from '../fixtures/remote-config.js'

describe('P0 transport stability: gzip concurrency cap & unpooled worker transfer', () => {
  it('bounds concurrent main-thread compressGzip calls to 2 and drains waiters in order', async () => {
    const inputs = Array.from({ length: 8 }, (_, i) =>
      Buffer.from(`payload-${i}-` + 'x'.repeat(24_000), 'utf8'),
    )

    const promises = inputs.map(buf => compressGzip(buf))
    const mid = getGzipConcurrencyState()
    assert.equal(mid.max, 2)
    assert.equal(mid.active, 2)
    assert.equal(mid.queued, 6)

    const results = await Promise.all(promises)
    const after = getGzipConcurrencyState()
    assert.equal(after.active, 0)
    assert.equal(after.queued, 0)

    for (let i = 0; i < inputs.length; i++) {
      assert.deepEqual(gunzipSync(results[i]!), inputs[i])
    }
  })

  it('transfers unpooled gzip and pooled uncompressed buffers accurately from serialization worker', async () => {
    const policy = SecurityScrubber.createIsolated(config.privacy)
    const event = policy.scrub({ type: 'request', eventId: 'tr-1', url: '/hello?token=secret' } as unknown as SDKEvent)
    rememberScrubbed(event, policy)
    const parts = prepareScrubbedBatch([event], policy, 'requests', { service: 'test' })!
    const expectedWire = assembleWire(parts)
    const pool = new SerializationPool(1)
    try {
      let gzReply = await pool.tryPrepared(parts, 'gzip', 8192, true)
      for (let i = 0; i < 100 && !gzReply; i++) {
        await wait(25)
        gzReply = await pool.tryPrepared(parts, 'gzip', 8192)
      }
      assert.ok(gzReply)
      assert.equal(gzReply.algorithm, 'gzip')
      assert.equal(gunzipSync(gzReply.buffer).toString('utf8'), expectedWire)

      // Small uncompressed path exercises pooled Buffer slice copying cleanly.
      const rawReply = await pool.tryPrepared(parts, 'none', 8192)
      assert.ok(rawReply)
      assert.equal(rawReply.algorithm, 'none')
      assert.equal(rawReply.buffer.toString('utf8'), expectedWire)
      assert.equal(rawReply.buffer.byteLength, Buffer.byteLength(expectedWire))
    } finally {
      await pool.shutdown()
    }
  })
})
