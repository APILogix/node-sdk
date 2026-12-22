import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { median, minMax } from './stats-util.mjs'

const MODE = process.argv[2] || 'all' // fix2 | fix3 | all
const RUNS = Number(process.env.RUNS || 5)
const SECONDS = Number(process.env.SECONDS_PER_RUN || 15)
const RATES = (process.env.RATES || '500,1000').split(',').map(Number)
const OUT_DIR = path.resolve(process.env.OUT_DIR || path.join(process.cwd(), 'scratch/diag/fix3-bench'))
mkdirSync(OUT_DIR, { recursive: true })

const WT_FIX2 = path.resolve(process.env.WT_FIX2 || 'C:/Users/vikas/AppData/Local/Temp/sdk-wt/fix2')
const WT_FIX3 = path.resolve(process.env.WT_FIX3 || 'C:/Users/vikas/AppData/Local/Temp/sdk-wt/fix3')

// Realistic transport config matching src/constants/defaults.ts (no 100ms / 500-batch stub override)
const REALISTIC_OVERRIDE = {
  limits: { maxPayloadSize: 1_048_577 },
  transport: {
    routes: {
      traces: { batchSize: 2000, flushIntervalMs: 5000 },
      spans: { batchSize: 2000, flushIntervalMs: 5000 },
      requests: { batchSize: 2000, flushIntervalMs: 5000 },
      errors: { batchSize: 100, flushIntervalMs: 1000 },
      metrics: { batchSize: 1000, flushIntervalMs: 10000 },
      logs: { batchSize: 200, flushIntervalMs: 10000 },
      profiles: { batchSize: 5, flushIntervalMs: 30000 },
      events: { batchSize: 50, flushIntervalMs: 5000 },
      crons: { batchSize: 1, flushIntervalMs: 0 },
    },
  },
}

function checkHost() {
  const ps = `$os = Get-CimInstance Win32_OperatingSystem; $bat = Get-CimInstance Win32_Battery -ErrorAction SilentlyContinue; $cpu = (Get-Counter '\\Processor Information(_Total)\\% Processor Utility' -ErrorAction SilentlyContinue).CounterSamples.CookedValue; $plan = (powercfg /getactivescheme).Trim(); @{ freeRamGB = [math]::Round($os.FreePhysicalMemory/1MB,2); totalRamGB = [math]::Round($os.TotalVisibleMemorySize/1MB,2); batteryStatus = $bat.BatteryStatus; cpuUtil = [math]::Round($cpu,1); plan = $plan } | ConvertTo-Json -Compress`
  const r = spawnSync('powershell', ['-NoProfile', '-Command', ps], { encoding: 'utf8', timeout: 30_000 })
  if (r.status !== 0) return { error: r.stderr || r.stdout }
  return JSON.parse((r.stdout || '{}').trim())
}

function runPair(label, wtRoot, rate, spanRate, runIdx, sdkFirst) {
  const tmpLocal = mkdtempSync(path.join(os.tmpdir(), `sdk-f3-${label}-`))
  try {
    const env = {
      ...process.env,
      LOCALAPPDATA: tmpLocal,
      WT_ROOT: wtRoot,
      DIST_ROOT: path.join(wtRoot, 'dist'),
      MODE_KIND: 'full-sdk',
      RATE: String(rate),
      SECONDS_PER_RUN: String(SECONDS),
      SPAN_RATE: String(spanRate),
      VERIFY_IDS: '1',
      SDK_FIRST: sdkFirst ? '1' : '0',
      COLLECTOR_PORT: '19241',
      APP_PORT: '19242',
      CHECK_PREFLIGHT: '0',
      CONFIG_OVERRIDE: JSON.stringify(REALISTIC_OVERRIDE),
    }
    const res = spawnSync(process.execPath, [path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), 'bench-variant.mjs'), 'pair'], {
      env,
      encoding: 'utf8',
      timeout: 240_000,
    })
    const lines = (res.stdout || '').split(/\r?\n/).filter((l) => l.startsWith('RESULT '))
    if (lines.length < 2 || res.status !== 0) {
      return { run: runIdx, sdkFirst: sdkFirst ? 1 : 0, valid: false, exitCode: res.status, reasons: [`exit=${res.status}`, (res.stderr || '').slice(-200)] }
    }
    const items = lines.map((l) => JSON.parse(l.slice(7)))
    const off = items.find((i) => i.mode === 'off')
    const on = items.find((i) => i.mode === 'on')
    const ev = on?.events || {}
    const reasons = []
    for (const k of spanRate === 1 ? ['invalid', 'badTrace', 'unpaired', 'missingSpans', 'extraSpans'] : ['invalid', 'badTrace', 'unpaired']) {
      if ((ev[k] ?? 0) !== 0) reasons.push(`${k}=${ev[k]}`)
    }
    if ((off?.failed ?? 0) !== 0) reasons.push(`off.failed=${off.failed}`)
    if ((on?.failed ?? 0) !== 0) reasons.push(`on.failed=${on.failed}`)
    return { run: runIdx, sdkFirst: sdkFirst ? 1 : 0, valid: reasons.length === 0, reasons, exitCode: res.status, off, on }
  } finally {
    rmSync(tmpLocal, { recursive: true, force: true })
  }
}

