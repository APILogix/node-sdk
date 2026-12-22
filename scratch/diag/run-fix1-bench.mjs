import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { median, minMax } from './stats-util.mjs'

const TARGET = process.argv[2] || 'all' // baseline | fix1 | all
const RUNS = Number(process.env.RUNS || 5)
const SECONDS = Number(process.env.SECONDS_PER_RUN || 15)
const RATES = (process.env.RATES || '500,1000').split(',').map(Number)
const REPO_ROOT = process.cwd()
const WT_BASE = 'C:/Users/vikas/AppData/Local/Temp/sdk-wt/be13483'
const OUT_DIR = path.resolve(process.env.OUT_DIR || path.join(REPO_ROOT, 'scratch/diag/fix1'))
mkdirSync(OUT_DIR, { recursive: true })

function runPair(label, wtRoot, distRoot, rate, runIdx, sdkFirst) {
  const tmpLocal = mkdtempSync(path.join(os.tmpdir(), `sdk-fix1-${label}-`))
  try {
    const env = {
      ...process.env,
      LOCALAPPDATA: tmpLocal,
      WT_ROOT: wtRoot,
      DIST_ROOT: distRoot,
      MODE_KIND: 'full-sdk',
      RATE: String(rate),
      SECONDS_PER_RUN: String(SECONDS),
      SPAN_RATE: '1',
      VERIFY_IDS: '1',
      SDK_FIRST: sdkFirst ? '1' : '0',
      COLLECTOR_PORT: '19221',
      APP_PORT: '19222',
      CHECK_PREFLIGHT: '0',
    }
    const res = spawnSync(process.execPath, ['scratch/diag/bench-variant.mjs', 'pair'], {
      env,
      encoding: 'utf8',
      timeout: 180_000,
    })
    const lines = (res.stdout || '').split(/\r?\n/).filter((l) => l.startsWith('RESULT '))
    if (lines.length < 2 || res.status !== 0) {
      return {
        run: runIdx,
        sdkFirst: sdkFirst ? 1 : 0,
        valid: false,
        exitCode: res.status,
        reasons: [`exit=${res.status}`, `results=${lines.length}`, (res.stderr || '').slice(-200)],
      }
    }
    const items = lines.map((l) => JSON.parse(l.slice(7)))
    const off = items.find((i) => i.mode === 'off')
    const on = items.find((i) => i.mode === 'on')
    if (!off || !on) {
      return {
        run: runIdx,
        sdkFirst: sdkFirst ? 1 : 0,
        valid: false,
        exitCode: res.status,
        reasons: ['missing off/on RESULT'],
      }
    }
    const parsed = { off, on }
    const ev = parsed.on?.events || {}
    const reasons = []
    if (res.status !== 0) reasons.push(`exit=${res.status}`)
    for (const k of ['invalid', 'badTrace', 'unpaired', 'missingSpans', 'extraSpans']) {
      if ((ev[k] ?? 0) !== 0) reasons.push(`${k}=${ev[k]}`)
    }
    if ((parsed.off?.failed ?? 0) !== 0) reasons.push(`off.failed=${parsed.off.failed}`)
    if ((parsed.on?.failed ?? 0) !== 0) reasons.push(`on.failed=${parsed.on.failed}`)
    return {
      run: runIdx,
      sdkFirst: sdkFirst ? 1 : 0,
      valid: reasons.length === 0,
      reasons,
      exitCode: res.status,
      ...parsed,
    }
  } finally {
    rmSync(tmpLocal, { recursive: true, force: true })
  }
}

