import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import { TransportEventQueue } from '../../src/transport/transport-event-queue.js'
import type { SDKEvent } from '../../src/types/event.js'

describe('P0-2 lazy ring growth', () => {

  it('grows InternalRing lazily past initial 64 slots while preserving FIFO, requeueFront, and critical reserve', () => {
    const queue = new TransportEventQueue({
      route: 'events',
      maxSize: 500,
      criticalReserve: 10,
      priority: 'normal',
      overflowStrategy: 'drop_newest',
    })

    const internal = queue as unknown as {
      ordinaryRing: { buf: unknown[]; cap: number }
      criticalRing: { buf: unknown[]; cap: number }
    }
    assert.equal(internal.ordinaryRing.cap, 64)
    assert.equal(internal.criticalRing.cap, 64)

    for (let i = 0; i < 200; i++) {
      assert.equal(queue.enqueue({ type: 'event', eventId: `e-${i}`, name: 'n', timestamp: i } as unknown as SDKEvent), true)
    }
    assert.ok(internal.ordinaryRing.cap >= 200 && internal.ordinaryRing.cap <= 500)
    assert.equal(internal.criticalRing.cap, 64)

    const headBatch = queue.drain(20)
    assert.deepEqual(headBatch.map(e => e.eventId), Array.from({ length: 20 }, (_, i) => `e-${i}`))

    queue.requeueFront(headBatch)
    const all = queue.drain(200)
    assert.equal(all.length, 200)
    assert.deepEqual(all.map(e => e.eventId), Array.from({ length: 200 }, (_, i) => `e-${i}`))

    queue.clear()
    assert.equal(internal.ordinaryRing.cap, 64)
  })
})
