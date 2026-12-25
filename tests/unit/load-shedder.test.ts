import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  CRITICAL_INFO_LOG_KEEP_RATE,
  LoadShedder,
  PRESSURED_INFO_LOG_KEEP_RATE,
  PressureMetricAggregator,
} from '../../src/transport/load-shedder.js'

describe('LoadShedder brownout behavior', () => {
  it('keeps a deterministic request sample during critical pressure', () => {
    const shedder = new LoadShedder(() => 'critical')
    let kept = 0
    let shed = 0

    for (let index = 0; index < 500; index++) {
      if (shedder.shouldShed({ type: 'request', eventId: `request-${index}` })) shed++
      else kept++
    }

    assert.ok(kept > 0, 'critical pressure should not block all request capture')
    assert.ok(shed > 0, 'critical pressure should still reduce request volume')
  })

  it('never drops cron check-ins of any status during critical pressure', () => {
    const shedder = new LoadShedder(() => 'critical')
    for (const status of ['ok', 'in_progress', 'error']) {
      assert.equal(shedder.shouldShed({ type: 'cron_checkin', status, eventId: `cron-${status}` }), false)
    }
  })

  it('never samples or drops metrics during pressured or critical pressure', () => {
    for (const state of ['PRESSURED', 'CRITICAL', 'RECOVERING'] as const) {
      const shedder = new LoadShedder(() => state)
      for (let i = 0; i < 100; i++) {
        assert.equal(shedder.shouldShed({ type: 'metric', eventId: `metric-${i}` }), false)
      }
      assert.equal(shedder.getStats().droppedByType['metric'] ?? 0, 0)
    }
  })

  it('aggregates counters and histograms under pressure with bounded memory', () => {
    const agg = new PressureMetricAggregator(2)
    assert.equal(agg.recordCounter('http.reqs', 2, { route: '/a' }), true)
    assert.equal(agg.recordCounter('http.reqs', 3, { route: '/a' }), true)
    assert.equal(agg.recordHistogram('http.latency', 10, { route: '/a' }), true)
    assert.equal(agg.recordHistogram('http.latency', 30, { route: '/a' }), true)
    assert.equal(agg.recordCounter('http.reqs', 1, { route: '/overflow' }), false)
    assert.equal(agg.size, 2)
    assert.equal(agg.droppedSeries, 1)

    const drained = agg.drain()
    const counter = drained.find(m => m.kind === 'counter')
    const hist = drained.find(m => m.kind === 'histogram')
    assert.equal(counter?.kind, 'counter')
    assert.equal(counter?.value, 5)
    assert.equal(counter?.count, 2)
    assert.equal(hist?.kind, 'histogram')
    assert.equal(hist?.count, 2)
    assert.equal(hist?.sum, 40)
    assert.equal(hist?.min, 10)
    assert.equal(hist?.max, 30)
  })

  it('deterministically samples info logs by eventId and records rate and drop counts', () => {
    for (const [state, expectedRate] of [
      ['PRESSURED', PRESSURED_INFO_LOG_KEEP_RATE],
      ['CRITICAL', CRITICAL_INFO_LOG_KEEP_RATE],
    ] as const) {
      const shedder = new LoadShedder(() => state)
      let kept = 0
      let dropped = 0
      let recordedEvent: Record<string, unknown> | null = null
      for (let i = 0; i < 400; i++) {
        const ev: Record<string, unknown> = { type: 'log', level: 'info', eventId: `log-${i}` }
        if (shedder.shouldShed(ev)) {
          dropped++
        } else {
          kept++
          recordedEvent ??= ev
        }
      }
      assert.ok(kept > 0, `${state} should sample some info logs instead of 100% drop`)
      assert.ok(dropped > 0, `${state} should drop some info logs`)
      assert.equal(recordedEvent?.['sampling_rate'], expectedRate)
      assert.equal(recordedEvent?.['sampling_reason'], 'pressure_log_sampled')
      const stats = shedder.getStats()
      assert.equal(stats.appliedLogSampleRate, expectedRate)
      assert.equal(stats.droppedByPriority.p3_low, dropped)
      assert.equal(stats.droppedByType['log'], dropped)
      assert.equal(stats.totalShed, dropped)
    }
  })

  it('never drops crash telemetry during critical pressure', () => {
    const shedder = new LoadShedder(() => 'critical')

    assert.equal(shedder.shouldShed({
      type: 'error',
      eventId: 'fatal-1',
      mechanism: { type: 'uncaughtException' },
    }), false)
  })
})
