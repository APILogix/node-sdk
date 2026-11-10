import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import { CronSubsystem } from '../../src/subsystems/cron-subsystem.js'
import type { CronCheckInEvent, EventMetadata } from '../../src/types/event.js'

describe('P1-7: Cron check-in client timestamp', () => {
  const metadata: EventMetadata = {
    sdkName: '@lynktrace/node',
    sdkVersion: '3.3.3',
    applicationName: 'test-app',
    applicationVersion: '1.0.0',
    projectId: 'proj_123',
    environment: 'production',
    release: '1.0.0',
  }

  it('includes both UTC ISO 8601 timestamp and epoch millis in check-in event', () => {
    let capturedEvent: CronCheckInEvent | null = null
    const emitter = (event: CronCheckInEvent) => {
      capturedEvent = event
    }

    const subsystem = CronSubsystem.initialize(emitter, metadata)
    const before = Date.now()
    subsystem.checkIn('data-sync', 'ok', { duration: 120 })
    const after = Date.now()

    assert.ok(capturedEvent, 'Event should have been emitted')
    const event = capturedEvent as CronCheckInEvent

    // 1. Verify epoch millis
    assert.equal(typeof event.timestamp, 'number')
    assert.ok(event.timestamp >= before && event.timestamp <= after, 'timestamp should be current epoch ms')

    // 2. Verify UTC ISO 8601 string exists and is valid
    assert.ok(event.timestampIso, 'timestampIso should be present')
    assert.match(
      event.timestampIso,
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
      'timestampIso must be UTC ISO 8601 string'
    )

    // 3. Verify clientTimestamp alias exists and matches timestampIso
    assert.equal(event.clientTimestamp, event.timestampIso)

    // 4. Verify ISO string parses back to the exact epoch timestamp
    assert.equal(new Date(event.timestampIso).getTime(), event.timestamp)
  })

  it('includes UTC ISO 8601 timestamp in timeout check-in event', async () => {
    let capturedEvent: CronCheckInEvent | null = null
    const emitter = (event: CronCheckInEvent) => {
      capturedEvent = event
    }

    // Initialize with a short 50ms timeout for testing
    const subsystem = CronSubsystem.initialize(emitter, metadata, {
      enabled: true,
      checkInMarginMs: 1000,
      timeoutMs: 50,
    })
    subsystem.checkIn('slow-job', 'in_progress')

    // Wait for timeout to trigger
    await new Promise(resolve => setTimeout(resolve, 80))

    assert.ok(capturedEvent, 'Timeout error event should have been emitted')
    const event = capturedEvent as CronCheckInEvent
    assert.equal(event.status, 'error')
    assert.ok(event.timestampIso, 'timeout event should have timestampIso')
    assert.match(
      event.timestampIso,
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
      'timeout timestampIso must be UTC ISO 8601 string'
    )
    assert.equal(new Date(event.timestampIso).getTime(), event.timestamp)
  })
})