function summarize(name, rate, spanRate, host, pairs) {
  const valid = pairs.filter((p) => p.valid)
  const set = valid.length ? valid : pairs.filter((p) => p.on && p.off)
  const vals = (fn) => set.map(fn).filter((v) => typeof v === 'number' && Number.isFinite(v))
  const stat = (fn) => {
    const a = vals(fn)
    if (!a.length) return null
    const mm = minMax(a)
    return { median: median(a), min: mm.min, max: mm.max }
  }
  const hwmByRoute = {}
  const droppedByRouteTotals = {}
  for (const p of set) {
    for (const [r, v] of Object.entries(p.on?.transportStats?.queueHighWaterMark || {})) {
      hwmByRoute[r] = Math.max(hwmByRoute[r] ?? 0, v)
    }
    for (const [r, v] of Object.entries(p.on?.transportStats?.droppedByRouteDelta || {})) {
      droppedByRouteTotals[r] = (droppedByRouteTotals[r] ?? 0) + v
    }
  }
  return {
    name,
    rate,
    spanRate,
    host,
    validCount: valid.length,
    totalCount: pairs.length,
    discarded: pairs.filter((p) => !p.valid).map((p) => ({ run: p.run, reasons: p.reasons })),
    offRps: stat((p) => p.off.rps),
    onRps: stat((p) => p.on.rps),
    offP95: stat((p) => p.off.p95),
    onP95: stat((p) => p.on.p95),
    p95DeltaMs: stat((p) => p.on.p95 - p.off.p95),
    cpuUsPerReqDelta: stat((p) => (p.on.cpuTotalUs / p.on.ok) - (p.off.cpuTotalUs / p.off.ok)),
    rssDeltaMiB: stat((p) => p.on.peakMiB - p.off.peakMiB),
    postsPerSec: stat((p) => p.on.collector.totalPosts / p.on.duration),
    evPerReq: stat((p) => p.on.collector.totalEvents / p.on.ok),
    embeddedPerReq: stat((p) => (p.on.events?.embedded ?? 0) / p.on.ok),
    standalonePerReq: stat((p) => (p.on.events?.span ?? 0) / p.on.ok),
    localFallback: stat((p) => p.on.localFallback ?? 0),
    unpaired: stat((p) => p.on.events?.unpaired ?? 0),
    missingSpans: stat((p) => p.on.events?.missingSpans ?? 0),
    extraSpans: stat((p) => p.on.events?.extraSpans ?? 0),
    hwmByRoute,
    droppedByRouteTotals,
    pairs,
  }
}

const host = checkHost()
console.log('HOST', JSON.stringify(host))
if (host.batteryStatus === 1) {
  console.error('ABORT: Host is on battery (BatteryStatus=1). Plug in AC before running benchmarks.')
  process.exit(2)
}

const tasks = []
if (MODE === 'fix2' || MODE === 'all') {
  for (const r of RATES) {
    tasks.push({ label: `fix2-sr0-${r}`, wt: WT_FIX2, rate: r, spanRate: 0 })
    tasks.push({ label: `fix2-sr1-${r}`, wt: WT_FIX2, rate: r, spanRate: 1 })
  }
}
if (MODE === 'fix3' || MODE === 'all') {
  for (const r of RATES) {
    tasks.push({ label: `fix3-sr0-${r}`, wt: WT_FIX3, rate: r, spanRate: 0 })
  }
}

const summaries = {}
for (const t of tasks) {
  const h = checkHost()
  console.log(`START ${t.label}`, JSON.stringify(h))
  if (h.batteryStatus === 1) {
    console.error(`ABORT before ${t.label}: BatteryStatus=1`)
    process.exit(2)
  }
  const pairs = []
  for (let i = 0; i < RUNS; i++) {
    pairs.push(runPair(t.label, t.wt, t.rate, t.spanRate, i + 1, i % 2 === 1))
    console.log(`  run ${i + 1}/${RUNS} valid=${pairs[i].valid} reasons=${JSON.stringify(pairs[i].reasons)}`)
  }
  const s = summarize(t.label, t.rate, t.spanRate, h, pairs)
  summaries[t.label] = s
  writeFileSync(path.join(OUT_DIR, `${t.label}.json`), JSON.stringify(s, null, 2))
}

// Item 6 tree-span-count parity check: spans=0 embedded/req vs spans=1 embedded/req
for (const r of RATES) {
  const s0 = summaries[`fix3-sr0-${r}`] || summaries[`fix2-sr0-${r}`]
  const s1 = summaries[`fix2-sr1-${r}`]
  if (s0?.embeddedPerReq && s1?.embeddedPerReq) {
    const diff = Math.abs(s0.embeddedPerReq.median - s1.embeddedPerReq.median)
    console.log(`PARITY rate=${r}: sr0_embedded/req=${s0.embeddedPerReq.median.toFixed(4)} sr1_embedded/req=${s1.embeddedPerReq.median.toFixed(4)} sr1_standalone/req=${s1.standalonePerReq?.median?.toFixed(4)} diff=${diff.toFixed(4)}`)
  }
}
