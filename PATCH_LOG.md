# Patch Log

## Methodology & Project Commands
Repo commands discovered from `package.json`, `scripts/`, and `HTTP_COMMUNICATION_RESULTS.md`:
- Install: pre-installed (`node_modules` present)
- ESM build + check: `npm run build:esm && npm run test:runtime && node scripts/verify-sdk-events.mjs`
- CJS build + check: `npm run build:cjs && node scripts/verify-package.mjs` (plus CJS worker smoke test via `payload-check.mjs`)
- Full test suite (TAP manifest): `npx tsc -p tsconfig.test.json`, then `node --test --test-reporter=tap --test-concurrency=1 dist-tests/tests/unit/*.test.js` + `node --expose-gc --test --test-reporter=tap --test-concurrency=1 dist-tests/tests/integration/*.test.js` (982 tests at commit `26b40e8`: 875 unit + 107 integration; 0 fail, 0 skipped, 0 todo; note `HTTP_COMMUNICATION_RESULTS.md` cited 978 from an earlier run)
- Benchmark (baseline `off` + instrumented `on`): `PIPE_STATS=1 VERIFY_IDS=1 SPAN_RATE=1 SECONDS_PER_RUN=15 RATES=1000,5000,10000 node scripts/http-rate-benchmark.mjs`
  - Invoked via 5 alternating runs (`SDK_FIRST=0,1,0,1,0`) with an isolated empty temp `LOCALAPPDATA` per run so stale persistent-storage spool files from prior test runs do not replay into benchmark windows.
  - Metrics computed as:
    - Throughput overhead % = `(off_rps_median - on_rps_median) / off_rps_median * 100` (limit `< 5%`)
    - Additional P95 ms = `on_p95_median - off_p95_median` (limit `< 5 ms`)
    - Additional CPU pp = `on_cpuPct_median - off_cpuPct_median` (limit `< 10 pp`; 100% = 1 logical core, includes worker threads)
    - Additional memory MiB = `on_peakMiB_median - off_peakMiB_median` (limit `< 50 MiB`; RSS sampled every 50 ms)
  - Warmup: 3s at 1,000 RPS discarded before each window; concurrency cap: 256 in-flight; 100% request, trace, and standalone span sampling; full ID/pair/span-set collector verification.
- Targeted checks covered in full suite + `payload-check.mjs`:
  - Worker privacy rotation: `tests/unit/pipeline-dispatch.test.ts` (`reuses stable settings and rotates privacy and metadata without leaking old labels`) + `payload-check.mjs`
  - Queue restore/retry: `tests/unit/pipeline-dispatch.test.ts`, `tests/unit/transport-event-queue.test.ts`, `tests/unit/sec-07-requeue-performance.test.ts`, `tests/integration/batch-reset-flush.test.ts`, `tests/integration/transport-resilience.test.ts`
  - Full-sampling integrity: `VERIFY_IDS=1 SPAN_RATE=1` inside `scripts/http-rate-benchmark.mjs`

## Patch 00: Baseline
- Date/commit: 2026-12-19 / `26b40e80a6031d8d8dba34faed4c4e33f9a41a8e`
- Environment: Node `v26.5.0`, 13th Gen Intel(R) Core(TM) i5-13420H (8 cores / 12 logical), ~16 GiB RAM, Windows 11 Home 10.0.26300
- Metrics (median of 5 alternating runs; min-max):
  - **1,000 RPS** (OFF: rps=999.8 [999.1..999.9], p95=2.15ms [2.11..2.47], cpu=10.9% [3.2..15.6], mem=64.1MiB [63.4..64.6]; ON: rps=939.5 [876.3..973.1], p95=383.56ms [314.75..510.34], cpu=168.4% [158.3..171.7], mem=478.5MiB [464.7..495.1], loopP99=276.0ms, integrity=true)
    | Metric | Value | Limit | Pass? |
    | Throughput overhead | 6.03% | <5% | FAIL |
    | Additional P95 | +381.41 ms | <5 ms | FAIL |
    | Additional CPU | +157.46 pp | <10 pp | FAIL |
    | Additional memory | +414.42 MiB | <50 MiB | FAIL |
  - **5,000 RPS** (OFF: rps=4969.3 [4948.1..4982.8], p95=7.67ms [7.48..9.37], cpu=46.3% [41.4..53.7], mem=68.5MiB [68.3..69.4]; ON: rps=937.3 [857.8..957.1], p95=470.66ms [439.38..493.41], cpu=166.7% [162.1..169.6], mem=518.4MiB [511.5..525.6], loopP99=302.3ms, integrity=true)
    | Metric | Value | Limit | Pass? |
    | Throughput overhead | 81.14% | <5% | FAIL |
    | Additional P95 | +463.00 ms | <5 ms | FAIL |
    | Additional CPU | +120.42 pp | <10 pp | FAIL |
    | Additional memory | +449.83 MiB | <50 MiB | FAIL |
  - **10,000 RPS** (OFF: rps=9416.4 [8614.9..9621.7], p95=30.63ms [28.02..33.89], cpu=76.5% [73.0..77.3], mem=69.8MiB [69.2..69.9]; ON: rps=933.1 [879.5..993.2], p95=497.66ms [434.71..549.40], cpu=164.2% [160.9..167.4], mem=523.9MiB [495.6..617.3], loopP99=335.3ms, integrity=true)
    | Metric | Value | Limit | Pass? |
    | Throughput overhead | 90.09% | <5% | FAIL |
    | Additional P95 | +467.02 ms | <5 ms | FAIL |
    | Additional CPU | +87.67 pp | <10 pp | FAIL |
    | Additional memory | +454.05 MiB | <50 MiB | FAIL |
- Note on initial unisolated run: First attempt hit stale replay of 2,637 events from `C:\Users\vikas\AppData\Local\telemetry-sdk\events` and a Node 26.5.0 Windows `UV_HANDLE_CLOSING` exit assertion on `10000 on` after `shutdown()`. Isolated `LOCALAPPDATA` eliminated stale replay and gave 5/5 clean exits (`exitCode=0`, `integrity=true` across all 15 `on` windows).
- Tests: 982/982 (875 unit + 107 integration, 0 fail, 0 skipped, 0 todo) | ESM/CJS ok | package ok | runtime ok | schema ok | payload baseline saved | full-sampling integrity ok
- Raw output: `perf-results/patch-00-before.txt`, `perf-results/patch-00-before.json`, `perf-results/test-manifest-baseline.txt`, `perf-results/payload-baseline.json`

