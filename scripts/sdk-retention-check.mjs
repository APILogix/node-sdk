// Run after the ESM build with node --expose-gc scripts/sdk-retention-check.mjs
import assert from 'node:assert/strict'
import { SpanDurationTracker } from '../dist/tracing/span-duration.js'
import { TransportEventQueue } from '../dist/transport/transport-event-queue.js'
import { EventQueue } from '../dist/transport/queue.js'

const queue = new TransportEventQueue({
  route: 'logs', criticalReserve: 0, maxSize: 500, priority: 'normal',
  overflowStrategy: 'drop_oldest',
})
const bootstrap = new EventQueue(100)
const tracker = new SpanDurationTracker()
const samples = []
for (let round = 0; round < 6; round++) {
  const start = performance.now()
  const cpu = process.cpuUsage()
  for (let i = 0; i < 110_000; i++) {
    const event = { type: 'log', level: 'info', message: String(i), timestamp: i }
    queue.enqueue(event)
    bootstrap.addRetry(event)
    bootstrap.add(event)
    tracker.recordChildInterval(String(Math.floor(i / 1000)), String(i), i, i + 1)
  }
  assert.equal(queue.size(), 500)
  assert.equal(queue.drain(500)[0].message, '109500')
  assert.equal(bootstrap.getStats().retrySize, 50)
  assert.ok(bootstrap.size() <= 100)
  assert.equal(tracker.getChildIntervals('0', '0').length, 0)
  assert.equal(tracker.getChildIntervals('109', '109999').length, 1)
  tracker.reset()
  bootstrap.clear()
  const elapsed = performance.now() - start
  const usage = process.cpuUsage(cpu)
  global.gc?.()
  const { heapUsed, external, rss } = process.memoryUsage()
  samples.push({ round, elapsed, cpuMicros: usage.user + usage.system, heapUsed, external, rss })
}
console.log(JSON.stringify({ forcedGC: Boolean(global.gc), samples }, null, 2))
