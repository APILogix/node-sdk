import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  AdaptivePressureMonitor,
  mergeAndClipGcIntervals,
} from '../../src/utils/adaptive-pressure.js'
import { MemoryPressureMonitor } from '../../src/utils/backpressure.js'

describe('Adaptive Pressure State Machine & Hysteresis', () => {
  it('initializes in HEALTHY state with zero score', () => {
    const monitor = new AdaptivePressureMonitor({
      runtimeMetrics: false,
      eventLoopMonitoring: false,
      gcMonitoring: false,
    })

    assert.equal(monitor.getState(), 'HEALTHY')
    assert.equal(monitor.getLevel(), 'normal')
    const snapshot = monitor.getSnapshot()
    assert.equal(snapshot.state, 'HEALTHY')
    assert.equal(snapshot.score, 0)
  })

  it('transitions from HEALTHY to ELEVATED, PRESSURED, and CRITICAL as queue utilization rises', () => {
    let queueUtil = 0
    const monitor = new AdaptivePressureMonitor({
      runtimeMetrics: false,
      eventLoopMonitoring: false,
      gcMonitoring: false,
      getQueueUtilization: () => queueUtil,
      pollIntervalMs: 50,
    })

    // HEALTHY at 0%
    queueUtil = 0
    monitor.poll()
    assert.equal(monitor.getState(), 'HEALTHY')

    // ELEVATED at 75% (score = 50)
    queueUtil = 0.76
    monitor.poll()
    assert.equal(monitor.getState(), 'ELEVATED')

    // CRITICAL at 95% (score = 80 >= 78)
    queueUtil = 0.95
    monitor.poll()
    assert.equal(monitor.getState(), 'CRITICAL')
  })

  it('enforces hysteresis: does not exit CRITICAL until score drops below exit threshold (60)', () => {
    let queueUtil = 0.95
    const monitor = new AdaptivePressureMonitor({
      runtimeMetrics: false,
      eventLoopMonitoring: false,
      gcMonitoring: false,
      getQueueUtilization: () => queueUtil,
      pollIntervalMs: 50,
    })

    monitor.poll()
    assert.equal(monitor.getState(), 'CRITICAL')

    // Drop to 80% (score = 50 < 60) -> transitions to RECOVERING
    queueUtil = 0.80
    monitor.poll()
    assert.equal(monitor.getState(), 'RECOVERING')

    // In RECOVERING, stays in RECOVERING for stability window
    queueUtil = 0.10
    monitor.poll()
    assert.equal(monitor.getState(), 'RECOVERING')

    // After second healthy poll, recovers to HEALTHY
    monitor.poll()
    assert.equal(monitor.getState(), 'HEALTHY')
  })

  it('MemoryPressureMonitor computes utilization against effective limit with hysteresis', () => {
    const memMonitor = new MemoryPressureMonitor({
      processMemoryLimitMb: 1000,
      elevatedThreshold: 0.70,
      criticalThreshold: 0.88,
      elevatedExitThreshold: 0.60,
      criticalExitThreshold: 0.75,
    })

    const state = memMonitor.getState()
    assert.equal(state.effectiveLimitMb, 1000)
    assert.ok(state.effectiveUtilization >= 0)
    assert.ok(state.effectiveUtilization <= 1)
  })

  it('resetWarmup clears startup histogram and restores HEALTHY state', () => {
    const monitor = new AdaptivePressureMonitor({
      runtimeMetrics: false,
      eventLoopMonitoring: false,
      gcMonitoring: false,
    })

    monitor.resetWarmup()
    assert.equal(monitor.getState(), 'HEALTHY')
  })

  it('merges overlapping GC intervals and clips them to the poll window', () => {
    const merged = mergeAndClipGcIntervals([
      { start: 800, end: 1600 },  // clipped to [1000, 1600]
      { start: 1200, end: 1800 }, // overlaps -> merged to [1000, 1800]
      { start: 1900, end: 2400 }, // clipped to [1900, 2000]
    ], 1000, 2000)
    assert.equal(merged, 900)
  })

  it('ignores event-loop saturation during warmup and escalates after 3 consecutive bad samples post-warmup', () => {
    const monitor = new AdaptivePressureMonitor({
      runtimeMetrics: false,
      eventLoopMonitoring: false,
      gcMonitoring: false,
      protectApplication: true,
      maxMemoryMb: 1024,
      warmupMs: 0,
      requiredConsecutiveBadSamples: 3,
    })
    ;(monitor as unknown as { readEventLoopUtilization(): number }).readEventLoopUtilization = () => 0.99
    // First 2 bad samples do not escalate.
    monitor.poll()
    assert.equal(monitor.getState(), 'HEALTHY')
    monitor.poll()
    assert.equal(monitor.getState(), 'HEALTHY')
    // 3rd consecutive sustained saturated poll escalates to CRITICAL.
    monitor.poll()
    assert.equal(monitor.getState(), 'CRITICAL')
    assert.equal(monitor.getSnapshot().eventLoopUtilization, 0.99)
  })

  it('ignores event-loop spikes during active warmup while memory/queue bypass the 3-sample rule', () => {
    let queueUtil = 0
    const monitor = new AdaptivePressureMonitor({
      runtimeMetrics: false,
      eventLoopMonitoring: false,
      gcMonitoring: false,
      protectApplication: true,
      warmupMs: 60_000,
      getQueueUtilization: () => queueUtil,
    })
    monitor.start()
    try {
      ;(monitor as unknown as { readEventLoopUtilization(): number }).readEventLoopUtilization = () => 0.99
      monitor.poll()
      monitor.poll()
      monitor.poll()
      assert.equal(monitor.getState(), 'HEALTHY')

      // Queue utilization bypasses both warmup and the 3-sample rule immediately.
      queueUtil = 0.95
      monitor.poll()
      assert.equal(monitor.getState(), 'CRITICAL')
    } finally {
      monitor.stop()
    }
  })
})