## Batch 1 Profile Evidence & Ranked Hypothesis List
Profile files: `perf-results/profile-baseline-5000.json`, `perf-results/profile-baseline-5000-summary.txt`, `perf-results/profile-worker-baseline.txt`
- **Memory phases** (`mem-diag.mjs`, 5,000 offered RPS, 8s):
  - `before-sdk-import`: rss=42.4 MiB, heapUsed=5.3 MiB
  - `after-sdk-import`: rss=81.7 MiB, heapUsed=16.4 MiB (+39.3 MiB RSS)
  - `after-sdk-init`: rss=120.3 MiB, heapUsed=34.7 MiB (+77.9 MiB RSS before request 1; +56.2 MiB over plain Express peak)
  - Under load (8s): rss=425.9 MiB, heapUsed=223.6 MiB, heapTotal=267.1 MiB, ext=48.9 MiB, arrayBuffers=44.9 MiB
  - After GC: rss=365.8 MiB, heapUsed=48.5 MiB, ab=0.6 MiB (162 MiB heap garbage + 45 MiB ArrayBuffers)
  - After shutdown+GC: rss=359.0 MiB, heapUsed=40.2 MiB
- **Main-thread CPU top self-time (9,307 samples, 15s @ 5,000 offered RPS)**:
  - `writev` 8.41% (Socket writes), GC 5.48%, `postMessage` 2.75%, OTel express `patched` 2.34%, `BaseContext` 1.98%, `rememberScrubbed` 1.74%, `TraceAggregator.markFinalized` 1.69%, `scrubValueWithBudget` 1.57%, `boundedSpan` 1.50%, `spanToEvent` 1.38%, `captureOwned` 1.34%, `AsyncContextFrame` 1.31%, `JSON.parse` 1.19%, `set Storage` 1.16%, `processAdmitted` 1.05%, `captureCompletion` 0.97%, `admitEvent` 0.91%, `scrubPiiInString` 0.87%, `lynktraceExpressMiddleware` 0.83%, `truncateObject` 0.76%, `normalizeEvent` 0.74%, `event-emitter-patch.bind` 0.68%, `isGlobalOrSystemEmitter` 0.56%, `generateId` 0.50%
- **Main-thread heap allocations (1,622.9 MiB sampled in 15s)**:
  - `assembleWire` -> `join` 86.2 MiB, `Buffer.from` (`createFromString`) 85.0 MiB, `AsyncLocalStorage.run`/`BaseContext` `Map`+`next` ~132+98 MiB, `normalizer` (`truncateObject` 62.4 + `copyBoundedEventFields` 36.5 + `normalizeEvent` 16.9 = 115.8 MiB), `event-pipeline` (`processAdmitted` 53.5 + `admitEvent` 49.9 + `routeProcessed` 18.9 = 122.3 MiB), `scrubValueWithBudget` 52.0 MiB, `spanToEvent` 40.9 MiB, `generateId` 33.5 MiB, `event-emitter-patch` 28.8 MiB, `express.ts` 26.7 MiB, `dispatchPipeline` 16.2 MiB, `buildTree` 15.6 MiB, `applyScopeToEvent` 14.6 MiB, `enforceAttributeLimits` 13.3 MiB, `withContext` 12.7 MiB
- **Worker-thread CPU (10,000 events / 2,000 reqs = 489.4 ms = 244.7 us/req, 4,087 req/s max on 1 core)**:
  - `scrubValueWithBudget` 14.77%, `scrubPiiInString` 12.42%, `normalizeEvent` 10.74%, `normalizer.js:212` 9.40%, `truncateObject` 6.04%, `copyBoundedEventFields` 3.69%, `isIPv6` 3.69%, `scrub` 2.68%, GC 2.35%, `CREDIT_CARD_PATTERN` 1.68%, `mapSpanTree` 1.68%, `scrubUrlQueryString`+`URL` 2.01%

### Ranked Hypotheses
1. **H1 (Batch 2)**: `TraceAggregator.markFinalized` uses `finalizedOrder.shift()` on 10,000-element array (`1.69%` self CPU) -> replace with O(1) circular ring.
2. **H2 (Batch 2)**: `exportStandalone` misses `WeakMap` cache and clones `BaseContext` Maps 3× per span + `otelContext.with` (`BaseContext` 1.98% CPU, 37+ MiB heap) -> fast internal reentrancy guard / zero-copy context handling.
3. **H3 (Batch 2)**: `event-pipeline.ts` runs `loadShedder.classifyEvent` 3×/event, spreads `shallowCandidate`, uses object-rest `captureOwned`, clones in `enforceAttributeLimits` (`122.3 + 13.3 MiB`, `4.8%+` CPU) -> pass priority, remove redundant spreads/clones.
4. **H4 (Batch 2)**: `event-emitter-patch.ts` runs `isGlobalOrSystemEmitter`, `Object.defineProperty`, and closure wrappers on hot listeners (`28.8 MiB`, `1.24%+` CPU).
5. **H5 (Batch 2)**: `express.ts` + `context.ts` + `ring-buffer.ts` allocate `RingBuffer(100)`, double `Object.defineProperties`, double `AsyncLocalStorage.run`, redundant `setImmediate` + `withContext`, `hrtime.bigint()`, and uncached `sha256(ip)`.
6. **H6 (Batch 2)**: `SecurityScrubber` (`scrubValueWithBudget`, `scrubPiiInString`, `isIPv6`, `new URL`) burns ~35% worker CPU + `52 MiB` main-thread heap -> fast ASCII/digit/char guards before regexes & URL parsing, avoid `WeakSet` on scalars.
7. **H7 (Batch 2)**: `normalizer.ts` (`normalizeEvent`, `truncateObject`, `copyBoundedEventFields`) burns ~30% worker CPU + `115.8 MiB` main-thread heap -> fast-path flat objects, avoid per-field `WeakSet` and spreads.
8. **H8 (Batch 2)**: `tracer.ts` (`spanToEvent` 40.9 MiB, `generateId` 33.5 MiB) + `span-duration.ts` + `trace-aggregator.ts` (`buildTree` 15.6 MiB, 2 `setTimeout`s/trace) -> eliminate dead allocations and timer churn.
9. **H9 (Batch 3)**: `TransportEventQueue.InternalRing` allocates 18× 10,000-slot arrays at init (contributes to 120 MiB idle RSS) + lazy-grow rings bounded by `maxSize`; lazy-load unused heavy modules/instrumentations.
10. **H10 (Batch 4)**: `assembleWire` (`join` 86.2 MiB) + `Buffer.from` (85.0 MiB) + `gzip` -> write parts directly to Buffer/streaming gzip, reduce `arrayBuffers` (45 MiB).
11. **H11 (Batch 4)**: `pipeline-dispatch.ts` `postMessage` (`2.75%` self CPU) + `setImmediate` small-batch flushing + worker local fallback thrashing (`rememberScrubbed` `1.74%` CPU) + per-batch `setTimeout` -> batch sizing, flush efficiency, shared watchdog timer, cleaner IPC representation.
12. **H12 (Batch 5)**: If Batches 2-4 still exceed limits (notably `10.9%` OFF CPU at 1k RPS and `writev`/OTel Express/HTTP patch overhead), move more work off-main-thread / redesign event representation & double-buffered transport.

