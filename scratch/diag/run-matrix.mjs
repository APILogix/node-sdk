// Orchestrates N alternating runs (one rate & one pair per child process invocation,
// isolated empty temp LOCALAPPDATA per run) with Rule #3 validity checks and incremental saving.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { summarizePairs, fmtStats } from './stats-util.mjs'

const name = process.argv[2]
const cfgJson = process.argv[3]
if (!name || !cfgJson) {
  console.error('Usage: node run-matrix.mjs <name> <jsonConfig>')
  process.exit(1)
}
const cfg = JSON.parse(cfgJson)
const targetValid = cfg.runs ?? 5
const maxAttempts = cfg.maxAttempts ?? targetValid + 3
const rate = cfg.rate ?? 1000
const expectIntegrity = cfg.expectIntegrity ?? true
const allowHighLocalFallback = cfg.allowHighLocalFallback ?? false
const maxLocalPct = cfg.maxLocalPct ?? 5
const outTxt = path.resolve('perf-results/root-cause', `${name}.txt`)
const outJson = path.resolve('perf-results/root-cause', `${name}.json`)
const harnessPath = path.resolve('scratch/diag/bench-variant.mjs')

const lines = []
const pairs = []
lines.push(`=== Experiment: ${name} ===`)
lines.push(`Timestamp: ${new Date().toISOString()}`)
lines.push(`Node: ${process.version}`)
lines.push(`Config: ${JSON.stringify(cfg)}`)

let validCount = 0
for (let attempt = 1; attempt <= maxAttempts && validCount < targetValid; attempt++) {
  const sdkFirst = (attempt - 1) % 2 === 1 ? '1' : '0'
  const tmpLocal = mkdtempSync(path.join(os.tmpdir(), `lt-${name}-${attempt}-`))
  const env = {
    ...process.env,
    LOCALAPPDATA: tmpLocal,
    APPDATA: tmpLocal,
    SDK_FIRST: sdkFirst,
    RATE: String(rate),
    SECONDS_PER_RUN: String(cfg.seconds ?? 15),
    WARMUP_SEC: String(cfg.warmupSec ?? 3),
    WARMUP_RATE: String(cfg.warmupRate ?? 1000),
    WT_ROOT: cfg.wtRoot,
    DIST_ROOT: cfg.distRoot ?? path.join(cfg.wtRoot, 'dist'),
    MODE_KIND: cfg.modeKind ?? 'full-sdk',
    CONFIG_OVERRIDE: JSON.stringify(cfg.configOverride ?? {}),
    SPAN_RATE: String(cfg.spanRate ?? 1),
    VERIFY_IDS: cfg.verifyIds === false ? '0' : '1',
    NOOP_SINK: cfg.noopSink ? '1' : '0',
    MAX_SOCKETS: String(cfg.maxSockets ?? 256),
  }
  const r = spawnSync(process.execPath, [harnessPath], { env, encoding: 'utf8', timeout: (cfg.timeoutSec ?? 120) * 1000 })
  rmSync(tmpLocal, { recursive: true, force: true })

  lines.push(`\n--- Attempt ${attempt} (SDK_FIRST=${sdkFirst}, exit=${r.status}) ---`)
  if (r.stderr?.trim()) {
    const errLines = r.stderr.trim().split(/\r?\n/)
    lines.push(`[stderr lines=${errLines.length}] ${errLines.slice(0, 5).join(' | ')}`)
  }
  const results = [...(r.stdout || '').matchAll(/^RESULT (.+)$/gm)].map((m) => JSON.parse(m[1]))
  const off = results.find((x) => x.mode === 'off')
  const on = results.find((x) => x.mode === 'on')
  const reasons = []
  if (r.status !== 0) reasons.push(`nonzero exit=${r.status}`)
  if (!off || !on) {
    reasons.push(`missing result(s): off=${!!off} on=${!!on}`)
  } else {
    // OFF pre-flight sanity (only for 1k and 5k standard rates)
    if (rate === 1000 && (off.p95 >= 5 || off.failed > 0)) reasons.push(`OFF 1k gate fail (p95=${off.p95?.toFixed(2)}, failed=${off.failed})`)
    if (rate === 5000 && (off.rps < 4500 || off.p95 >= 15 || off.failed > 0)) reasons.push(`OFF 5k gate fail (rps=${off.rps?.toFixed(1)}, p95=${off.p95?.toFixed(2)}, failed=${off.failed})`)
    if (on.failed > 0 && !cfg.allowOnErrors) reasons.push(`ON http failed=${on.failed}`)
    if (expectIntegrity && on.events) {
      for (const k of ['invalid', 'badTrace', 'unpaired', 'missingSpans', 'extraSpans']) {
        if ((on.events[k] ?? 0) !== 0) reasons.push(`integrity ${k}=${on.events[k]}`)
      }
    }
    if (!allowHighLocalFallback && Number.isFinite(on.localFallback) && on.collector?.totalEvents > 0) {
      const pct = (on.localFallback / on.collector.totalEvents) * 100
      if (pct > maxLocalPct) reasons.push(`localFallback=${on.localFallback} (${pct.toFixed(1)}% > ${maxLocalPct}%)`)
    }
    lines.push(`OFF: ${JSON.stringify({ rps: off.rps, p95: off.p95, cpuPct: off.cpuPct, mainCpuPct: off.mainCpuPct, peakMiB: off.peakMiB, loopP99: off.loopP99, failed: off.failed })}`)
    lines.push(`ON:  ${JSON.stringify({ rps: on.rps, p95: on.p95, cpuPct: on.cpuPct, mainCpuPct: on.mainCpuPct, workerCpuPct: on.workerCpuPct, peakMiB: on.peakMiB, loopP99: on.loopP99, mainElu: on.mainElu?.utilization, workerElu: on.workerElu?.utilization, workerCompleted: on.workerCompleted, localFallback: on.localFallback, workerPending: on.workerPending, warns: on.warns, events: on.events, collector: on.collector, failed: on.failed, missed: on.missed })}`)
  }

  const valid = reasons.length === 0
  if (valid) validCount++
  lines.push(`STATUS: ${valid ? 'VALID' : 'DISCARDED — ' + reasons.join('; ')}`)
  pairs.push({ run: attempt, sdkFirst: Number(sdkFirst), valid, reasons, exitCode: r.status, off, on })
  // Save incrementally after each attempt
  writeFileSync(outTxt, lines.join('\n') + '\n', 'utf8')
  writeFileSync(outJson, JSON.stringify({ name, cfg, pairs, summary: summarizePairs(pairs, rate) }, null, 2), 'utf8')
}

