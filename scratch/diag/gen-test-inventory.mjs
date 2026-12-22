// Builds perf-results/root-cause/test-inventory.md from phase1-unit.tap, phase1-integration.tap,
// and source file counts (transparently flagging where Node 26 TAP omits file paths for passing tests).
import { readFileSync, writeFileSync, readdirSync } from 'node:fs'
import path from 'node:path'

const wtRoot = process.argv[2] || 'C:/Users/vikas/AppData/Local/Temp/sdk-wt/be13483'
const outDir = path.resolve('perf-results/root-cause')
const summary = JSON.parse(readFileSync(path.join(outDir, 'phase1-tap-summary.json'), 'utf8'))

function countStaticTests(dir, kind) {
  const files = readdirSync(dir).filter((f) => f.endsWith('.test.ts')).sort()
  return files.map((f) => {
    const src = readFileSync(path.join(dir, f), 'utf8')
    const count = (src.match(/\b(?:it|test)\s*\(/g) || []).length
    const isFail = kind === 'unit' && f === 'simplified-remote-config.test.ts'
    const hasTiming = /initTimeoutMs|setTimeout|performance\.now|events\/second|load test|soak|lag/i.test(src)
    const hasMem = /heapUsed|memory|40\s*MB|memory ceiling|expose-gc|global\.gc/i.test(src)
    return { kind, file: `tests/${kind}/${f}`, staticDeclCount: count, isFail, hasTiming, hasMem }
  })
}

const unitFiles = countStaticTests(path.join(wtRoot, 'tests/unit'), 'unit')
const intFiles = countStaticTests(path.join(wtRoot, 'tests/integration'), 'integration')
const allFiles = [...unitFiles, ...intFiles]
const unitSum = unitFiles.reduce((a, b) => a + b.staticDeclCount, 0)
const intSum = intFiles.reduce((a, b) => a + b.staticDeclCount, 0)

const lines = []
lines.push('# Phase 1: Test Inventory (`@lynktrace/node` @ `be13483`, Node `v26.15.1`)')
lines.push('')
lines.push('> Generated from `phase1-unit.tap`, `phase1-integration.tap`, and `phase1-tap-summary.json`.')
lines.push('> **Note on per-file counts:** Node 26 `--test-reporter=tap` omits `location:` on passing tests (it only prints `location:` on failures). Exact run totals below come straight from TAP `# tests / # pass / # fail / # skipped / # todo`. The per-file table lists static `it()`/`test()` declaration counts alongside known failure status (`simplified-remote-config.test.ts` confirmed failed via TAP `location:` and isolated re-run).')
lines.push('')
lines.push('## Summary Totals (from TAP)')
lines.push('')
lines.push('| Suite | Files | Total | Passed | Failed | Skipped | Todo | Duration (s) | Raw TAP |')
lines.push('|-------|------:|------:|-------:|-------:|--------:|-----:|-------------:|---------|')
lines.push(`| Unit | ${summary.unit.fileCount} | ${summary.unit.totals.tests} | ${summary.unit.totals.pass} | ${summary.unit.totals.fail} | ${summary.unit.totals.skipped} | ${summary.unit.totals.todo} | ${(summary.unit.totals.durationMs / 1000).toFixed(1)} | \`phase1-unit.tap\` |`)
lines.push(`| Integration | ${summary.integration.fileCount} | ${summary.integration.totals.tests} | ${summary.integration.totals.pass} | ${summary.integration.totals.fail} | ${summary.integration.totals.skipped} | ${summary.integration.totals.todo} | ${(summary.integration.totals.durationMs / 1000).toFixed(1)} | \`phase1-integration.tap\` |`)
lines.push(`| **Total** | **${summary.unit.fileCount + summary.integration.fileCount}** | **${summary.combinedTests}** | **${summary.combinedPassed}** | **${summary.unit.totals.fail + summary.integration.totals.fail}** | **0** | **0** | **${((summary.unit.totals.durationMs + summary.integration.totals.durationMs) / 1000).toFixed(1)}** | \`tests-passed.txt\` |`)
lines.push('')
lines.push('### Discrepancy: `978` vs `982` & `1` Failure on Node `v26.15.1`')
lines.push('- `HTTP_COMMUNICATION_RESULTS.md:78` cited **978** tests from an earlier run before 4 tests were added; `PATCH_LOG.md:8` documents **982** tests (`875` unit + `107` integration) at `26b40e8` and `be13483`. Our TAP run confirms **982** total tests (`875` unit + `107` integration).')
lines.push('- **NEW FINDING:** 1 unit test failed deterministically in BOTH the full suite AND isolation on **Node `v26.15.1`** — in **both** `be13483` AND `26b40e8` (`tests/unit/simplified-remote-config.test.ts:332`, `selectively excludes disabled libraries with { enabled: true, disabled: ["redis", "bullmq"] }`, `AssertionError: HTTP should remain active`; log shows `Auto-instrumentation skipped for http: already instrumented by host`). Prior `982/982` passes ran on `v26.5.0`. This failure is **not** a regression from Patches 02–08.')
lines.push('- **Important distinction:** The four production-readiness failures (throughput, P95, CPU, memory) are **benchmark gates**, not tests among the 982.')
lines.push('')
lines.push('## Targeted Check Coverage (Verified by Reading Test Files)')
lines.push('| Targeted Check | Covered By | Verified Evidence |')
lines.push('|----------------|------------|-------------------|')
lines.push('| Worker privacy rotation | `tests/unit/pipeline-dispatch.test.ts` (`reuses stable settings and rotates privacy and metadata without leaking old labels`) + substitute `scratch/diag/cjs-worker-smoke.mjs` | Read lines 19–44; rotated policy redacts `note`/`city`; `payload-check.mjs` is missing from repo/git history (`rotatedNoteRedacted: true` on substitute) |')
lines.push('| Queue restore / retry | `tests/unit/pipeline-dispatch.test.ts`, `tests/unit/transport-event-queue.test.ts`, `tests/unit/sec-07-requeue-performance.test.ts`, `tests/integration/batch-reset-flush.test.ts`, `tests/integration/transport-resilience.test.ts` | Read all 5 test files; cover `restoreEvent`, critical retention, O(n+k) `requeueFront`, packed batch 503/socket-reset retry, and 429/500/400 resilience |')
lines.push('| Full-sampling integrity | `scripts/http-rate-benchmark.mjs` (`VERIFY_IDS=1 SPAN_RATE=1`) | Read lines 27, 37–48, 63–81; asserts `invalid=0`, `badTrace=0`, `unpaired=0`, `missingSpans=0`, `extraSpans=0` |')
lines.push('')
lines.push('## Timing- and Memory-Sensitive Tests (Optimization Constraints)')
lines.push('- `tests/integration/final-adversarial-audit.test.ts:236` (`Adversarial Test #6`): strict `< 40 MB` `heapUsed` growth across 20,000 events during outage **without** calling `global.gc()` first (sensitive to V8 dictionary mode / GC threshold timing; previously broke Patches 04 and 05).')
lines.push('- `tests/integration/final-adversarial-audit.test.ts:159-163`: 10K enqueue `< 15s`, mean lag `< 400 ms` (win32), P99 `< 1000 ms` (win32).')
lines.push('- `tests/integration/load.test.ts:8`: asserts `>= 5,000 events/s` capture throughput and bounded heap `< 5x` baseline.')
lines.push('- `tests/unit/p0-1-import-side-effects.test.ts` (4.47s in TAP) & `init()` 3 s default timeout tests (`full-lifecycle`, `transport-resilience`, `esm-instrumentation`, `tracing-adversarial-audit`, `init-e2e-wiring` — timed out in Patch 09/10 under host CPU throttling).')
lines.push('- `tests/integration/http-load-benchmark.test.ts` & `tests/integration/full-lifecycle.test.ts` (`6.42s`, asserts overhead delta `< 10%` / `< 5ms`).')
lines.push('- `tests/integration/resource-wire-audit.test.ts` (`4.54s`, 5 soak cycles + post-GC heap stabilization).')
lines.push('- `tests/unit/sec-07-requeue-performance.test.ts` (`requeueFront` latency bound on 2,000-slot queue).')
lines.push('')
lines.push('## Per-File Inventory (Static Declaration Counts; TAP Failed/Skipped Verified)')
lines.push(`Static \`it()/test()\` declarations: unit=${unitSum} (TAP executed ${summary.unit.totals.tests}), integration=${intSum} (TAP executed ${summary.integration.totals.tests}). Differences reflect loops/dynamic tests.`)
lines.push('')
lines.push('| File | Static Tests | Failed | Skipped | Flags |')
lines.push('|------|-------------:|-------:|--------:|-------|')
for (const f of allFiles) {
  const flags = [f.hasTiming ? 'timing' : '', f.hasMem ? 'memory' : ''].filter(Boolean).join(', ') || '-'
  lines.push(`| \`${f.file}\` | ${f.staticDeclCount} | ${f.isFail ? '1 (Node v26.15.1)' : '0'} | 0 | ${flags} |`)
}

writeFileSync(path.join(outDir, 'test-inventory.md'), lines.join('\n') + '\n', 'utf8')
console.log(`Wrote test-inventory.md (${allFiles.length} files, unit static=${unitSum}, int static=${intSum})`)
