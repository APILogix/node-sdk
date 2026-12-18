import { it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PersistentStorage } from '../../src/storage/persistent-storage.js'
import { invocationFlushBudget, wrapHandler } from '../../src/serverless/handler.js'
import type { Event } from '../../src/types/event.js'

it('reserves Lambda response time, reads the deadline after business logic and preserves results', async () => {
  const ctx = { remaining: 250, getRemainingTimeInMillis() { return this.remaining } }
  assert.equal(invocationFlushBudget(ctx, 1500), 150)
  assert.equal(invocationFlushBudget(ctx, 50), 50)
  assert.equal(invocationFlushBudget({}, 333), 333)
  assert.equal(invocationFlushBudget({ getRemainingTimeInMillis() { throw Error() } }, 42), 42)
  const handler = wrapHandler(async () => { ctx.remaining = 70; return 'ok' })
  assert.equal(await handler({}, ctx), 'ok')
  assert.equal(invocationFlushBudget(ctx, 1500), 0)
})

it('isolates simultaneous container writers, recovers stopped and expired slots and removes ACKed events', async () => {
  const root = await mkdtemp(join(tmpdir(), 'lynktrace-volume-'))
  const prior = process.env.LYNKTRACE_STORAGE_DIR
  process.env.LYNKTRACE_STORAGE_DIR = root
  const instances = new Set<PersistentStorage>()
  function create(key = 'abcd1234a') {
    const storage = new PersistentStorage()
    storage.configure({ apiKeyHash: key })
    instances.add(storage)
    return storage
  }
  const event = { type: 'message', eventId: 'fixed', message: 'offline', timestamp: Date.now() } as Event
  try {
    const first = create()
    await first.init()
    const path = first.dataFilePath
    first.updateLimits({ maxEvents: 100 })
    assert.equal(first.dataFilePath, path)
    first.persist(event)
    await first.flush()
    const live = create()
    assert.deepEqual(await live.init(), [])
    assert.notEqual(live.directory, first.directory)
    await first.shutdown()
    assert.deepEqual(await create('abcd1234b').init(), [])
    const a = create(), b = create()
    const [left, right] = await Promise.all([a.init(), b.init()])
    assert.deepEqual([...left, ...right], [event])
    const owner = left.length ? a : b
    await utimes(owner.directory, new Date(0), new Date(0))
    const replacement = create()
    assert.deepEqual(await replacement.init(), [event])
    await replacement.discard([event])
    await replacement.shutdown()
    assert.deepEqual(await create().init(), [])
    const resumed = { ...event, eventId: 'resumed' }
    owner.persist(resumed)
    await owner.flush()
    await owner.shutdown()
    const next = create()
    assert.deepEqual(await next.init(), [resumed])
    await next.discard([resumed])
    next.persistBatch([event, resumed])
    await next.flush()
    await next.shutdown()
    const small = create()
    small.updateLimits({ maxEvents: 1 })
    assert.deepEqual(await small.init(), [event])
    await small.discard([event])
    assert.deepEqual(await small.replay(), [resumed])
  } finally {
    if (prior === undefined) delete process.env.LYNKTRACE_STORAGE_DIR
    else process.env.LYNKTRACE_STORAGE_DIR = prior
    await Promise.all([...instances].map(storage => storage.shutdown()))
    await rm(root, { recursive: true, force: true })
  }
})
