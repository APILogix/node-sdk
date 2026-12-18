import { it } from 'node:test'
import assert from 'node:assert/strict'
import { ScopeManager } from '../../src/core/scope.js'
import { KillswitchEngine } from '../../src/core/killswitch-engine.js'
import { TEST_REMOTE_CONFIG } from '../fixtures/remote-config.js'
import { normalizeContextRecord, normalizeContextValue, snapshotEvent } from '../../src/processors/normalizer.js'
import { SpanDurationTracker } from '../../src/tracing/span-duration.js'
import { EventQueue } from '../../src/transport/queue.js'
import { TransportEventQueue } from '../../src/transport/transport-event-queue.js'
import { CronSubsystem } from '../../src/subsystems/cron-subsystem.js'

it('shares the string budget across BigInt and text, including short remainders', () => {
  assert.equal(normalizeContextValue(123n), '123')
  const result = normalizeContextValue(['abc', 10n ** 50n, 'after'], 8) as string[]
  assert.equal(result.join('').length, 8)
  const circular: unknown[] = []
  circular.push(circular)
  assert.deepEqual(normalizeContextValue(circular), ['[circular]'])
})

it('bounds retained keys without collisions and reads only the prefix of large binary views', () => {
  const key = 'x'.repeat(1025)
  const fields = { [key]: 'large', ok: true }
  const event = snapshotEvent({ type: 'message', ...fields, context: fields } as any) as any
  for (const record of [event, event.context, normalizeContextRecord(fields)]) {
    assert.equal(record.ok, true)
    assert.equal(record.__truncated, '[truncated]')
    assert.equal(Object.hasOwn(record, key), false)
  }
  const keys = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [String(i).repeat(600), i]))
  assert.deepEqual(Object.keys(normalizeContextRecord(keys, 100, 1024)), ['0'.repeat(600), '__truncated'])
  const buffer = Buffer.alloc(4 * 1024 * 1024, 42)
  const prefix = normalizeContextValue(buffer) as Record<string, unknown>
  buffer[0] = 0
  assert.equal(prefix[0], 42)
  assert.equal(prefix[99], 42)
  assert.equal(prefix[100], undefined)
  assert.equal(prefix['__truncated'], '[truncated]')
})

it('isolates synchronous shutdown errors when registering an active kill switch', () => {
  const engine = KillswitchEngine.initialize({ ...TEST_REMOTE_CONFIG.killswitches, disableTracing: true })
  let invoked = false
  try {
    engine.registerSubsystem('disableTracing', {
      startup() {},
      shutdown() { invoked = true; throw Error('test shutdown failure') },
    })
    assert.equal(invoked, true)
  } finally { engine.destroy() }
})

it('accounts for backing storage and isolates drop observers', () => {
  const q = new TransportEventQueue({
    route: 'logs', maxSize: 10, criticalReserve: 1, priority: 'normal',
    overflowStrategy: 'drop_oldest', onDrop() { throw Error('observer') },
  })
  const view = new Uint8Array(new ArrayBuffer(2 ** 21), 0, 1)
  assert.equal(q.enqueue({ type: 'log', level: 'info', message: 'large', args: [view], timestamp: 1 }), false)
  assert.equal(q.droppedCount(), 1)
  assert.equal(q.size(), 0)
})

it('caps bulk tags consistently with single tags', () => {
  const scope = new ScopeManager()
  scope.setTags({ a: 'a'.repeat(4096) })
  assert.equal(scope.getTags().a?.length, 1024)
})

it('limits bootstrap retries across resize, overflow and throwing observers', () => {
  const q = new EventQueue(10)
  q.onDrop(() => { throw Error('observer') })
  for (let i = 0; i < 5; i++) assert.ok(q.addRetry({ i }))
  assert.ok(q.add({ type: 'message' }))
  assert.equal(q.addRetry({}), false)
  assert.equal(q.size(), 6)
  q.configure(2)
  assert.equal(q.getStats().retrySize, 1)
  q.requeueFront([{ i: 9 }, { i: 10 }])
  assert.equal(q.size(), 2)
  assert.deepEqual(q.drain(1), [{ i: 9 }])
  assert.ok(new EventQueue(1).add({ type: 'error' }))
})

it('limits interval retention and restores capacity after cleanup', () => {
  const tracker = new SpanDurationTracker()
  for (let i = 0; i <= 10000; i++) tracker.recordChildInterval('t', String(i), i, i + 1)
  assert.equal(tracker.getChildIntervals('t', '10000').length, 0)
  tracker.cleanupTrace('t')
  tracker.recordChildInterval('t', '10000', 0, 1)
  assert.equal(tracker.getChildIntervals('t', '10000').length, 1)
})

it('continues forwarding cron starts when watchdog slots fill', () => {
  let emitted = 0
  const cron = CronSubsystem.initialize(() => { emitted++ }, {
    sdkName: 'test', sdkVersion: '1', applicationName: 'test', applicationVersion: '1',
    environment: 'test', release: '1', projectId: 'test',
  })
  try {
    for (let i = 0; i < 1025; i++) cron.checkIn(String(i), 'in_progress')
    assert.equal(emitted, 1025)
    assert.equal(cron.getInFlightMonitors().length, 1024)
    cron.checkIn('1', 'ok')
    cron.checkIn('next', 'in_progress')
    assert.ok(cron.getInFlightMonitors().includes('next'))
  } finally { cron.destroy() }
  assert.deepEqual(cron.getInFlightMonitors(), [])
})