const summary = summarizePairs(pairs, rate)
lines.push(`\n=== SUMMARY (${summary.validCount} valid, ${summary.discardedCount} discarded) ===`)
if (summary.validCount > 0) {
  lines.push(`OFF rps=${summary.off.rps.med.toFixed(1)} [${summary.off.rps.range.map(x=>x.toFixed(1)).join('..')}], p95=${summary.off.p95.med.toFixed(2)}ms, cpu=${summary.off.cpuPct.med.toFixed(1)}%, mem=${summary.off.peakMiB.med.toFixed(1)}MiB`)
  lines.push(`ON  rps=${summary.on.rps.med.toFixed(1)} [${summary.on.rps.range.map(x=>x.toFixed(1)).join('..')}], p95=${summary.on.p95.med.toFixed(2)}ms, cpu=${summary.on.cpuPct.med.toFixed(1)}%, mainCpu=${summary.on.mainCpuPct.med?.toFixed?.(1)}%, mem=${summary.on.peakMiB.med.toFixed(1)}MiB, loopP99=${summary.on.loopP99.med?.toFixed?.(1)}ms`)
  lines.push(`OVH thr=${summary.overhead.thrPct.toFixed(2)}%, p95=+${summary.overhead.p95Ms.toFixed(2)}ms, cpu=+${summary.overhead.cpuPp.toFixed(2)}pp, mem=+${summary.overhead.memMiB.toFixed(2)}MiB, cpuUs/req=+${summary.overhead.cpuUsPerReqDelta.med?.toFixed?.(1)}`)
  if (Number.isFinite(summary.on.postsPer1k.med)) {
    lines.push(`POSTs/1k req=${summary.on.postsPer1k.med.toFixed(1)} [${summary.on.postsPer1k.range.map(x=>x.toFixed(1)).join('..')}], avgEvents/POST=${summary.on.avgEventsPerPost.med.toFixed(2)}, wireB/req=${summary.on.wireBytesPerReq.med.toFixed(0)}`)
  }
}
writeFileSync(outTxt, lines.join('\n') + '\n', 'utf8')
writeFileSync(outJson, JSON.stringify({ name, cfg, pairs, summary }, null, 2), 'utf8')
console.log(lines.slice(-6).join('\n'))
