/**
 * Dedicated Benchmark & Functional Verification for QuotaController & AdaptivePressureMonitor.
 * Run with: node --expose-gc scripts/quota-pressure-benchmark.mjs
 */
import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import { QuotaController, AdaptivePressureMonitor } from '../dist/internals.js'

function percentile(sorted, p) {
  if (sorted.length === 0) return 0
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))
  return sorted[idx]
}

function bench(name, iterations, fn) {
  // Warmup
  for (let i = 0; i < 1000; i++) fn(i)
  const samples = new Float64Array(iterations)
  const t0 = performance.now()
  for (let i = 0; i < iterations; i++) {
    const s = performance.now()
    fn(i)
    samples[i] = performance.now() - s
  }
  const totalMs = performance.now() - t0
  const sorted = Array.from(samples).sort((a, b) => a - b)
  return {
    name,
    iterations,
    totalMs: Number(totalMs.toFixed(2)),
    opsPerSec: Math.round((iterations / totalMs) * 1000),
    p50Us: Number((percentile(sorted, 50) * 1000).toFixed(3)),
    p95Us: Number((percentile(sorted, 95) * 1000).toFixed(3)),
    p99Us: Number((percentile(sorted, 99) * 1000).toFixed(3)),
  }
}

async function run() {
  // ─── 1. QuotaController Verification & Benchmark ──────────────────────────
  const qc = new QuotaController({ defaultResetWindowMs: 5_000 })

  // Functional checks
  assert.equal(qc.getState(), 'QUOTA_OK')
  assert.equal(qc.shouldAdmit('p2_request', 'requests'), true)

  // Simulate 429 on 'requests' with Retry-After: 1s
  qc.inspectResponse(429, new Headers({ 'retry-after': '1' }), 'requests')
  assert.equal(qc.isExhausted('requests'), true)
  assert.equal(qc.isExhausted('errors'), false, 'errors route must never be throttled')
  assert.equal(qc.shouldAdmit('p2_request', 'requests'), false)
  assert.equal(qc.shouldAdmit('p1_error', 'requests'), false)
  assert.equal(qc.shouldAdmit('p0_critical', 'requests'), true, 'P0 fatal telemetry must never be dropped')
  assert.equal(qc.shouldAdmit('p1_error', 'errors'), true, 'unthrottled errors route remains open')

  const snapAfterDrops = qc.getSnapshot()
  assert.equal(snapAfterDrops.droppedEventsCount, 2)
  assert.equal(snapAfterDrops.droppedByPriority.p2_request, 1)
  assert.equal(snapAfterDrops.droppedByPriority.p1_error, 1)
  assert.equal(snapAfterDrops.droppedByPriority.p0_critical, 0)

  // Verify 2xx recovery clears backoff immediately
  qc.inspectResponse(200, new Headers(), 'requests')
  assert.equal(qc.isExhausted('requests'), false)
  assert.equal(qc.shouldAdmit('p2_request', 'requests'), true)

  // Verify automatic TTL recovery after Retry-After expires
  qc.inspectResponse(429, new Headers({ 'retry-after': '1' }), 'traces')
  assert.equal(qc.isExhausted('traces'), true)
  await new Promise((r) => setTimeout(r, 1100))
  assert.equal(qc.isExhausted('traces'), false, 'traces should auto-recover after Retry-After expires')

  // Benchmarks (100k ops each)
  qc.reset()
  const qcOkBench = bench('QuotaController.shouldAdmit (QUOTA_OK)', 100_000, () => {
    qc.shouldAdmit('p2_request', 'requests')
  })

  qc.inspectResponse(429, new Headers({ 'retry-after': '60' }), 'requests')
  const qcExhaustedBench = bench('QuotaController.shouldAdmit (QUOTA_EXHAUSTED O(1) drop)', 100_000, () => {
    qc.shouldAdmit('p2_request', 'requests')
  })
  const qcP0Bench = bench('QuotaController.shouldAdmit (P0 bypass under 429)', 100_000, () => {
    qc.shouldAdmit('p0_critical', 'requests')
  })
  qc.destroy()

  // ─── 2. AdaptivePressureMonitor Verification & Benchmark ──────────────────
  let simulatedQueueUtil = 0
  const apm = new AdaptivePressureMonitor({
    maxMemoryMb: 1024,
    getQueueUtilization: () => simulatedQueueUtil,
    runtimeMetrics: false,
    eventLoopMonitoring: false,
    gcMonitoring: false,
  })

  assert.equal(apm.getState(), 'HEALTHY')
  assert.equal(apm.shouldShed('normal'), false)

  // Transition HEALTHY -> ELEVATED (queue 76% -> score 50)
  simulatedQueueUtil = 0.76
  apm.poll()
  assert.equal(apm.getState(), 'ELEVATED')

  // Transition ELEVATED -> CRITICAL (queue 95% -> score 80)
  simulatedQueueUtil = 0.95
  apm.poll()
  assert.equal(apm.getState(), 'CRITICAL')
  assert.equal(apm.shouldShed('normal'), true)
  assert.equal(apm.shouldShed('high'), true)
  assert.equal(apm.shouldShed('critical'), false, 'critical priority must never be shed even in CRITICAL pressure')

  // Hysteresis check: dropping queue to 75% (score 50 < 60) -> RECOVERING (not straight to HEALTHY)
  simulatedQueueUtil = 0.75
  apm.poll()
  assert.equal(apm.getState(), 'RECOVERING')

  // Return to healthy (0% -> score 0)
  simulatedQueueUtil = 0.05
  apm.poll()
  apm.poll()
  assert.equal(apm.getState(), 'HEALTHY')

  const apmGetStateBench = bench('AdaptivePressureMonitor.getState()', 100_000, () => {
    apm.getState()
  })
  const apmPollBench = bench('AdaptivePressureMonitor.poll()', 50_000, () => {
    apm.poll()
  })
  const apmRejectBench = bench('AdaptivePressureMonitor.shouldShed()', 100_000, () => {
    apm.shouldShed('normal')
  })
  apm.stop()

  console.log(JSON.stringify({
    quotaController: {
      functionalPassed: true,
      benchmarks: [qcOkBench, qcExhaustedBench, qcP0Bench],
    },
    adaptivePressureMonitor: {
      functionalPassed: true,
      benchmarks: [apmGetStateBench, apmPollBench, apmRejectBench],
    },
  }, null, 2))
}

run().catch((err) => {
  console.error(err)
  process.exit(1)
})