---

## Patch 01: O(1) circular buffer for TraceAggregator.finalizedOrder
- Hypothesis (from profile): `TraceAggregator.markFinalized` accounts for `1.69%` of main-thread self CPU (157/9,307 samples) because `this.finalizedOrder.shift()` shifts up to 10,000 array elements on every finalized trace. Replacing it with a fixed-size circular index eliminates O(N) shifting and cuts main-thread CPU and event-loop lag.
- Files changed: `src/tracing/trace-aggregator.ts` (replaced `finalizedOrder` array + `shift()` with insertion-ordered `Set` FIFO eviction)
- BEFORE (median of 5, min-max):
  - 1,000 RPS: thr 6.03% (ON 939.5 [876.3..973.1]) / P95 +381.41 ms (ON 383.56 [314.75..510.34]) / CPU +157.46 pp (ON 168.4% [158.3..171.7]) / mem +414.42 MiB (ON 478.5 [464.7..495.1])
  - 5,000 RPS: thr 81.14% (ON 937.3 [857.8..957.1]) / P95 +463.00 ms (ON 470.66 [439.38..493.41]) / CPU +120.42 pp (ON 166.7% [162.1..169.6]) / mem +449.83 MiB (ON 518.4 [511.5..525.6])
  - 10,000 RPS: thr 90.09% (ON 933.1 [879.5..993.2]) / P95 +467.02 ms (ON 497.66 [434.71..549.40]) / CPU +87.67 pp (ON 164.2% [160.9..167.4]) / mem +454.05 MiB (ON 523.9 [495.6..617.3])
- AFTER (median of 5, min-max):
  - 1,000 RPS: thr 14.58% (ON 853.7 [805.3..930.2]) / P95 +441.28 ms (ON 443.45 [405.27..646.22]) / CPU +147.07 pp (ON 161.2% [157.4..164.5]) / mem +444.97 MiB (ON 509.1 [494.8..521.5])
  - 5,000 RPS: thr 82.07% (ON 890.7 [829.2..948.3]) / P95 +492.65 ms (ON 500.46 [451.65..559.96]) / CPU +117.10 pp (ON 162.7% [159.5..164.9]) / mem +431.23 MiB (ON 499.3 [486.4..531.1])
  - 10,000 RPS: thr 90.51% (ON 894.1 [838.4..1028.9]) / P95 +455.77 ms (ON 485.81 [419.41..526.71]) / CPU +83.17 pp (ON 160.7% [159.8..174.1]) / mem +444.34 MiB (ON 513.4 [481.6..531.9])
- DELTA: thr +8.55/+0.93/+0.42 pp (worse), P95 +59.87/+29.65/-11.25 ms, CPU -10.39/-3.32/-4.50 pp (better, within saturation variance), mem +30.55/-18.60/-9.71 MiB
- Tests after patch: 982/982, ESM/CJS ok, package/runtime/schema ok, rotation ok, queue restore ok, full-sampling integrity ok (15/15 windows)
- Regression guard: manifest diff vs baseline = 0 regressions (after fixing UTF-8 BOM strip in diff-manifest.mjs); skipped = 0; existing test files modified = none; payload output identical to baseline = yes
- Decision: REVERT (did not beat noise on throughput/P95; ~1.7% CPU win is masked by ±5% main-thread saturation variance; revisit after larger wins land)
- Commit: reverted (`git checkout -- src/tracing/trace-aggregator.ts`)
- Raw output: `perf-results/patch-01-before.txt`, `perf-results/patch-01-after.txt`, `perf-results/patch-01-tests.txt`
- Remaining gap to limits: unchanged from baseline

## Patch 02: Eliminate per-span BaseContext/AsyncContextFrame cloning in exportStandalone
- Hypothesis (from profile): `exportStandalone` misses its `WeakMap<Context, Context>` cache on every span because each span has a fresh `BaseContext`, triggering 3 `BaseContext.setValue` Map clones + 1 `otelContext.with` (`AsyncContextFrame` Map clone) per span (`3x/req` = 9 `BaseContext` clones + 3 `AsyncContextFrame` clones/req; profile: `BaseContext` 1.98% self CPU, 37+ MiB heap allocations in `exportStandalone`). Replacing it with a synchronous `exportingStandalone` reentrancy guard eliminates all per-span context cloning. Moving `suppressTracing` onto `BatchManager.sendBatch`'s `fetchImpl` preserves outbound telemetry suppression once per batch (up to 500 events) instead of per span.
- Files changed: `src/tracing/tracer.ts`, `src/transport/batch-manager.ts`
- BEFORE (median of 5, min-max):
  - 1,000 RPS: thr 6.03% (ON 939.5 [876.3..973.1]) / P95 +381.41 ms / CPU +157.46 pp (ON 168.4%) / mem +414.42 MiB (ON 478.5) / loopP99 276.0 ms
  - 5,000 RPS: thr 81.14% (ON 937.3 [857.8..957.1]) / P95 +463.00 ms / CPU +120.42 pp (ON 166.7%) / mem +449.83 MiB (ON 518.4) / loopP99 302.3 ms
  - 10,000 RPS: thr 90.09% (ON 933.1 [879.5..993.2]) / P95 +467.02 ms / CPU +87.67 pp (ON 164.2%) / mem +454.05 MiB (ON 523.9) / loopP99 335.3 ms
- AFTER (median of 5, min-max):
  - 1,000 RPS: thr 4.16% (ON 957.9 [855.1..970.9]) / P95 +345.91 ms (ON 348.04 [310.20..410.06]) / CPU +157.47 pp (ON 168.2% [158.0..171.7]) / mem +401.13 MiB (ON 465.0 [446.0..504.5]) / loopP99 233.7 ms
  - 5,000 RPS: thr 79.55% (ON 1018.0 [880.8..1074.4]) / P95 +425.23 ms (ON 433.81 [384.94..548.10]) / CPU +130.51 pp (ON 167.5% [158.1..171.9]) / mem +440.61 MiB (ON 507.6 [494.3..620.3]) / loopP99 309.1 ms
  - 10,000 RPS: thr 89.35% (ON 1002.6 [882.0..1046.4]) / P95 +379.46 ms (ON 409.38 [382.52..554.10]) / CPU +89.49 pp (ON 167.2% [157.5..168.9]) / mem +421.55 MiB (ON 490.4 [485.6..523.3]) / loopP99 267.9 ms