function summarize(name, rate, pairs) {
  const valid = pairs.filter((p) => p.valid)
  const sample = valid[0] || pairs.find((p) => p.on)
  const vals = (arr, fn) => arr.map(fn).filter((v) => typeof v === 'number' && Number.isFinite(v))
  const stat = (arr) => {
    if (!arr.length) return null
    const mm = minMax(arr)
    return { median: median(arr), min: mm.min, max: mm.max }
  }
  const completed = pairs.filter((p) => p.on && p.off)
  const buildStats = (set) => {
    const flushTotals = {}
    for (const p of set) {
      const fr = p.on?.transportStats?.flushReasonsDelta || {}
      for (const [route, cnts] of Object.entries(fr)) {
        flushTotals[route] = flushTotals[route] || {}
        for (const [k, v] of Object.entries(cnts)) {
          flushTotals[route][k] = (flushTotals[route][k] ?? 0) + v
        }
      }
    }
    return {
      offRps: stat(vals(set, (p) => p.off.rps)),
      onRps: stat(vals(set, (p) => p.on.rps)),
      offP95: stat(vals(set, (p) => p.off.p95)),
      onP95: stat(vals(set, (p) => p.on.p95)),
      p95DeltaMs: stat(vals(set, (p) => p.on.p95 - p.off.p95)),
      cpuPctDelta: stat(vals(set, (p) => p.on.cpuPct - p.off.cpuPct)),
      cpuUsPerReqDelta: stat(vals(set, (p) => (p.on.cpuTotalUs / p.on.ok) - (p.off.cpuTotalUs / p.off.ok))),
      rssDeltaMiB: stat(vals(set, (p) => p.on.peakMiB - p.off.peakMiB)),
      postsPerSec: stat(vals(set, (p) => p.on.collector.totalPosts / p.on.duration)),
      postsPerSecInWindow: stat(vals(set, (p) => {
        const fr = p.on.transportStats?.flushReasonsDelta || {}
        let total = 0
        for (const cnts of Object.values(fr)) for (const v of Object.values(cnts)) total += v
        return total / p.on.duration
      })),
      postsPer1k: stat(vals(set, (p) => (p.on.collector.totalPosts / p.on.ok) * 1000)),
      avgEventsPerPost: stat(vals(set, (p) => p.on.collector.avgEventsPerPost)),
      evPerReq: stat(vals(set, (p) => p.on.collector.totalEvents / p.on.ok)),
      wireBytesPerReq: stat(vals(set, (p) => p.on.collector.totalWireBytes / p.on.ok)),
      rawBytesPerReq: stat(vals(set, (p) => p.on.collector.totalRawBytes / p.on.ok)),
      localFallback: stat(vals(set, (p) => p.on.localFallback ?? 0)),
      droppedDelta: stat(vals(set, (p) => p.on.transportStats?.droppedDelta ?? 0)),
      droppedTotalByRoute: stat(vals(set, (p) => {
        const dbr = p.on.transportStats?.droppedByRouteDelta
        return dbr ? Object.values(dbr).reduce((a, b) => a + b, 0) : 0
      })),
      rateLimitDeferralsTotal: stat(vals(set, (p) => {
        const rld = p.on.transportStats?.rateLimitDeferralsDelta
        return rld ? Object.values(rld).reduce((a, b) => a + b, 0) : 0
      })),
      queueHwmMax: stat(vals(set, (p) => {
        const hwm = p.on.transportStats?.queueHighWaterMark
        return hwm ? Math.max(...Object.values(hwm)) : 0
      })),
      queueHwmByRoute: (() => {
        const res = {}
        for (const p of set) {
          const hwm = p.on?.transportStats?.queueHighWaterMark || {}
          for (const [r, v] of Object.entries(hwm)) {
            res[r] = Math.max(res[r] ?? 0, v)
          }
        }
        return res
      })(),
      droppedByRouteTotals: (() => {
        const res = {}
        for (const p of set) {
          const dbr = p.on?.transportStats?.droppedByRouteDelta || {}
          for (const [r, v] of Object.entries(dbr)) {
            res[r] = (res[r] ?? 0) + v
          }
        }
        return res
      })(),
      deferralsByRouteTotals: (() => {
        const res = {}
        for (const p of set) {
          const rld = p.on?.transportStats?.rateLimitDeferralsDelta || {}
          for (const [r, v] of Object.entries(rld)) {
            res[r] = (res[r] ?? 0) + v
          }
        }
        return res
      })(),
      dropWarns: stat(vals(set, (p) => p.on.warns?.drop ?? 0)),
      stderrWarns: stat(vals(set, (p) => p.on.warns?.stderr ?? 0)),
      unpaired: stat(vals(set, (p) => p.on.events?.unpaired ?? 0)),
      missingSpans: stat(vals(set, (p) => p.on.events?.missingSpans ?? 0)),
      extraSpans: stat(vals(set, (p) => p.on.events?.extraSpans ?? 0)),
      invalid: stat(vals(set, (p) => p.on.events?.invalid ?? 0)),
      badTrace: stat(vals(set, (p) => p.on.events?.badTrace ?? 0)),
      mainElu: stat(vals(set, (p) => p.on.mainElu?.utilization ?? null)),
      flushTotals,
    }
  }
  return {
    name,
    rate,
    validCount: valid.length,
    totalCount: pairs.length,
    discarded: pairs.filter((p) => !p.valid).map((p) => ({ run: p.run, reasons: p.reasons })),
    ...buildStats(valid),
    allCompletedStats: buildStats(completed),
    resolvedRoutes: sample?.on?.transportStats?.resolvedRoutes ?? null,
    maxBytesPerSecond: sample?.on?.transportStats?.maxBytesPerSecond ?? null,
    maxPostsPerSecond: sample?.on?.transportStats?.maxPostsPerSecond ?? null,
    maxPostsPerRoutePerSecond: sample?.on?.transportStats?.maxPostsPerRoutePerSecond ?? null,
    maxGlobalPostsPerSecond: sample?.on?.transportStats?.maxGlobalPostsPerSecond ?? null,
    pairs,
  }
}

