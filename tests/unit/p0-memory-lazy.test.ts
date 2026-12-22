import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import { TransportEventQueue } from '../../src/transport/transport-event-queue.js'
import { ProfilingSubsystem } from '../../src/subsystems/profiling-subsystem.js'
import { EntitlementGate } from '../../src/core/entitlement-gate.js'
import { TEST_REMOTE_CONFIG } from '../fixtures/remote-config.js'
import type { EventMetadata, SDKEvent } from '../../src/types/event.js'

const TEST_METADATA: EventMetadata = {
  sdkName: 'pulse-node',
  sdkVersion: '0.0.0-test',
  applicationName: 'lazy-test',
  applicationVersion: '1.0.0',
  projectId: 'test-project',
  environment: 'test',
  release: '1.0.0',
}

describe('P0-2 lazy ring growth & deferred inspector connection', () => {
  afterEach(() => {
    ProfilingSubsystem.reset()
    EntitlementGate.reset()
  })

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

  it('defers inspector.Session().connect() until profiling actually captures', async () => {
    EntitlementGate.initialize({ ...TEST_REMOTE_CONFIG.entitlements, profiling: true })
    const config = {
      ...TEST_REMOTE_CONFIG,
      features: { ...TEST_REMOTE_CONFIG.features, profiling: true },
      sampling: { ...TEST_REMOTE_CONFIG.sampling, profiles: 0 },
      profiling: { enabled: true, cpu: true, heap: true, sampleRate: 0, maxDurationMs: 1000, continuous: false },
    }
    const subsystem = ProfilingSubsystem.initialize(config, () => {}, TEST_METADATA)
    await subsystem.start()
    assert.equal((subsystem as unknown as { inspectorAvailable: boolean }).inspectorAvailable, false)

    // sampleRate=0 must bail out before opening inspector session
    assert.equal(await subsystem.startCpuProfile('trace-zero', 'span-zero'), false)
    assert.equal((subsystem as unknown as { inspectorAvailable: boolean }).inspectorAvailable, false)
  })
})