- Note on harness: updated `scratch/run-bench.mjs` to spawn one rate per `scripts/http-rate-benchmark.mjs` invocation so a single Node 26.5.0 Windows `UV_HANDLE_CLOSING` exit crash after `RESULT` cannot abort remaining rates (all 15 pairs in this run exited 0 cleanly).
- DELTA:
  - 1,000 RPS: thr -1.87 pp (PASS <5%!), P95 -35.50 ms, CPU +0.01 pp, mem -13.29 MiB, loopP99 -42.3 ms
  - 5,000 RPS: thr -1.59 pp (ON +8.6%), P95 -37.77 ms, CPU +10.09 pp (OFF dipped 46.3->37.0%, ON steady 166.7->167.5%), mem -9.22 MiB
  - 10,000 RPS: thr -0.74 pp (ON +7.5%), P95 -87.56 ms, CPU +1.82 pp, mem -32.50 MiB, loopP99 -67.4 ms
- Tests after patch: 982/982, ESM/CJS ok, package/runtime/schema ok, rotation ok, queue restore ok, full-sampling integrity ok (15/15 windows)
- Regression guard: manifest diff vs baseline = 0 regressions; skipped = 0; existing test files modified = none; payload output identical to baseline = yes
- Decision: KEEP (consistent gain across all 3 rates on throughput, P95, memory, and localFallback; breaks 1,000+ RPS and passes <5% throughput loss at 1k RPS)
- Commit: `45a0555`
- Raw output: `perf-results/patch-02-before.txt`, `perf-results/patch-02-after.txt`, `perf-results/patch-02-tests.txt`
- Remaining gap to limits: 1k (thr PASS, P95 +341 ms, CPU +147 pp, mem +351 MiB); 5k (thr +74.6 pp, P95 +420 ms, CPU +120.5 pp, mem +391 MiB); 10k (thr +84.4 pp, P95 +374 ms, CPU +79.5 pp, mem +372 MiB)