const targets = []
if (TARGET === 'baseline' || TARGET === 'all') {
  targets.push({ label: 'baseline-be13483', wtRoot: WT_BASE, distRoot: path.join(WT_BASE, 'dist') })
}
if (TARGET === 'fix1' || TARGET === 'all') {
  targets.push({ label: 'fix1-batching', wtRoot: REPO_ROOT, distRoot: path.join(REPO_ROOT, 'dist') })
}
if (TARGET === 'custom') {
  targets.push({ label: process.env.LABEL || 'custom', wtRoot: REPO_ROOT, distRoot: path.join(REPO_ROOT, 'dist') })
}

for (const t of targets) {
  for (const rate of RATES) {
    console.log(`=== Running ${t.label} @ ${rate} RPS (${RUNS} pairs x ${SECONDS}s) ===`)
    const pairs = []
    for (let i = 1; i <= RUNS; i++) {
      const sdkFirst = i % 2 === 0
      const p = runPair(t.label, t.wtRoot, t.distRoot, rate, i, sdkFirst)
      pairs.push(p)
      console.log(
        `  run ${i} sdkFirst=${sdkFirst ? 1 : 0} valid=${p.valid}` +
        (p.on ? ` onRps=${p.on.rps.toFixed(1)} p95d=${(p.on.p95 - p.off.p95).toFixed(2)}ms posts/s=${(p.on.collector.totalPosts / p.on.duration).toFixed(2)} ev/post=${p.on.collector.avgEventsPerPost.toFixed(2)} drops=${p.on.transportStats?.droppedDelta ?? 0} warns=${p.on.warns?.stderr ?? 0}` : '') +
        (p.reasons.length ? ` reasons=[${p.reasons.join(', ')}]` : ''),
      )
    }
    const summary = summarize(t.label, rate, pairs)
    const outPath = path.join(OUT_DIR, `${t.label}-${rate}.json`)
    writeFileSync(outPath, JSON.stringify(summary, null, 2))
    console.log(`Saved ${outPath}`)
  }
}
