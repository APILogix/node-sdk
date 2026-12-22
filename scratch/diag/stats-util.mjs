export function median(arr) {
  if (!arr.length) return NaN
  const s = [...arr].sort((a, b) => a - b)
  const m = Math.floor(s.length / 2)
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

export function minMax(arr) {
  if (!arr.length) return [NaN, NaN]
  let mn = Infinity, mx = -Infinity
  for (const v of arr) {
    if (v < mn) mn = v
    if (v > mx) mx = v
  }
  return [mn, mx]
}

export function fmtStats(arr, digits = 2) {
  if (!arr.length) return 'N/A'
  const med = median(arr)
  const [mn, mx] = minMax(arr)
  return `${med.toFixed(digits)} [${mn.toFixed(digits)}..${mx.toFixed(digits)}]`
}

export function summarizePairs(pairs, rate) {
  const valid = pairs.filter((p) => p.valid)
  const discarded = pairs.filter((p) => !p.valid)
  const off = valid.map((p) => p.off)
  const on = valid.map((p) => p.on)
  const pick = (arr, fn) => arr.map(fn).filter((v) => Number.isFinite(v))

  const offRps = pick(off, (x) => x.rps)
  const onRps = pick(on, (x) => x.rps)
  const offP95 = pick(off, (x) => x.p95)
  const onP95 = pick(on, (x) => x.p95)
  const offCpu = pick(off, (x) => x.cpuPct)
  const onCpu = pick(on, (x) => x.cpuPct)
  const offMem = pick(off, (x) => x.peakMiB)
  const onMem = pick(on, (x) => x.peakMiB)
  const onMainCpu = pick(on, (x) => x.mainCpuPct)
  const onLoopP99 = pick(on, (x) => x.loopP99)
  const onLocal = pick(on, (x) => x.localFallback)
  const onWorkerComp = pick(on, (x) => x.workerCompleted)
  const onPosts = pick(on, (x) => x.collector?.totalPosts)
  const onPostsPer1k = valid
    .map((p) => {
      const posts = p.on.collector?.totalPosts
      const reqs = p.on.ok
      return Number.isFinite(posts) && reqs > 0 ? (posts / reqs) * 1000 : NaN
    })
    .filter(Number.isFinite)
  const onAvgBatch = pick(on, (x) => x.collector?.avgEventsPerPost)
  const onTotalEvents = pick(on, (x) => x.collector?.totalEvents)
  const onWireBytesPerReq = valid
    .map((p) => {
      const bytes = p.on.collector?.totalWireBytes
      const reqs = p.on.ok
      return Number.isFinite(bytes) && reqs > 0 ? bytes / reqs : NaN
    })
    .filter(Number.isFinite)
  const onCpuUsPerReq = valid
    .map((p) => {
      const offMs = p.off.cpuTotalUs
      const onMs = p.on.cpuTotalUs
      const reqs = p.on.completed ?? p.on.ok
      const offReqs = p.off.completed ?? p.off.ok
      if (!Number.isFinite(offMs) || !Number.isFinite(onMs) || !reqs || !offReqs) return NaN
      // Per-request total CPU minus OFF per-request CPU scaled to same req count
      return (onMs / reqs) - (offMs / offReqs)
    })
    .filter(Number.isFinite)
  const onRawCpuUsPerReq = valid
    .map((p) => (Number.isFinite(p.on.cpuTotalUs) && p.on.ok > 0 ? p.on.cpuTotalUs / p.on.ok : NaN))
    .filter(Number.isFinite)
  const onMainUsPerReq = valid
    .map((p) => (Number.isFinite(p.on.mainCpuUs) && p.on.ok > 0 ? p.on.mainCpuUs / p.on.ok : NaN))
    .filter(Number.isFinite)
  const offMainUsPerReq = valid
    .map((p) => (Number.isFinite(p.off.mainCpuUs) && p.off.ok > 0 ? p.off.mainCpuUs / p.off.ok : NaN))
    .filter(Number.isFinite)
  const onMainElu = pick(on, (x) => x.mainElu?.utilization)
  const onWorkerCpuUsPerReq = valid
    .map((p) => (Number.isFinite(p.on.workerCpuUs) && p.on.ok > 0 ? p.on.workerCpuUs / p.on.ok : NaN))
    .filter(Number.isFinite)
  const onWorkerElu = pick(on, (x) => x.workerElu?.utilization)

  const medOffRps = median(offRps)
  const medOnRps = median(onRps)
  const medOffP95 = median(offP95)
  const medOnP95 = median(onP95)
  const medOffCpu = median(offCpu)
  const medOnCpu = median(onCpu)
  const medOffMem = median(offMem)
  const medOnMem = median(onMem)

  return {
    rate,
    validCount: valid.length,
    discardedCount: discarded.length,
    discardedReasons: discarded.map((d) => ({ run: d.run, reasons: d.reasons })),
    off: {
      rps: { med: medOffRps, range: minMax(offRps) },
      p95: { med: medOffP95, range: minMax(offP95) },
      cpuPct: { med: medOffCpu, range: minMax(offCpu) },
      peakMiB: { med: medOffMem, range: minMax(offMem) },
      mainUsPerReq: { med: median(offMainUsPerReq), range: minMax(offMainUsPerReq) },
    },
    on: {
      rps: { med: medOnRps, range: minMax(onRps) },
      p95: { med: medOnP95, range: minMax(onP95) },
      cpuPct: { med: medOnCpu, range: minMax(onCpu) },
      peakMiB: { med: medOnMem, range: minMax(onMem) },
      mainCpuPct: { med: median(onMainCpu), range: minMax(onMainCpu) },
      mainUsPerReq: { med: median(onMainUsPerReq), range: minMax(onMainUsPerReq) },
      rawCpuUsPerReq: { med: median(onRawCpuUsPerReq), range: minMax(onRawCpuUsPerReq) },
      workerCpuUsPerReq: { med: median(onWorkerCpuUsPerReq), range: minMax(onWorkerCpuUsPerReq) },
      mainElu: { med: median(onMainElu), range: minMax(onMainElu) },
      workerElu: { med: median(onWorkerElu), range: minMax(onWorkerElu) },
      loopP99: { med: median(onLoopP99), range: minMax(onLoopP99) },
      localFallback: { med: median(onLocal), range: minMax(onLocal) },
      workerCompleted: { med: median(onWorkerComp), range: minMax(onWorkerComp) },
      totalPosts: { med: median(onPosts), range: minMax(onPosts) },
      postsPer1k: { med: median(onPostsPer1k), range: minMax(onPostsPer1k) },
      avgEventsPerPost: { med: median(onAvgBatch), range: minMax(onAvgBatch) },
      totalEvents: { med: median(onTotalEvents), range: minMax(onTotalEvents) },
      wireBytesPerReq: { med: median(onWireBytesPerReq), range: minMax(onWireBytesPerReq) },
    },
    overhead: {
      thrPct: medOffRps > 0 ? ((medOffRps - medOnRps) / medOffRps) * 100 : NaN,
      p95Ms: medOnP95 - medOffP95,
      cpuPp: medOnCpu - medOffCpu,
      memMiB: medOnMem - medOffMem,
      cpuUsPerReqDelta: { med: median(onCpuUsPerReq), range: minMax(onCpuUsPerReq) },
    },
  }
}