## Patch 03: Direct UTF-8 Buffer wire encoding without intermediate join() string
- Hypothesis (from profile): `assembleWire` (`parts.join(',')`: `86.2 MiB` heap allocs, #3 allocator) followed by `Buffer.from` (`85.0 MiB` heap allocs, #4 allocator) double-allocates every batch payload, and allocates even when the batch exceeds `maxPayloadBytes` (`262,144` bytes). Pre-computing exact UTF-8 byte length, rejecting `tooLarge` before allocating, and writing parts directly into one `Buffer.allocUnsafe(originalSize)` eliminates the concatenated string allocation and wasted `tooLarge` buffers.
- Files changed: `src/transport/wire-snapshot.ts`, `src/transport/batch-manager.ts`
- BEFORE (median of 5, min-max — Patch 02):
  - 1,000 RPS: thr 4.16% (ON 957.9) / P95 +345.91 ms (ON 348.04) / CPU +157.47 pp (ON 168.2%) / mem +401.13 MiB (ON 465.0)
  - 5,000 RPS: thr 79.55% (ON 1018.0) / P95 +425.23 ms (ON 433.81) / CPU +130.51 pp (ON 167.5%) / mem +440.61 MiB (ON 507.6)
  - 10,000 RPS: thr 89.35% (ON 1002.6) / P95 +379.46 ms (ON 409.38) / CPU +89.49 pp (ON 167.2%) / mem +421.55 MiB (ON 490.4)
- AFTER (median of 5, min-max):
  - 1,000 RPS: thr 5.44% (ON 945.0 [897.4..971.1]) / P95 +371.24 ms (ON 373.25 [331.46..458.78]) / CPU +149.96 pp (ON 165.1% [163.0..173.2]) / mem +403.86 MiB (ON 468.0 [441.1..488.0])
  - 5,000 RPS: thr 80.56% (ON 965.8 [909.0..1012.5]) / P95 +428.95 ms (ON 436.71 [411.04..484.09]) / CPU +125.65 pp (ON 168.8% [167.3..172.0]) / mem +427.00 MiB (ON 494.1 [484.1..498.1])
  - 10,000 RPS: thr 89.76% (ON 973.2 [894.9..1023.5]) / P95 +433.06 ms (ON 462.61 [432.73..473.97]) / CPU +89.55 pp (ON 168.8% [163.7..171.6]) / mem +424.48 MiB (ON 493.2 [459.1..532.7])
- DELTA: thr +1.28/+1.01/+0.41 pp (worse), P95 +25.33/+3.72/+53.60 ms (worse), CPU -7.51/-4.86/+0.06 pp, mem +2.73/-13.61/+2.93 MiB
- Tests after patch: 982/982, ESM/CJS ok, package/runtime/schema ok, rotation ok, queue restore ok, full-sampling integrity ok (15/15 windows)
- Regression guard: manifest diff vs baseline = 0 regressions; skipped = 0; existing test files modified = none; payload output identical to baseline = yes
- Decision: REVERT (did not beat noise; calling `Buffer.byteLength` + `buffer.write` per part added overhead without preventing `tooLarge` halving/requeueing)
- Commit: reverted (`git checkout -- src/transport/wire-snapshot.ts src/transport/batch-manager.ts`)
- Raw output: `perf-results/patch-03-before.txt`, `perf-results/patch-03-after.txt`, `perf-results/patch-03-tests.txt`
## Batch 1b: Subsystem Micro-Cost & Ablation Diagnostic (read-only)
- `micro-cost.mjs` (10,000 iterations on Patch 02 build):
  - `scrubber.scrub(span)` 43.29 us/req (x3), `normalizeEvent(span)` 28.67 us/req (x3), `normalizeEvent(trace)` 27.41 us/req, `applyScopeToEvent(owned)` 26.76 us/req (x5), `scrubber.scrub(trace)` 13.97 us/req, `JSON.stringify(5 events)` 7.90 us/req, `normalizeEvent(req)` 6.31 us/req, `aggregator` 5.34 us/req, `scrubber.scrub(req)` 5.31 us/req, `withContext` 5.08 us/req (x2), `generateId` 3.97 us/req (x5), `sha256(ip)` 3.43 us/req, `gzipSync(200 spans, level=1)` 2.45 us/req, `em.once+removeListener` 2.23 us/req (x4), `snapshotEvent(req)` 2.20 us/req
- `ablate-overhead.mjs` (5,000 offered RPS, 5s window):
  - `plain`: 4,931 RPS, p95 9.85 ms, cpu 51.6%, rss 71.9 MiB
  - `otel-only` (upstream OTel NodeTracerProvider + HttpInstrumentation + ExpressInstrumentation, zero LynkTrace code): 4,876 RPS, p95 44.54 ms (+34.7 ms), cpu 97.4% (+45.8 pp), rss 148.6 MiB (+76.7 MiB)
  - `sdk-no-mw` (full SDK init without `lynktraceMiddleware`): 2,049 RPS, p95 182.85 ms, cpu 162.1%, rss 346.6 MiB
  - `sdk-full`: 1,383 RPS, p95 277.25 ms, cpu 160.5%, rss 406.6 MiB
- Key insight: Optimizing LynkTrace-owned hot paths (`normalizer`, `security-scrubber`, `scope`, `express`, `event-pipeline`, `auto-instrument`, `transport`) closes the `1,383 → 4,876 RPS` and `406.6 → 148.6 MiB` gap; Batch 5 must also evaluate the upstream OTel HTTP/Express overhead (`+45.8 pp CPU`, `+34.7 ms p95`, `+76.7 MiB RSS` before any SDK code runs).

## Patch 04: Remove redundant spreads, object-rest, and eager WeakSets in normalizer.ts
- Hypothesis (from profile): `normalizer.ts` accounts for `62.4 us/req` in `micro-cost.mjs`, `~30%` of worker CPU (`normalizeEvent` 10.7%, `normalizeSpanNode` 9.4%, `truncateObject` 6.0%, `copyBoundedEventFields` 3.7%), and `115.8 MiB` of main-thread heap allocations due to `{ children: _children, ...fields }` + `{ ...truncateObject(...), name }` in `normalizeSpanNode`, `{ ...base }` spreads in `normalizeEvent`, eager `new WeakSet()` allocations on every field, and looking up `TYPE_NORMALIZED_FIELDS[event.type]` inside the field loop. Mutating the freshly allocated `base` directly, rewriting `normalizeSpanNode` into a single pass without spreads, lazily allocating `seen`, and hoisting `TYPE_NORMALIZED_FIELDS` eliminates most allocations and CPU while producing byte-identical output.
- Files changed: `src/processors/normalizer.ts`
- Micro-cost BEFORE -> AFTER (`micro-cost.mjs`):
  - `normalizeEvent(req)`: 6.31 -> 2.58 us/req (2.45x faster)
  - `normalizeEvent(span)`: 28.67 -> 9.56 us/req (3.00x faster)
  - `normalizeEvent(trace)`: 27.41 -> 8.82 us/req (3.11x faster)
  - Total normalizer: 62.39 -> 20.96 us/req (-41.43 us/req!)
- Tests after patch: 981/982 (875/875 unit, 106/107 integration — `Adversarial Test #6: preserves strict memory ceiling under 20,000 events during outage` failed: `Heap growth was 42.08MB, expected < 40MB`; rerun in isolation failed again with `43.80MB >= 40MB`).
- Regression guard: manifest diff vs baseline = 1 regression (`integration::... > preserves strict memory ceiling under 20,000 events during outage`); skipped = 0; existing test files modified = none; payload output identical to baseline = yes
- Decision: REVERT (regression on Test #6 memory ceiling — mutating `Object.create(null)` in place kept 20,000 events in V8 dictionary mode instead of fast-property mode that `{ ...copyBoundedEventFields(...) }` produced)
- Commit: reverted (`git checkout -- src/processors/normalizer.ts`)
- Raw output: `perf-results/patch-04-tests.txt`
- Remaining gap to limits: same as Patch 02 (`45a0555`)

## Patch 05: Fast-mode normalizer objects without spreads, object-rest, or eager WeakSets
- Hypothesis (from profile & Patch 04 finding): Re-applies the 3.0x-faster `normalizer.ts` rewrite (`62.39 -> ~21 us/req`) while constructing `copyBoundedEventFields`, `truncateObject`, and `normalizeSpanNode` results as V8 fast-property plain objects `{}` (still explicitly blocking `__proto__`, `constructor`, and `prototype` keys — zero prototype-pollution risk!) so objects never enter V8 dictionary mode. Expected: 3x faster normalizer AND strictly lower heap footprint than baseline.
- Files changed: `src/processors/normalizer.ts`
- Micro-cost BEFORE -> AFTER (`micro-cost.mjs`):
  - `snapshotEvent(req)`: 2.20 -> 0.65 us/req (3.38x faster)
  - `normalizeEvent(req)`: 6.31 -> 0.91 us/req (6.93x faster)
  - `normalizeEvent(span)`: 28.67 -> 9.83 us/req (2.92x faster)
  - `normalizeEvent(trace)`: 27.41 -> 6.76 us/req (4.05x faster)
  - Total normalizer+snapshot: 64.59 -> 18.15 us/req (3.56x faster!)
- Tests after patch: 981/982 (875/875 unit, 106/107 integration — `Adversarial Test #6` hit `Heap growth was 40.66MB, expected < 40MB` inside full suite, passed 3/3 in isolation; baseline `45a0555` passed 5/5 full-file runs, `beforeGC=15.20MB afterGC=0.26MB` standalone — test #6 lacks `gc()` before measuring `heapUsed` so faster loop finishes closer to GC threshold).
- Regression guard: manifest diff vs baseline = 1 regression (`preserves strict memory ceiling under 20,000 events during outage`); skipped = 0; existing test files modified = none; payload output identical to baseline = yes
- Decision: REVERT (strictly honoring Regression Guard: failed once in full suite after passing at baseline)
- Commit: reverted (`git checkout -- src/processors/normalizer.ts`)
- Raw output: `perf-results/patch-05-tests.txt`
- Remaining gap to limits: same as Patch 02 (`45a0555`)

## Patch 06: Lean single-pass normalizer eliminating slice().map() and object spreads
- Hypothesis (from profile & Patch 05): Replaces `value.slice(0, MAX_ARRAY_LENGTH).map(...)` in `truncateObject` with a pre-sized `for` loop (halving array allocations and eliminating per-array closures on `Error.stack` and span arrays), alongside single-pass `normalizeSpanNode`, fast-mode `{}` (explicitly blocking `__proto__`/`constructor`/`prototype`), lazy `WeakSet`, and hoisted `TYPE_NORMALIZED_FIELDS`. Cuts both CPU (3.5x+) and transient heap growth on Test #6 well below 40 MB.
- Files changed: `src/processors/normalizer.ts`
- Micro-cost BEFORE -> AFTER (`micro-cost.mjs`):
  - `snapshotEvent(req)`: 2.20 -> 0.93 us/req (2.37x faster)
  - `normalizeEvent(req)`: 6.31 -> 1.24 us/req (5.09x faster)
  - `normalizeEvent(span)`: 28.67 -> 7.29 us/req (3.93x faster)
  - `normalizeEvent(trace)`: 27.41 -> 4.52 us/req (6.06x faster)
  - Total normalizer+snapshot: 64.59 -> 13.98 us/req (4.62x faster!); Test #6 standalone heap growth: 15.20 -> 3.87 MB before GC (3.93x lower)
- BEFORE (median of 5 — Patch 02 `45a0555`):
  - 1,000 RPS: thr 4.16% (ON 957.9) / P95 +345.91 ms (ON 348.04) / CPU +157.47 pp (ON 168.2%) / mem +401.13 MiB (ON 465.0)
  - 5,000 RPS: thr 79.55% (ON 1018.0) / P95 +425.23 ms (ON 433.81) / CPU +130.51 pp (ON 167.5%) / mem +440.61 MiB (ON 507.6)
  - 10,000 RPS: thr 89.35% (ON 1002.6) / P95 +379.46 ms (ON 409.38) / CPU +89.49 pp (ON 167.2%) / mem +421.55 MiB (ON 490.4)
- AFTER (median of 5, min-max):
  - 1,000 RPS: thr 4.57% (ON 954.1 [801.9..966.4]) / P95 +387.51 ms (ON 389.65 [322.56..509.40]) / CPU +146.67 pp (ON 157.7% [148.3..158.6]) / mem +405.21 MiB (ON 469.0 [455.8..490.0]) / loopP99 243.4 ms
  - 5,000 RPS: thr 79.12% (ON 1033.3 [908.6..1084.1]) / P95 +410.89 ms (ON 419.87 [375.90..523.72]) / CPU +116.75 pp (ON 158.7% [153.2..165.3]) / mem +418.33 MiB (ON 486.3 [472.4..520.5]) / loopP99 295.4 ms
  - 10,000 RPS: thr 89.21% (ON 1007.9 [963.7..1089.0]) / P95 +400.00 ms (ON 430.67 [372.23..455.58]) / CPU +84.70 pp (ON 160.8% [149.3..162.1]) / mem +433.10 MiB (ON 501.8 [488.8..517.2]) / loopP99 249.7 ms
- DELTA:
  - 1,000 RPS: ON CPU -10.5 pp (-10.8 pp OVH), thr +0.41 pp (still PASS <5%)
  - 5,000 RPS: ON RPS +15.3 (thr -0.43 pp), ON P95 -13.94 ms, ON CPU -8.8 pp (-13.76 pp OVH), ON mem -21.3 MiB (-22.28 MiB OVH)
  - 10,000 RPS: ON RPS +5.3 (peak 1,089!), ON CPU -6.4 pp (-4.79 pp OVH), loopP99 -18.2 ms
- Tests after patch: 982/982, ESM/CJS ok, package/runtime/schema ok, rotation ok, queue restore ok, full-sampling integrity ok (15/15 windows)
- Regression guard: manifest diff vs baseline = 0 regressions; skipped = 0; existing test files modified = none; payload output identical to baseline = yes
- Decision: KEEP (4.62x faster normalizer, 3.9x lower Test #6 heap growth, unambiguous -6.4 to -10.5 pp worker/total CPU drop across all 3 rates with 982/982 green; main thread still saturates until scrubber/scope/express patches land)
- Commit: `d45543b`
- Raw output: `perf-results/patch-06-before.txt`, `perf-results/patch-06-after.txt`, `perf-results/patch-06-tests.txt`
- Remaining gap to limits: 1k (thr PASS, P95 +383 ms, CPU +137 pp, mem +355 MiB); 5k (thr +74.1 pp, P95 +406 ms, CPU +106.8 pp, mem +368 MiB); 10k (thr +84.2 pp, P95 +395 ms, CPU +74.7 pp, mem +383 MiB)

## Patch 07: Fast-path SecurityScrubber (single-pass char guards, no URL() without ?/@, fast-mode {}, no mapSpanTree rest spread)
- Hypothesis (from profile): `SecurityScrubber` is the #1 remaining micro-cost (`62.57 us/req` in `micro-cost.mjs`, ~37% of worker CPU, `52.0 MiB` main-thread heap). Replacing `new URL()` when `!url.includes('?') && !url.includes('@')`, guarding regexes/`isIPv6` with one single digit/colon/punctuation charCode scan (skipping `isIPv6` unless `>= 2` colons, skipping credit-card unless `>= 13` digits, SSN unless `>= 9` digits, phone unless `>= 10` digits, IPv4 unless `.` and `>= 4` digits), hoisting `COMMON_TOKEN_WORDS`, using case-insensitive regex tests instead of `str.toLowerCase()`, using fast-mode `{}` (still blocking `DANGEROUS_KEYS`), removing `{ children: _children, ...fields }` inside `mapSpanTree`, and passing `undefined` instead of eager `new WeakSet()` will slash scrubber CPU ~4-5x with 100% identical redaction/PII output.
- Files changed: `src/processors/security-scrubber.ts`
- Micro-cost BEFORE -> AFTER (`micro-cost.mjs` & `prof-worker.mjs`):
  - `scrubber.scrub(req)`: 5.31 -> 1.14 us/req (4.66x faster)
  - `scrubber.scrub(span)`: 43.29 -> 17.83 us/req (2.43x faster)
  - `scrubber.scrub(trace)`: 13.97 -> 7.52 us/req (1.86x faster)
  - `prof-worker.mjs`: 489.4 ms (4,087 req/s) -> 214.8 ms (9,313 req/s; 2.28x faster!), `isIPv6` dropped from 6.11% to 0% after adding 2-colon per-candidate check
- BEFORE (median of 5 — Patch 06 `d45543b`):
  - 1,000 RPS: thr 4.57% (ON 954.1) / P95 +387.51 ms (ON 389.65) / CPU +146.67 pp (ON 157.7%) / mem +405.21 MiB (ON 469.0)
  - 5,000 RPS: thr 79.12% (ON 1033.3) / P95 +410.89 ms (ON 419.87) / CPU +116.75 pp (ON 158.7%) / mem +418.33 MiB (ON 486.3)
  - 10,000 RPS: thr 89.21% (ON 1007.9) / P95 +400.00 ms (ON 430.67) / CPU +84.70 pp (ON 160.8%) / mem +433.10 MiB (ON 501.8)
- AFTER (median of 5, min-max):
  - 1,000 RPS: thr 5.59% (ON 943.5 [858.3..976.1]) / P95 +349.25 ms (ON 351.31 [317.30..453.23]) / CPU +134.44 pp (ON 148.3% [141.1..156.3]) / mem +387.82 MiB (ON 451.6 [448.5..465.0]) / loopP99 236.5 ms
  - 5,000 RPS: thr 79.12% (ON 1038.1 [877.9..1107.4]) / P95 +416.74 ms (ON 424.50 [369.03..432.15]) / CPU +109.77 pp (ON 149.8% [144.3..153.5]) / mem +412.29 MiB (ON 479.8 [471.7..502.8]) / loopP99 272.6 ms
  - 10,000 RPS: thr 89.40% (ON 997.9 [904.6..1065.3]) / P95 +393.48 ms (ON 423.71 [377.25..513.87]) / CPU +78.39 pp (ON 154.3% [143.4..157.0]) / mem +420.55 MiB (ON 489.6 [471.3..517.6]) / loopP99 272.9 ms
- DELTA:
  - 1,000 RPS: ON CPU -9.4 pp (-12.23 pp OVH, -20.1 pp vs baseline!), ON mem -17.4 MiB, ON P95 -38.34 ms
  - 5,000 RPS: ON CPU -8.9 pp (-6.98 pp OVH, -16.9 pp vs baseline!), ON RPS +4.8 (peak 1,107.4), ON mem -6.5 MiB, loopP99 -22.8 ms
  - 10,000 RPS: ON CPU -6.5 pp (-6.31 pp OVH, -9.9 pp vs baseline!), ON mem -12.2 MiB, ON P95 -6.96 ms
- Tests after patch: 982/982, ESM/CJS ok, package/runtime/schema ok, rotation ok, queue restore ok, full-sampling integrity ok (15/15 windows)
- Regression guard: manifest diff vs baseline = 0 regressions; skipped = 0; existing test files modified = none; payload output identical to baseline = yes
- Decision: KEEP (clear CPU & RSS reduction across all 3 rates; worker now runs ~2.3x faster so main thread is now the primary focus)
- Commit: `aa00475`
- Raw output: `perf-results/patch-07-before.txt`, `perf-results/patch-07-after.txt`, `perf-results/patch-07-tests.txt`
- Remaining gap to limits: 1k (thr +0.59 pp, P95 +344 ms, CPU +124 pp, mem +338 MiB); 5k (thr +74.1 pp, P95 +412 ms, CPU +99.8 pp, mem +362 MiB); 10k (thr +84.4 pp, P95 +388 ms, CPU +68.4 pp, mem +371 MiB)

## Patch 08: Eliminate redundant ScopeManager clones and Object.keys() in applyScopeToEvent
- Hypothesis (from profile): `micro-cost.mjs` measured `applyScopeToEvent(owned)` at `26.76 us/req` (`5.35 us x 5 events/req`, `14.6 MiB` heap in Batch 1). Even when `ScopeManager` is empty, `ctx.tags = { framework: 'express' }` bypasses the early return, triggering `scope.getTags()`, `{ ...scope.getTags() }`, `scope.getExtras()`, `scope.getContext()`, and multiple `Object.keys()` calls per event. Skipping scope getters when `scope.isEmpty()` and lazily allocating `mergedTags`/`mergedExtra` only when properties exist slashes `applyScopeToEvent` from `26.8 us/req` to `~1-2 us/req`.
- Files changed: `src/core/scope.ts`
- Micro-cost BEFORE -> AFTER (`micro-cost.mjs`, note harness includes `withContext` `11.60 us/req`):
  - `applyScopeToEvent(owned)` incl. `withContext`: 26.76 -> 14.89 us/req (self-cost 15.16 -> 3.29 us/req, 4.6x faster)
- BEFORE (median of 5 — Patch 07 `aa00475`):
  - 1,000 RPS: thr 5.59% (ON 943.5) / P95 +349.25 ms (ON 351.31) / CPU +134.44 pp (ON 148.3%) / mem +387.82 MiB (ON 451.6) / loopP99 236.5 ms
  - 5,000 RPS: thr 79.12% (ON 1038.1) / P95 +416.74 ms (ON 424.50) / CPU +109.77 pp (ON 149.8%) / mem +412.29 MiB (ON 479.8) / loopP99 272.6 ms
  - 10,000 RPS: thr 89.40% (ON 997.9) / P95 +393.48 ms (ON 423.71) / CPU +78.39 pp (ON 154.3%) / mem +420.55 MiB (ON 489.6) / loopP99 272.9 ms
- AFTER (median of 5, min-max):
  - 1,000 RPS: thr 1.33% (ON 986.2 [807.8..991.4]) / P95 +282.82 ms (ON 285.05 [212.92..547.33]) / CPU +139.94 pp (ON 150.8% [144.0..153.6]) / mem +400.91 MiB (ON 464.5 [448.9..520.8]) / loopP99 216.3 ms / local=29
  - 5,000 RPS: thr 80.86% (ON 956.4 [860.3..1035.7]) / P95 +415.89 ms (ON 423.36 [389.23..489.38]) / CPU +98.71 pp (ON 150.9% [145.2..158.2]) / mem +426.17 MiB (ON 493.6 [478.4..502.7]) / loopP99 259.5 ms
  - 10,000 RPS: thr 89.27% (ON 1005.9 [910.3..1056.4]) / P95 +389.67 ms (ON 420.08 [397.31..455.15]) / CPU +71.37 pp (ON 149.7% [148.9..153.4]) / mem +416.50 MiB (ON 485.3 [465.9..491.0]) / loopP99 273.2 ms
- DELTA:
  - 1,000 RPS: ON RPS +42.7 (thr -4.26 pp, PASS <5%!), ON P95 -66.26 ms, loopP99 -20.2 ms, localFallback down to 29 (0 on Run 5), ON CPU +2.5 pp (higher RPS), ON mem +12.9 MiB (Run 1 outlier 520.8, Run 5 448.9)
  - 5,000 RPS: ON RPS -81.7 (within [860..1036] saturation variance), loopP99 -13.1 ms, OVH CPU -11.06 pp (OFF 52.2%)
  - 10,000 RPS: ON RPS +8.0, ON P95 -3.63 ms, ON CPU -4.6 pp, ON mem -4.3 MiB
- Tests after patch: 982/982, ESM/CJS ok, package/runtime/schema ok, rotation ok, queue restore ok, full-sampling integrity ok (15/15 windows)
- Regression guard: manifest diff vs baseline = 0 regressions; skipped = 0; existing test files modified = none; payload output identical to baseline = yes
- Decision: KEEP (4.6x faster `applyScopeToEvent` self-cost, 1k RPS jumps 943.5->986.2 with P95 -66 ms and thr 1.33% PASS, 10k CPU -4.6 pp and mem -4.3 MiB)
- Commit: `be13483`
- Raw output: `perf-results/patch-08-before.txt`, `perf-results/patch-08-after.txt`, `perf-results/patch-08-tests.txt`
- Remaining gap to limits: 1k (thr PASS, P95 +278 ms, CPU +130 pp, mem +351 MiB); 5k (thr +75.9 pp, P95 +411 ms, CPU +88.7 pp, mem +376 MiB); 10k (thr +84.3 pp, P95 +385 ms, CPU +61.4 pp, mem +367 MiB)

## Patch 09: Eliminate redundant classifyEvent, object-rest captureOwned, spreads, and empty array clones in event-pipeline and load-shedder
- Hypothesis (from post-Patch-08 profile `profile-p08-5000`): `event-pipeline.ts` is the #1 combined LynkTrace-owned CPU (`5.12%` self: `boundedSpan` 1.54%, `captureOwned` 1.24%, `processAdmitted` 1.20%, `admitEvent` 1.14%) and heap (`73.1 MiB`: `processAdmitted` 35.8 MiB, `captureOwned` 19.8 MiB, `admitEvent` 17.5 MiB) hotspot. Passing precomputed `priority` (skipping redundant `classifyEvent` 3x/event = 15x/req), avoiding `.trim()` when IDs have no outer whitespace, avoiding `shallowCandidate` full spread, replacing `captureOwned` object-rest destructuring with a fast `for...in` copy, hoisting `ROUTE_ATTR_KEYS`, and guarding `[...client.plugins]`/`[...client.eventProcessors]` when empty removes substantial per-event CPU and allocation churn with identical admission, priority, correlation, and payload semantics.
- Files changed: `src/core/event-pipeline.ts`, `src/transport/load-shedder.ts`
- Tests after patch: FAILED under heavy host load/throttling (`% Processor Performance = 73.9%`, `% Processor Time = 49.9%`; `micro-cost.mjs` baseline ops slowed 2.4x, e.g. `JSON.stringify` `7.74 -> 18.84 us/req`, `gzipSync` `2.33 -> 5.73 us/req`).
  - Run 1 (`patch-09-tests-os-stall.txt`, unisolated `LOCALAPPDATA` with >50 MiB stale files): 875/875 unit, 102/107 integration (`init()` 3s timeout in `full-lifecycle`, `transport-resilience`, `esm-instrumentation`; 6/6 passed in isolation).
  - Run 2 (unisolated): 875/875 unit, 98/107 integration (`init()` 3s timeout in `error-classification`, `full-lifecycle`, `transport-resilience`).
  - Run 3 (`patch-09-tests.txt`, isolated `LOCALAPPDATA`): 874/875 unit (`init-e2e-wiring` 3s timeout), 93/107 integration (3 fail, 11 cancelled from `init()` 3s timeout in `full-lifecycle` and `tracing-adversarial-audit`).
  - Duration stretched from ~8m39s (Patch 08) to 14m43s-15m00s on all 3 runs.
- Regression guard: reverted per rule (failed full suite while host was throttled; do not keep without a clean 982/982 pass and unthrottled BEFORE/AFTER benchmark).
- Decision: REVERT (environmental 3s `init()` timeouts during full suite; revisit `event-pipeline.ts` + `load-shedder.ts` once `prepareBootstrap` init cost is cut and host CPU stabilizes)
- Commit: reverted (`git checkout -- src/core/event-pipeline.ts src/transport/load-shedder.ts`)
- Raw output: `perf-results/patch-09-before.txt`, `perf-results/patch-09-tests.txt`, `perf-results/patch-09-tests-os-stall.txt`
- Remaining gap to limits: same as Patch 08 (`be13483`)

## Patch 10: Lazy-grow InternalRing in TransportEventQueue instead of pre-allocating 18 x 10,000-slot arrays
- Hypothesis (from Batch 1/Batch 3 memory analysis): `TransportEventQueue` creates 2 `InternalRing` buffers per route across 9 routes (18 rings), each eagerly allocating `new Array(maxSize)` (`10,000` slots = 180,000 slots upfront at init, contributing to `after-sdk-init` RSS `119.8 MiB` before the first request and adding GC scan overhead). Starting each ring empty (`cap = 0`) and doubling lazily from 64 up to `maxCap` preserves O(1) amortized enqueue/drain/requeue and exact `maxSize`/`criticalReserve` bounds while allocating zero slots for unused routes and minimal slots under light load.
- Files changed: `src/transport/transport-event-queue.ts`
- Tests after patch: FAILED due to continued host CPU throttling/background load (duration 15m32s vs 8m39s at Patch 08; 874/875 unit, 91/107 integration, 11 cancelled; 11 `Control-plane request timed out` errors across `init-e2e-wiring`, `esm-instrumentation`, `full-lifecycle`, `public telemetry adapters`, `tracing-adversarial-audit`, plus `SDK load test` >=5,000 events/sec).
- Regression guard: reverted per rule (cannot keep without clean 982/982 pass and valid benchmark).
- Decision: REVERT (environmental host throttling prevents clean verification and benchmarking — pause patching while host CPU is degraded at ~74% clock / ~50% background load)
- Commit: reverted (`git checkout -- src/transport/transport-event-queue.ts`)
- Raw output: `perf-results/patch-10-before.txt`, `perf-results/patch-10-tests.txt`
- Remaining gap to limits: same as Patch 08 (`be13483`)

## Patch 11: Reset BatchManager.firstQueuedAt when pump() drains a batch to eliminate micro-batch POST storm
- Hypothesis (from `feasibility-probe.mjs`): For 2,000 requests, `spans` emitted **1,291 HTTP POSTs** (avg 4.6 spans/batch) and `traces` emitted **592 HTTP POSTs** (avg 3.4 traces/batch) — **1,917 outbound HTTP POSTs for 2,000 incoming requests** and ~190 `Telemetry bytes budget exceeded` warnings! Cause: `BatchManager.pump()` never resets `this.firstQueuedAt` after `nextSerializableBatch()`. Whenever new events arrive while `sendBatch()` awaits `fetch()`, `finally` finds `queue.isEmpty() === false`, leaving `this.firstQueuedAt` permanently stale so `hasMaxWaitElapsed()` stays `true` forever, firing tiny 3–5 event HTTP POSTs continuously. Resetting `this.firstQueuedAt = this.options.queue.isEmpty() ? 0 : Date.now()` upon draining (and clearing the timer if empty) restores true batching (`~100-300` events/batch) and eliminates >95% of outbound `fetch()`, `gzip`, `assembleWire`, `Buffer.from`, `AbortController`, and `costGovernor` warn overhead.
- Files changed: `src/transport/batch-manager.ts`






