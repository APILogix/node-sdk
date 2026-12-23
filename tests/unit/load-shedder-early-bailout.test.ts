import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { LoadShedder } from '../../src/transport/load-shedder.js'
import { AdaptivePressureMonitor } from '../../src/utils/adaptive-pressure.js'

describe('Item K (#15): early pre-allocation load shedding under pressure', () => {
  afterEach(() => {
    // Nothing global mutated
  })

  it('sheds non-error P2 spans early under CRITICAL pressure with deterministic group consistency and accurate counters', () => {
    const shedder = new LoadShedder(() => 'CRITICAL')
    let shed = 0
    let kept = 0
    for (let i = 0; i < 400; i++) {
      const traceId = `trace-early-${i}`
      const first = shedder.shouldShedEarlySpan(traceId, false)
      const second = shedder.shouldShedEarlySpan(traceId, false)
      // Same traceId gets the same decision (except counters increment on each shed span)
      assert.equal(first, second)
      if (first) shed++
      else kept++
    }
    assert.ok(shed > 200, `expected majority of P2 traces shed under CRITICAL, got shed=${shed}`)
    assert.ok(kept > 0, 'deterministic keep sample must retain some healthy traces')

    const stats = shedder.getStats()
    assert.equal(stats.totalShed, shed * 2)
    assert.equal(stats.droppedByPriority.p2_request, shed * 2)
    assert.equal(stats.groupsShed, shed)
  })

  it('never sheds error spans or spans belonging to an error trace group under CRITICAL pressure', () => {
    const shedder = new LoadShedder(() => 'CRITICAL')
    // Find a traceId that would normally be shed
    let target = ''
    for (let i = 0; i < 200; i++) {
      const probe = new LoadShedder(() => 'CRITICAL')
      if (probe.shouldShedEarlySpan(`err-trace-${i}`, false)) {
        target = `err-trace-${i}`
        break
      }
    }
    assert.ok(target.length > 0)

    // Error span itself is preserved and promotes the trace group
    assert.equal(shedder.shouldShedEarlySpan(target, true), false)
    assert.equal(shedder.shouldShedEarlySpan(target, false), false)
    assert.equal(shedder.getStats().totalShed, 0)
  })

  it('does not shed spans early when state is HEALTHY, ELEVATED, or PRESSURED', () => {
    for (const state of ['HEALTHY', 'ELEVATED', 'PRESSURED', 'RECOVERING'] as const) {
      const shedder = new LoadShedder(() => state)
      for (let i = 0; i < 50; i++) {
        assert.equal(shedder.shouldShedEarlySpan(`t-${i}`, false), false)
      }
      assert.equal(shedder.getStats().totalShed, 0)
    }
  })

  it('transitions AdaptivePressureMonitor to CRITICAL when p99 event-loop lag reaches overload threshold (>=150 ms)', () => {
    const monitor = new AdaptivePressureMonitor({
      runtimeMetrics: false,
      eventLoopMonitoring: true,
      gcMonitoring: false,
    })
    // Simulate severe event-loop lag without waiting for real blocking
    ;(monitor as unknown as { lagMonitor: { getStats: () => { p99: number } } }).lagMonitor = {
      getStats: () => ({ p99: 184 }),
    }
    monitor.poll()
    assert.equal(monitor.getState(), 'CRITICAL')
  })
})
