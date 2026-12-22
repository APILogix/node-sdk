// Phase 0: Environment gate & OFF pre-flight verification (one rate per invocation, isolated temp LOCALAPPDATA)
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const wtRoot = process.argv[2] ? path.resolve(process.argv[2]) : process.cwd()
const label = process.argv[3] || 'session'
const outPath = path.resolve('perf-results/root-cause', `phase0-env-${label}.txt`)

function sh(cmd) {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-Command', cmd], { encoding: 'utf8', timeout: 30000 })
  return (r.stdout || '').trim() + (r.stderr?.trim() ? `\n[stderr] ${r.stderr.trim()}` : '')
}

const lines = []
lines.push(`=== Phase 0 Environment Gate: ${label} ===`)
lines.push(`Timestamp: ${new Date().toISOString()}`)
lines.push(`Node: ${process.version} (${process.arch}, ${process.platform})`)
lines.push(`Worktree: ${wtRoot}`)
lines.push(`Single-host load gen: YES (load generator runs in parent process on same machine; results are upper bounds)`)
lines.push(`OS: ${sh('(Get-CimInstance Win32_OperatingSystem | Select-Object Caption, Version, BuildNumber, TotalVisibleMemorySize, FreePhysicalMemory | Format-List | Out-String).Trim()')}`)
lines.push(`CPU: ${sh('(Get-CimInstance Win32_Processor | Select-Object Name, NumberOfCores, NumberOfLogicalProcessors, MaxClockSpeed, CurrentClockSpeed, LoadPercentage | Format-List | Out-String).Trim()')}`)
lines.push(`Battery/AC: ${sh('(Get-CimInstance Win32_Battery | Select-Object BatteryStatus, EstimatedChargeRemaining | Format-List | Out-String).Trim()')}`)
lines.push(`Power plan: ${sh('powercfg /getactivescheme')}`)
lines.push(`Processor Performance (5x1s):`)
lines.push(sh("(Get-Counter '\\Processor Information(_Total)\\% Processor Performance','\\Processor Information(_Total)\\% Processor Time' -SampleInterval 1 -MaxSamples 5).CounterSamples | Format-Table Path, CookedValue -AutoSize | Out-String"))
lines.push(`Top 8 CPU processes:`)
lines.push(sh('Get-Process | Sort-Object CPU -Descending | Select-Object -First 8 Name, Id, @{n="CPU_s";e={[math]::Round($_.CPU,1)}}, @{n="WS_MiB";e={[math]::Round($_.WorkingSet64/1MB,1)}} | Format-Table -AutoSize | Out-String'))
lines.push(`Windows Defender exclusions:`)
lines.push(sh('try { (Get-MpPreference -ErrorAction Stop).ExclusionPath | Out-String } catch { "UNREADABLE: " + $_.Exception.Message }'))
lines.push(`Defender scan check (node_modules / spool / temp): NOT VERIFIABLE without Administrator elevation unless listed above.`)

// Run OFF pre-flight via inline runner that executes ONLY OFF mode in scripts/http-rate-benchmark.mjs
// Wait: http-rate-benchmark.mjs has no OFF_ONLY env, so we run a tiny OFF-only invocation calling the exact same app/load logic.
const results = {}
let gatePass = true
for (const rate of [1000, 5000]) {
  const tmpLocal = mkdtempSync(path.join(os.tmpdir(), `lt-preflight-${rate}-`))
  const env = {
    ...process.env,
    LOCALAPPDATA: tmpLocal,
    APPDATA: tmpLocal,
    WT_ROOT: wtRoot,
    OFF_ONLY: '1',
    RATE: String(rate),
    SECONDS_PER_RUN: '15',
    WARMUP_SEC: '3',
    WARMUP_RATE: '1000',
  }
  const r = spawnSync(process.execPath, [path.resolve('scratch/diag/bench-variant.mjs')], { cwd: wtRoot, env, encoding: 'utf8', timeout: 60000 })
  rmSync(tmpLocal, { recursive: true, force: true })
  const m = (r.stdout || '').match(/^RESULT (.+)$/m)
  lines.push(`\n--- Pre-flight OFF @ ${rate} RPS (exit=${r.status}) ---`)
  if (r.stderr?.trim()) lines.push(`[stderr] ${r.stderr.trim()}`)
  if (!m || r.status !== 0) {
    lines.push(`FAIL: missing result or non-zero exit. stdout=${r.stdout}`)
    gatePass = false
    continue
  }
  const data = JSON.parse(m[1])
  results[rate] = data
  lines.push(JSON.stringify({ rps: data.rps, p50: data.p50, p95: data.p95, p99: data.p99, cpuPct: data.cpuPct, mainCpuPct: data.mainCpuPct, peakMiB: data.peakMiB, loopP99: data.loopP99, failed: data.failed, missed: data.missed }))
  if (rate === 1000) {
    const ok = data.p95 < 5 && data.failed === 0
    lines.push(`Gate 1k (P95 < 5 ms, failed=0): ${ok ? 'PASS' : 'FAIL'} (p95=${data.p95.toFixed(2)} ms, rps=${data.rps.toFixed(1)}, failed=${data.failed})`)
    if (!ok) gatePass = false
  } else {
    const ok = data.rps >= 4500 && data.p95 < 15 && data.failed === 0
    lines.push(`Gate 5k (RPS >= 4500, P95 < 15 ms, failed=0): ${ok ? 'PASS' : 'FAIL'} (rps=${data.rps.toFixed(1)}, p95=${data.p95.toFixed(2)} ms, failed=${data.failed})`)
    if (!ok) gatePass = false
  }
}

lines.push(`\n=== PHASE 0 VERDICT: ${gatePass ? 'PASS' : 'FAIL — ABORT'} ===`)
writeFileSync(outPath, lines.join('\n') + '\n', 'utf8')
console.log(lines.join('\n'))
if (!gatePass) process.exitCode = 1
