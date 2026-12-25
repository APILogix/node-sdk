import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { SharedBufferBudget, sdkBufferBudget } from '../../src/utils/buffer-budget.js'
import { TransportEventQueue, type QueueDropInfo } from '../../src/transport/transport-event-queue.js'
import { TraceAggregator } from '../../src/tracing/trace-aggregator.js'
import { eventQueue } from '../../src/transport/queue.js'
import type { SDKEvent } from '../../src/types/event.js'

function logEvent(id: string, padSize: number): SDKEvent {
  return {
    type: 'log',
    eventId: id,
    level: 'info',
    message: 'x'.repeat(padSize),
    timestamp: 1,
  } as unknown as SDKEvent
}

function errorEvent(id: string, padSize: number, fatal = false): SDKEvent {
  return {
    type: 'error',
    eventId: id,
    name: 'Error',
    message: 'e'.repeat(padSize),
    stack: [],
    fingerprint: id,
    severity: fatal ? 'fatal' : 'error',
    timestamp: 1,
    context: {},
    classification: { unhandled: false, fatal, crash: false },
  } as unknown as SDKEvent
}

function spanRecord(traceId: string, spanId: string, padSize: number): Record<string, unknown> {
  return {
    type: 'span',
    traceId,
    spanId,
    name: 'op',
    startTime: 10,
    endTime: 20,
    duration: 10,
    status: 'ok',
    isSampled: true,
    attributes: { pad: 's'.repeat(padSize) },
  }
}

describe('SharedBufferBudget across queues and TraceAggregator', () => {
  afterEach(() => {
    eventQueue.clear()
    sdkBufferBudget.setLimitBytes(64 * 1024 * 1024)
  })

  it('enforces one total byte budget across logs, errors, and TraceAggregator and evicts lower-priority logs first', () => {
    const budget = new SharedBufferBudget(20_000)
    const logDrops: QueueDropInfo[] = []
    const errDrops: QueueDropInfo[] = []

    const logs = new TransportEventQueue({
      route: 'logs',
      maxSize: 100,
      criticalReserve: 0,
      priority: 'low',
      overflowStrategy: 'drop_oldest',
      budget,
      onDrop: d => logDrops.push(d),
    })
    const errors = new TransportEventQueue({
      route: 'errors',
      maxSize: 100,
      criticalReserve: 0,
      priority: 'high',
      overflowStrategy: 'drop_newest',
      budget,
      onDrop: d => errDrops.push(d),
    })
    const aggregator = new TraceAggregator({
      budget,
      gracePeriodMs: 60_000,
      maxFinalizationDelayMs: 60_000,
      sweepIntervalMs: 60_000,
    })

    // Fill shared budget with logs (priority rank 1).
    let admittedLogs = 0
    for (let i = 0; i < 20; i++) {
      if (logs.enqueue(logEvent(`log-${i}`, 1_500))) admittedLogs++
      assert.ok(budget.usedBytes <= budget.limit, `budget exceeded after log ${i}: ${budget.usedBytes} > ${budget.limit}`)
    }
    assert.ok(admittedLogs > 0)
    assert.ok(logDrops.length > 0, 'oldest logs should evict under shared byte cap')

    // Adding spans (priority rank 2) must evict logs first and keep total <= limit.
    const res = aggregator.addSpan(spanRecord('trace-1', 'span-1', 2_000), true)
    assert.equal(res, 'buffered')
    assert.ok(budget.usedBytes <= budget.limit, `budget exceeded after span: ${budget.usedBytes} > ${budget.limit}`)

    // Adding an error (priority rank 3) must evict logs/spans and still fit even under drop_newest.
    const okErr = errors.enqueue(errorEvent('err-1', 2_000, false))
    assert.equal(okErr, true)
    assert.ok(budget.usedBytes <= budget.limit, `budget exceeded after error: ${budget.usedBytes} > ${budget.limit}`)
    assert.equal(errDrops.length, 0)

    // Fatal error also stays within budget and evicts ordinary items as needed.
    assert.equal(errors.enqueue(errorEvent('fatal-1', 2_000, true)), true)
    assert.ok(budget.usedBytes <= budget.limit)

    // Cleanup releases every charged byte back to zero.
    logs.detachBudget()
    errors.detachBudget()
    aggregator.stop()
    aggregator.detachBudget()
    assert.equal(budget.usedBytes, 0)
  })

  it('prevents lower-priority logs from evicting errors when shared budget is full', () => {
    const budget = new SharedBufferBudget(12_000)
    const logs = new TransportEventQueue({
      route: 'logs',
      maxSize: 100,
      criticalReserve: 0,
      priority: 'low',
      overflowStrategy: 'drop_oldest',
      budget,
    })
    const errors = new TransportEventQueue({
      route: 'errors',
      maxSize: 100,
      criticalReserve: 0,
      priority: 'high',
      overflowStrategy: 'drop_oldest',
      budget,
    })

    // Fill almost entirely with errors (rank 3).
    let admittedErrors = 0
    for (let i = 0; i < 6; i++) {
      if (errors.enqueue(errorEvent(`err-${i}`, 1_500))) admittedErrors++
    }
    assert.ok(admittedErrors >= 2)
    const errCountBefore = errors.size()

    // Log storm (rank 1) must be rejected instead of evicting errors.
    for (let i = 0; i < 10; i++) {
      logs.enqueue(logEvent(`storm-${i}`, 2_000))
      assert.ok(budget.usedBytes <= budget.limit)
    }
    assert.equal(errors.size(), errCountBefore)

    logs.detachBudget()
    errors.detachBudget()
    assert.equal(budget.usedBytes, 0)
  })

  it('tracks bootstrap eventQueue bytes in sdkBufferBudget and releases on drain/clear', () => {
    sdkBufferBudget.setLimitBytes(10_000)
    const before = sdkBufferBudget.usedBytes
    eventQueue.add({ type: 'message', eventId: 'm1', message: 'a'.repeat(1_000), severity: 'info', timestamp: 1 } as any)
    assert.ok(sdkBufferBudget.usedBytes > before)
    assert.ok(eventQueue.getBufferedBytes() > 0)
    eventQueue.drainAll()
    assert.equal(eventQueue.getBufferedBytes(), 0)
    assert.equal(sdkBufferBudget.usedBytes, before)
  })
})
