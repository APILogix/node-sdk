import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { median, minMax } from './stats-util.mjs'

const RUNS = Number(process.env.RUNS || 5)
const SECONDS = Number(process.env.SECONDS_PER_RUN || 15)
const RATES = (process.env.RATES || '500,1000').split(',').map(Number)
const OUT_DIR = path.resolve(process.env.OUT_DIR || path.join(process.cwd(), 'scratch/diag/fix4-bench'))
mkdirSync(OUT_DIR, { recursive: true })

const WT_BEFORE = path.resolve('C:/Users/vikas/AppData/Local/Temp/sdk-wt/fix4-before')
const WT_AFTER = path.resolve('C:/Users/vikas/AppData/Local/Temp/sdk-wt/fix4-after')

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

function runPair(label, wtRoot, rate, runIdx, sdkFirst) {
  const tmpLocal = mkdtempSync(path.join(os.tmpdir(), `sdk-f4-${label}-`))
  try {
    const env = {
      ...process.env,
      LOCALAPPDATA: tmpLocal,
      WT_ROOT: wtRoot,
      DIST_ROOT: path.join(wtRoot, 'dist'),
      MODE_KIND: 'full-sdk',
      RATE: String(rate),
      SECONDS_PER_RUN: String(SECONDS),
      SPAN_RATE: '0',
      VERIFY_IDS: '1',
      SDK_FIRST: sdkFirst ? '1' : '0',
      COLLECTOR_PORT: '19251',
      APP_PORT: '19252',
      CHECK_PREFLIGHT: '0',
      CONFIG_OVERRIDE: JSON.stringify(REALISTIC_OVERRIDE),
    }
    const benchScript = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), 'bench-variant.mjs')
    const res = spawnSync(process.execPath, [benchScript, 'pair'], { env, encoding: 'utf8', timeout: 240_000 })
    const lines = (res.stdout || '').split(/\r?\n/).filter(l => l.startsWith('RESULT '))
    if (lines.length < 2 || res.status !== 0) {
      return { run: runIdx, sdkFirst: sdkFirst ? 1 : 0, valid: false, exitCode: res.status, reasons: [`exit=${res.status}`, (res.stderr || '').slice(-200)] }
    }
    const items = lines.map(l => JSON.parse(l.slice(7)))
    const off = items.find(i => i.mode === 'off')
    const on = items.find(i => i.mode === 'on')
    const ev = on?.events || {}
    const reasons = []
    for (const k of ['invalid', 'badTrace', 'unpaired']) {
      if ((ev[k] ?? 0) !== 0) reasons.push(`${k}=${ev[k]}`)
    }
    if ((off?.failed ?? 0) !== 0) reasons.push(`off.failed=${off.failed}`)
    if ((on?.failed ?? 0) !== 0) reasons.push(`on.failed=${on.failed}`)
    return { run: runIdx, sdkFirst: sdkFirst ? 1 : 0, valid: reasons.length === 0, reasons, exitCode: res.status, off, on }
  } finally {
    rmSync(tmpLocal, { recursive: true, force: true })
  }
}

function summarize(name, rate, host, pairs) {
  const valid = pairs.filter(p => p.valid)
  const cpuDeltas = valid.map(p => ({
    run: p.run,
    offCpuUs: p.off.cpuTotalUs / p.off.ok,
    onCpuUs: p.on.cpuTotalUs / p.on.ok,
    deltaUs: (p.on.cpuTotalUs / p.on.ok) - (p.off.cpuTotalUs / p.off.ok),
    offMainUs: p.off.mainCpuUs / p.off.ok,
    onMainUs: p.on.mainCpuUs / p.on.ok,
  }))
  // Exclude quantized OFF runs (offCpuUs < 60 us/req on 15 s Windows 15.6 ms tick granularity)
  const nonQuantized = cpuDeltas.filter(d => d.offCpuUs >= 60)
  const stat = arr => {
    if (!arr.length) return null
    return { median: +median(arr).toFixed(2), min: +Math.min(...arr).toFixed(2), max: +Math.max(...arr).toFixed(2) }
  }
  return {
    name,
    rate,
    host,
    validCount: valid.length,
    totalCount: pairs.length,
    discarded: pairs.filter(p => !p.valid).map(p => ({ run: p.run, reasons: p.reasons })),
    onRps: stat(valid.map(p => p.on.rps)),
    p95DeltaMs: stat(valid.map(p => p.on.p95 - p.off.p95)),
    rssDeltaMiB: stat(valid.map(p => p.on.peakMiB - p.off.peakMiB)),
    postsPerSec: stat(valid.map(p => p.on.collector.totalPosts / p.on.duration)),
    evPerReq: stat(valid.map(p => p.on.collector.totalEvents / p.on.ok)),
    cpuAllValid: stat(cpuDeltas.map(d => d.deltaUs)),
    cpuExclQuantized: stat(nonQuantized.map(d => d.deltaUs)),
    quantizedRunsExcluded: cpuDeltas.filter(d => d.offCpuUs < 60).map(d => ({ run: d.run, offCpuUs: +d.offCpuUs.toFixed(1) })),
    perRunCpu: cpuDeltas.map(d => ({ run: d.run, offCpuUs: +d.offCpuUs.toFixed(1), onCpuUs: +d.onCpuUs.toFixed(1), deltaUs: +d.deltaUs.toFixed(1), offMainUs: +d.offMainUs.toFixed(1), onMainUs: +d.onMainUs.toFixed(1) })),
    pairs,
  }
}

const tasks = []
for (const r of RATES) {
  tasks.push({ label: `before-70ea83c-${r}`, wt: WT_BEFORE, rate: r })
  tasks.push({ label: `after-fix4-${r}`, wt: WT_AFTER, rate: r })
}

for (const t of tasks) {
  const h = checkHost()
  console.log(`START ${t.label} ${JSON.stringify(h)}`)
  if (h.batteryStatus === 1) {
    console.error(`ABORT before ${t.label}: BatteryStatus=1`)
    process.exit(2)
  }
  const pairs = []
  for (let i = 0; i < RUNS; i++) {
    const p = runPair(t.label, t.wt, t.rate, i + 1, i % 2 === 1)
    pairs.push(p)
    const offUs = p.off ? (p.off.cpuTotalUs / p.off.ok).toFixed(1) : 'n/a'
    const dUs = p.on && p.off ? ((p.on.cpuTotalUs / p.on.ok) - (p.off.cpuTotalUs / p.off.ok)).toFixed(1) : 'n/a'
    console.log(`  run ${i + 1}/${RUNS} valid=${p.valid} offCpu=${offUs} dCpu=${dUs} reasons=${JSON.stringify(p.reasons)}`)
  }
  const postHost = checkHost()
  const s = summarize(t.label, t.rate, { start: h, end: postHost }, pairs)
  writeFileSync(path.join(OUT_DIR, `${t.label}.json`), JSON.stringify(s, null, 2))
  console.log(`SUMMARY ${t.label} valid=${s.validCount}/${s.totalCount} p95=${s.p95DeltaMs?.median} cpuAll=${s.cpuAllValid?.median} cpuExclQ=${s.cpuExclQuantized?.median} exclQ=${JSON.stringify(s.quantizedRunsExcluded)} rss=${s.rssDeltaMiB?.median}`)
}
