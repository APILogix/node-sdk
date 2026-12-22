import { pathToFileURL } from 'node:url'
import path from 'node:path'

const BEFORE_WT = path.resolve(process.argv[2] || 'C:/Users/vikas/AppData/Local/Temp/sdk-wt/fix4-before')
const AFTER_WT = path.resolve(process.argv[3] || 'C:/Users/vikas/AppData/Local/Temp/sdk-wt/fix3')
const toUrl = (wt, rel) => pathToFileURL(path.join(wt, rel)).href

async function benchMarkFinalized(label, wt, N = 50_000) {
  const { TraceAggregator } = await import(toUrl(wt, 'dist/tracing/trace-aggregator.js'))
  const agg = new TraceAggregator({ orphanTimeoutMs: 60_000, sweepIntervalMs: 60_000 })
  const mark = agg.markFinalized.bind(agg)
  // Warm up to steady-state maxFinalizedHistory (10,000)
  for (let i = 0; i < 10_000; i++) mark(`w-${i}`)
  const t0 = performance.now()
  for (let i = 0; i < N; i++) mark(`t-${i}`)
  const elapsedMs = performance.now() - t0
  agg.stop()
  return { label, N, elapsedMs, usPerCall: (elapsedMs * 1000) / N }
}

async function benchShouldShed(label, wt, N = 200_000, passCached = false) {
  const { LoadShedder } = await import(toUrl(wt, 'dist/transport/load-shedder.js'))
  const shedder = new LoadShedder(() => ({ level: 'HEALTHY', score: 0, pressureState: 'HEALTHY' }))
  const sample = {
    type: 'request',
    eventId: 'ev-1',
    traceId: 'tr-1',
    requestId: 'rq-1',
    timestamp: Date.now(),
  }
  // Warmup
  for (let i = 0; i < 10_000; i++) {
    const p = shedder.classifyEvent(sample)
    if (passCached) shedder.shouldShed(sample, p)
    else shedder.shouldShed(sample)
    if (passCached) void p
    else shedder.classifyEvent(sample)
  }
  const t0 = performance.now()
  for (let i = 0; i < N; i++) {
    const p = shedder.classifyEvent(sample)
    if (passCached) {
      shedder.shouldShed(sample, p)
      // routeProcessed reuses cached p instead of 3rd classifyEvent
      void p
    } else {
      shedder.shouldShed(sample)
      shedder.classifyEvent(sample)
    }
  }
  const elapsedMs = performance.now() - t0
  return { label, N, elapsedMs, usPerEvent: (elapsedMs * 1000) / N }
}

const median = arr => {
  const s = [...arr].sort((a, b) => a - b)
  const m = Math.floor(s.length / 2)
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

const rounds = 5
const mfBefore = []
const mfAfter = []
const csBefore = []
const csAfter = []

for (let r = 0; r < rounds; r++) {
  if (r % 2 === 0) {
    mfBefore.push((await benchMarkFinalized('before', BEFORE_WT)).usPerCall)
    mfAfter.push((await benchMarkFinalized('after', AFTER_WT)).usPerCall)
    csBefore.push((await benchShouldShed('before', BEFORE_WT, 200_000, false)).usPerEvent)
    csAfter.push((await benchShouldShed('after', AFTER_WT, 200_000, true)).usPerEvent)
  } else {
    mfAfter.push((await benchMarkFinalized('after', AFTER_WT)).usPerCall)
    mfBefore.push((await benchMarkFinalized('before', BEFORE_WT)).usPerCall)
    csAfter.push((await benchShouldShed('after', AFTER_WT, 200_000, true)).usPerEvent)
    csBefore.push((await benchShouldShed('before', BEFORE_WT, 200_000, false)).usPerEvent)
  }
}

const fmt = arr => ({
  median: +median(arr).toFixed(4),
  min: +Math.min(...arr).toFixed(4),
  max: +Math.max(...arr).toFixed(4),
  runs: arr.map(x => +x.toFixed(4)),
})

console.log(JSON.stringify({
  markFinalized_usPerCall: { before: fmt(mfBefore), after: fmt(mfAfter), deltaUs: +(median(mfAfter) - median(mfBefore)).toFixed(4), speedup: +(median(mfBefore) / median(mfAfter)).toFixed(2) },
  classifyEvent3to1_usPerEvent: { before: fmt(csBefore), after: fmt(csAfter), deltaUs: +(median(csAfter) - median(csBefore)).toFixed(4), speedup: +(median(csBefore) / median(csAfter)).toFixed(2) },
}, null, 2))
