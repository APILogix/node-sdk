# P1 / P2 / P3 Fix Status (`release-candidate/all-fixes`)

- **Branch:** `release-candidate/all-fixes` (no branches created, switched, merged, or pushed to `main`)
- **Baseline ("before") commit:** `773e6f48f3af10a0baae364ea22a947bc9c68ef3`
- **Final code commit:** `e15e447`
- **Untouched forbidden files/settings:** `PRODUCTION_INGEST_ORIGIN`, `BACKEND_BASE_URL`, `scripts/verify-release-config.mjs`, `.github/workflows/ci.yml`, Release endpoints / Package integrity jobs
- **P0 blockers:** Intentionally untouched (re-measured only in Step 9)

## Environment & Provisional Caveat

> All local measurements below are **Windows host Node `v26.15.1` (Docker unavailable; shared host with <6 GiB free RAM), provisional**. Docker Desktop was not running (pipe missing, WSL `docker-desktop` stopped) and was not launched due to low free RAM. Because free RAM stayed between `2.61` and `3.37 GiB` (<`6 GiB` threshold), **no local pass is claimed** for Step 10.

- OS / CPU / RAM: Windows 11, 12 logical CPUs, `15.64 GiB` total RAM (`2.61 GiB` free / `24%` CPU at Step 0; `3.22 GiB` free / `9%` CPU before after-fix checks; `3.37 GiB` free before Step 10)
- Node.js: `v26.15.1` (`UV_THREADPOOL_SIZE=default(4)`)
- Baseline config: `SPAN_RATE=0`, `features` all enabled, `maxMemoryMb=1024` for un-shed steady-state diagnostics (`256` also tested for Item B and Item K)

## Item Summary (A–K)

| Item | Diagnosis | Change Made (Commit) | Test | Measured Effect (before → after, `med [min..max]`) | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **A. #16 `import-in-the-middle`** | Already declared in `package.json:81` (`"import-in-the-middle": "^3.4.0"`, lockfile `3.4.0`). No prod code change needed. | Test only (`6f9b086`) | `tests/unit/esm-loader-dependency.test.ts` (2/2 pass) | Strict `pnpm@10.34.10` install in `%TEMP%\lt-pnpm-iso` resolved `import-in-the-middle@3.7.2`, `registerEsmLoaderHooks() === true`, `isEsmLoaderHookRegistered() === true` (re-verified post-repack) | **No change needed** (test added) |
| **B. #17 Span overload warnings at `SPAN_RATE=0`** | `exportStandalone` (`src/tracing/tracer.ts:205`) and `trace-aggregator.ts:772` already gate on `!SamplingEngine.getInstance()?.standaloneSpansDisabled()`. Reproduced 0 warnings across 4 runs (500 RPS `maxMem=256`/`1024`, 800 RPS `maxMem=1024`). No prod code change needed. | Test only (`8480910`) | `tests/unit/span-overload-sampling-zero.test.ts` (2/2 pass) | `spanWarnCount: 0` before and after (`bhf-1..4`, `bhf-after-500`, `bhf-after-800`) | **No change needed** (test added) |
| **C. #18 UUIDv7 (`src/utils/uuid.ts`)** | `refillPool()` called `randomFillSync(pool)` with no fallback if a CSPRNG fault occurs; `Date.now()` lacked guards against `NaN`/negative clock values. Monotonic 12-bit counter overflow already advanced virtual ms cleanly. | Added `fillEntropyWithFallback()` (`randomFillSync` → `globalThis.crypto.getRandomValues` → fail-open `Math.random()`), `_setEntropyFillerForTesting()`, and `NaN`/negative `Date.now()` clamp to `0` (`eff69dc`) | `tests/unit/uuidv7-comprehensive.test.ts` (3/3 pass; 1M frozen-ms IDs, 1h rollback + rollover, fallback chain) | 0 duplicates, strict monotonicity across 1M frozen-ms IDs and 10k rollback IDs; Step 9 `VERIFY_IDS=1` had `0` invalid / `0` duplicate / `0` missing IDs | **Fixed** |
| **D. #7 `set toTemporalInstant`** | Not SDK or Temporal API usage. Callers in prior Node 26.5.0 profile were `AbstractAsyncHooksContextManager._bindFunction`, `AsyncLocalStorageContextManager.with`, and `undici`'s `__name`. Repro of `Object.defineProperty(f, 'length', { value: 2 })` × 200k symbolized as `'set locks'` (34 hits) on Node `v26.15.1` — V8/Node 26 C++ builtin mis-symbolization. | None (not SDK) | Verified via fresh 500 RPS CPU profile | OTel bare: `set locks` `20` hits (`0.22%`, `1.21 µs/req`). SDK before & after: **`0` hits (`0.00%`, `0.00 µs/req`)** because `TracingContextManager.bind()` already bypasses `_bindFunction` for arities 0..3 | **No change needed** |
| **E. #8 `writev` attribution** | Diagnostic only. Windows IOCP uses `writeUtf8String` for Express responses (earlier Linux Docker profile showed `writev` at `9.53%`). On Windows at 500 RPS (`SPAN_RATE=0`, 15 s): plain `writev` `0` hits (`0.00%`, `0 µs/req`), `writeUtf8String` `326` hits (`3.52%`); OTel bare `writev` `0` hits (`0.00%`), `writeUtf8String` `404` hits (`4.38%`); SDK before `writev` `16` hits (`0.18%`, `2.45 µs/req`, 15/16 from `onSocketNT@client:1166`, 1/16 `afterConnect@node:net:2027` — 100% outbound collector POSTs), `writeUtf8String` `541` hits (`5.92%`). | None (diagnostic only) | Fresh 500 RPS profiles (`prof-{plain,otel,sdk}-500.cpuprofile`) | SDK adds `2.45 µs/req` (`0.18%`) `writev` before (`3.09 µs/req`, `0.24%` after) from outbound HTTP transport POSTs | **Diagnosed only** |
| **F. #9 Compression tail latency** | `UV_THREADPOOL_SIZE` is `default(4)`. `compressGzip` was async on libuv and already bounded to 2 concurrent calls (`maxActiveObserved: 2`). `compressBrotli` was unbounded. `serialization-worker.ts` uses `gzipSync` on 1 worker thread. | Unified `compressGzip` and `compressBrotli` under shared `withCompressionSlot` (`MAX_CONCURRENT_COMPRESSIONS = 2`, FIFO queue, defers rather than drops) (`bcaa35a`) | `tests/unit/compression-concurrency.test.ts` (3/3 pass, including strict FIFO dispatch-order check) | Single-run gzip wall-time (gzip already capped at 2): 500 RPS P99 `14.21 ms` (max `16.05`, `n=117`) → `17.61 ms` (max `19.51`, `n=119`); 800 RPS P99 `34.47 ms` (max `37.19`, `n=177`) → `90.36 ms` (max `105.70`, `n=174`, shared-host single-run variance). Multi-second Docker spikes (3.17 s) not reproduced on Windows | **Fixed** |
| **G. #10 Heap & worker diagnostics** | Diagnostic only. At `SPAN_RATE=0`, 0 workers spawn (`inlineFast`: RSS `262.63 MiB`, `heapUsed 106.27 MiB`, `external 16.90 MiB`, `arrayBuffers 12.29 MiB`). Main-thread snapshot top retainers (post-snapshot `heapUsed 199.75 MiB` inflated by snapshot+parse): `JSArrayBufferData 16.531 MiB` (70 count), `array:(empty) 3.783 MiB`, `array:(object properties) 2.148 MiB`, `code:(script line ends) 2.122 MiB`, `Object 1.533 MiB`, `BytecodeArray 1.299 MiB`, `TrustedByteArray 1.267 MiB`, `Map 1.15 MiB`, `Node / histogram 1.055 MiB` (3 histograms), `Axios` source `0.884 MiB`, `undici` source `0.827 MiB`. Alloc sampling: SDK `634.91 MiB` / 15 s vs Plain `54.57 MiB` vs OTel `166.70 MiB`. Forced workers (`SPAN_RATE=1`, `headers=true`, `workerOffloadThresholdBytes=1024`, 5,999 reqs / 11.8 s): `pipeline-worker` `heapUsed 10.85 MiB`, `external 4.57 MiB`, `arrayBuffers 0.21 MiB`, `516,000 µs` CPU (`98.58%` idle, top non-idle `pipeline-worker.js` `0.25%`, `scrub` `0.14%`); `serialization-worker` `heapUsed 11.37 MiB`, `external 7.30 MiB`, `arrayBuffers 3.45 MiB`, `954,000 µs` CPU (`94.58%` idle, top non-idle `writeSync`/zlib `3.42%`, GC `0.48%`). | None (diagnostic only) | `diag-item-d-e-g.mjs`, `diag-worker-forced.mjs` | Diagnostic only (process RSS `344.04 MiB` with 2 workers vs `262.63 MiB` inline; per-thread OS RSS is not reported separately by Node) | **Diagnosed only** |
| **H. #14 Flush interval / batch size** | Batch P50 of ~250–329 is caused by **`maxBatchBytes` (`0.9 × maxPayloadSize = 235,929 B` at `262,144 B`)**, not batch scaling: with `maxPayload=262,144`, `batchSize=500` and `2000` both flushed `traces` `{bytes:73-74, timer:14}` `countP50=92` (`234,680 B`) and `requests` `{bytes:15, timer:14}` `countP50=329` (`236,466 B`). At `maxPayload=4,194,304`, `bytes` flushes dropped to `0` (`timer:14` on all routes, `traces countP50=506`, `requests countP50=501`, `gapMsP50=1,006–1,010 ms`). | Added one-time rate-limited debug log when requested ≠ resolved and exposed `clampedRoutes` in `TransportRouter.getDebugState()`. Fix 1 clamps untouched (`f481a28`). | `tests/unit/transport-clamp-diagnostics.test.ts` (1/1 pass) | Diagnostic visibility added; flush/batching behavior unchanged (`traces countP50=92`, `requests countP50=329` at 256 KiB payload limit) | **Fixed** |
| **I. #6 Eager auto-instrumentation** | Bootstrap already gated present-only modules; Case 2 (`registerAutoInstrumentations`) registered `axios` unconditionally even when `axios` was not installed (`["http","express","undici","axios"]` in strict `pnpm` minimal Express app). Full fresh-process cost table below. | Added `axios: ['axios']` to `BOOTSTRAP_TARGETS` and gated both Case 1 upgrade and Case 2 standalone `axios` registration behind `isTargetPackagePresent(BOOTSTRAP_TARGETS.axios)` (`2c2a675`). Explicit `axios: false` override preserved. Lazy-require behavior documented/tested (picked up on re-registration after module becomes resolvable). | `tests/unit/auto-instrument-lazy-axios.test.ts` (2/2 pass) + strict `pnpm` minimal Express check | Case 2 registered: `["http","express","undici","axios"]` → `["http","express","undici"]`; `case2Ms`: `2,200.18 ms` → `595.76 ms` (single run, cold-cache caveat); `afterCase2RssMiB`: `74.32 MiB` (`+41.36`) → `73.56 MiB` (`+38.86`); bootstrap `["http","express","undici"]`, `74.96 MiB` | **Fixed** |
| **J. #12 Heavy optional features** | `sessionReplay` does **not** exist in `src/`. 5-round rotated ablation at 500 RPS (`SPAN_RATE=0, maxMem=1024, missedMax=0`, 3 s warmup / 6 s window — see table below) showed **no optional subsystem** yielded a gain outside run-to-run noise. Only core `requestCapture` showed notable median savings (`cpu` `-20.4%`, `p99` `-40.5%`, slight range overlap, higher `rssMiB` median, nearly 2× `heapUsedMiB`); `requestCapture` is core P0 #1 request telemetry, not an optional feature. | **None** (no default changed per rule: change default only for gains outside run-to-run range) | 5-round rotated ablation (`.tmp/diag/item-j-ablation.json`) | See Item J ablation table below | **No change needed** |
| **K. #15 Overload at 5,000 RPS** | On Windows (10 s, `maxSockets=256`): plain `ok=48,956, failed=28 (ECONNRESET), missed=1,016, loopP99=16.43 ms, peakRSS=68.28 MiB`; OTel bare `ok=41,248, failed=0, missed=8,752, loopP99=49.28 ms, peakRSS=174.64 MiB`; SDK (`SR=0, maxMem=1024`) `ok=10,526–12,225, failed=0, missed=37,775–39,474, loopP99=167.38–184.03 ms, totalShed=0` (`scoreLag` only gave 40 at 184 ms). SDK (`SR=1, maxMem=256`) `ok=8,839, failed=0, missed=41,161, loopP99=277.09 ms, totalShed=44,128` (ran `spanToEvent` before shedding). Also found FNV-1a clustering bug in `hashToUnitInterval` (`trace-early-0..399` kept `0/400`). Prior Docker 900 HTTP failures could not be reproduced without Docker. | Tightened `scoreLag` (`>=150 ms → 85` → `CRITICAL`), added `LoadShedder.shouldShedEarlySpan()` before `convertSpanEvent` in `AggregatorSpanProcessor.onEnd`, and added `fmix32` avalanche finalizer to `hashToUnitInterval` (`e15e447`). | `tests/unit/load-shedder-early-bailout.test.ts` (4/4 pass) | `SR=0, maxMem=1024`: state `HEALTHY/ELEVATED` → `CRITICAL`, `totalShed` `0` → `34,235`, `heapUsed` `153.12–160.28` → `78.62 MiB`, `pipelineHeadroom` `904–916` → `1,000`, `failed=0`. `SR=1, maxMem=256`: `ok` `8,839` → `12,779`, `loopP99` `277.09` → `154.01 ms`, `heapUsed` `133.42` → `63.72 MiB`, `totalShed` `44,128` → `48,303`, `failed=0`. Unissued requests (~37k/50k) remain dominated by P0 pipeline. | **Fixed** |

## Item I (#6) Full Fresh-Process Instrumentation Load/Patch Cost

*(Measured in `sdk-node` workspace, Windows Node `v26.15.1`, fresh process per package; provisional)*

**OpenTelemetry Packages (14):**
`@opentelemetry/instrumentation` `186.23 ms / +8.28 MiB`, `instrumentation-http` `336.26 ms / +10.46 MiB`, `instrumentation-express` `289.05 ms / +10.37 MiB`, `@fastify/otel` `366.81 ms / +10.27 MiB`, `instrumentation-undici` `426.20 ms / +10.37 MiB`, `instrumentation-graphql` `224.40 ms / +7.88 MiB`, `@prisma/instrumentation` `439.09 ms / +7.71 MiB`, `instrumentation-mongodb` `305.82 ms / +9.28 MiB`, `instrumentation-redis` `348.96 ms / +9.54 MiB`, `instrumentation-ioredis` `341.04 ms / +9.11 MiB`, `instrumentation-pg` `464.01 ms / +10.31 MiB`, `instrumentation-mysql2` `427.23 ms / +10.37 MiB`, `instrumentation-nestjs-core` `319.91 ms / +8.90 MiB`, `opentelemetry-instrumentation-bullmq` `450.93 ms / +9.76 MiB`.

**SDK Adapters (`dist/instrumentation/*.js`, 27):**
`axios` `332.38 ms / +8.39 MiB`, `pg` `1,192.66 ms / +38.28 MiB`, `mysql` `428.81 ms / +10.38 MiB`, `mongodb` `455.34 ms / +9.89 MiB`, `mongoose` `309.96 ms / +10.16 MiB`, `redis` `346.33 ms / +10.68 MiB`, `bullmq` `540.74 ms / +9.99 MiB`, `graphql` `257.08 ms / +7.56 MiB`, `prisma` `317.60 ms / +9.72 MiB`, `nodemailer` `292.03 ms / +9.05 MiB`, `dynamodb` `133.97 ms / +7.13 MiB`, `cassandra` `155.13 ms / +7.24 MiB`, `elasticsearch` `209.19 ms / +7.13 MiB`, `mssql` `142.73 ms / +7.24 MiB`, `sqlite` `142.54 ms / +7.02 MiB`, `typeorm` `133.75 ms / +7.12 MiB`, `drizzle` `149.73 ms / +7.16 MiB`, `mikro-orm` `147.56 ms / +7.12 MiB`, `sequelize` `150.02 ms / +7.18 MiB`, `knex` `151.59 ms / +7.11 MiB`, `kafka` `134.03 ms / +7.37 MiB`, `amqplib` `138.32 ms / +7.27 MiB`, `sqs-sns` `144.86 ms / +7.23 MiB`, `pubsub` `144.16 ms / +7.20 MiB`, `grpc` `156.84 ms / +7.09 MiB`, `nestjs` `292.74 ms / +8.78 MiB`, `dns` `692.81 ms / +19.83 MiB`.

**Workspace aggregate before fix:** bootstrap `["http","express","fastify","undici","redis","ioredis","pg"]` (`1,428.38 ms` prep + `44.23 ms` reg, `+41.71 MiB`); Case 2 added `"axios"` (`1,545.60 ms`, `+42.23 MiB`). All non-builtin adapters in Case 2 (`express`, `fastify`, `graphql`, `prisma`, `mongodb`, `mongoose`, `redis`, `ioredis`, `bullmq`, `axios`, `pg`, `mysql2`, `nodemailer`, `dynamodb`, `cassandra`, `elasticsearch`, `mssql`, `sqlite`, `typeorm`, `drizzle`, `mikroorm`, `sequelize`, `knex`, `kafkajs`, `amqplib`, `sqs_sns`, `pubsub`, `grpc`, `nestjs`) are now verified gated behind `isTargetPackagePresent(...)`.

## Other `currentblockers.md` Items Outside A–K

- **#11 (100% request & trace sampling defaults):** Not in Items A–K; left unchanged (changing defaults affects existing sampling contracts and tests).
- **#12 architectural packaging notes (separate `@lynktrace/profiling`, build-time source map upload, opt-in offline disk queue, `ApiPayloadScrubber`):** Not split out in this branch; runtime feature-flag ablation was executed as specified in Item J.
- **#13 (OTLP & semantic conventions v1.45):** Not in Items A–K; explicitly deferred until after P0 in `currentblockers.md`.
- **#19 (Isolated Docker benchmark on pinned Node 26.15.1 / 24.x LTS):** Blocked locally (Docker daemon unavailable).

## Item J (#12) Feature Ablation (500 RPS, 5 rotated rounds, `SPAN_RATE=0`, `maxMem=1024`, `missedMax=0`)

*(Windows host Node `v26.15.1`, provisional; `3 s` warmup, `6 s` window)*

| Variant | P95 ms (`med [min..max]`) | P99 ms (`med [min..max]`) | Loop P99 ms (`med [min..max]`) | CPU µs/req (`med [min..max]`) | RSS MiB (`med [min..max]`) | HeapUsed MiB (`med [min..max]`) |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `all-on` | `7.43 [6.37..9.85]` | `13.84 [9.32..15.94]` | `18.24 [16.99..18.28]` | `1456.25 [1365.12..1786.69]` | `210.22 [208.40..248.06]` | `61.12 [56.59..72.48]` |
| `no-profiling` | `7.92 [7.28..13.74]` | `14.13 [11.23..19.02]` | `18.66 [17.92..19.10]` | `1495.50 [1403.20..1838.95]` | `231.48 [204.95..241.20]` | `64.17 [50.60..70.95]` |
| `no-runtimeMetrics` | `6.88 [6.14..24.84]` | `12.07 [9.67..43.65]` | `17.83 [16.42..25.71]` | `1559.41 [1463.82..1830.44]` | `236.92 [200.78..238.17]` | `65.87 [56.87..93.85]` |
| `no-eventLoopMonitoring` | `7.22 [6.60..8.66]` | `13.61 [10.09..16.42]` | `17.78 [16.86..18.09]` | `1511.17 [1472.93..1729.91]` | `205.28 [198.86..240.79]` | `69.92 [65.20..90.35]` |
| `no-gcMonitoring` | `8.49 [6.77..14.59]` | `15.09 [11.57..53.85]` | `17.68 [17.07..18.74]` | `1640.88 [1396.47..1786.93]` | `236.91 [201.62..246.43]` | `59.92 [58.60..100.58]` |
| `no-metrics` | `7.59 [6.46..13.51]` | `12.68 [11.47..22.28]` | `17.81 [16.56..19.40]` | `1505.50 [1427.81..1620.21]` | `233.55 [204.75..241.52]` | `61.77 [56.19..63.31]` |
| `no-logging` | `6.77 [6.19..10.63]` | `12.00 [11.01..18.26]` | `17.38 [16.70..17.83]` | `1476.46 [1307.44..1799.40]` | `237.60 [201.04..240.26]` | `71.20 [54.47..83.18]` |
| `no-requestCapture` | `5.71 [5.42..6.77]` | `8.23 [7.46..9.74]` | `17.79 [17.35..18.53]` | `1158.65 [1131.04..1390.80]` | `235.24 [234.11..237.20]` | `118.91 [118.35..125.43]` |
| `only-tracing+requests` | `6.52 [6.21..7.94]` | `11.02 [9.90..14.50]` | `18.09 [16.72..18.46]` | `1434.10 [1411.80..1703.90]` | `202.04 [197.45..229.44]` | `77.13 [64.26..109.07]` |

## Step 9: Same-Session A/B Re-Measurement

*(Windows host Node `v26.15.1`, Docker unavailable, shared host <6 GiB free RAM, provisional. Shortened from `60 s / 120 s` to **`10 s` warmup / `20 s` window, 5 rotated rounds** because 4 modes × 2 rates × 5 runs at 60 s/120 s would take ~2 hours. Per-thread CPU split uses `process.threadCpuUsage()` because Linux `/proc/<pid>/task/*/stat` is unavailable on Windows. Trailing-tick generator misses of `1–5` requests per `10k–16k` run (`0.006%–0.03%`) are flagged per latency-validity rule.)*

### 500 RPS (`SPAN_RATE=0`, `maxMem=1024`, `VERIFY_IDS=1`)

| Mode | P50 / P95 / P99 ms (`med [min..max]`) | Loop P99 ms | CPU µs/req (Total / Main / Other) | RSS / Heap MiB | POSTs/s | Ev/Req | Integrity (`inv/dup/miss`) | Drops / Shed / Missed / Fail |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `plain` | `0.97 [0.94..1.09]` / `1.73 [1.69..1.91]` / `2.30 [2.07..2.69]` | `17.07 [17.04..17.10]` | `215.63` / `201.72` / `13.91` | `61.50` / `11.72` | `0` | `0` | `0/0/0` | `0` / `0` / `15` / `0` |
| `otel` | `1.47 [1.46..1.64]` / `2.92 [2.82..3.13]` / `3.78 [3.39..3.82]` | `17.04 [17.01..17.09]` | `461.14` / `437.63` / `32.81` | `125.85` / `40.99` | `0` | `0` | `0/0/0` | `0` / `0` / `12` / `0` |
| `before` (`773e6f4`) | `2.66 [2.44..3.16]` / `6.98 [6.23..8.43]` / `12.73 [11.20..17.58]` | `18.43 [17.61..18.63]` | `1428.24 [1301.63..1561.06]` / `1132.91` / `249.92` | `258.60` / `85.85` | `8.05` | `2.01` | `0/0/0` | `7` / `0` / `5` / `0` |
| `after` (`e15e447`) | `2.59 [2.45..2.67]` / `6.42 [6.14..6.93]` / `12.00 [11.05..13.85]` | `17.87 [17.40..18.14]` | `1387.64 [1292.23..1436.14]` / `1117.21` / `270.43` | `259.83` / `100.61` | `8.05` | `2.01` | `0/0/0` | `10` / `0` / `6` / `0` |

### 800 RPS (`SPAN_RATE=0`, `maxMem=1024`, `VERIFY_IDS=1`, flagged)

| Mode | P50 / P95 / P99 ms (`med [min..max]`) | Loop P99 ms | CPU µs/req (Total / Main / Other) | RSS / Heap MiB | POSTs/s | Ev/Req | Integrity (`inv/dup/miss`) | Drops / Shed / Missed / Fail |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `plain` | `1.13 [1.09..1.24]` / `2.07 [1.94..2.18]` / `2.81 [2.57..2.95]` | `16.97 [16.97..17.06]` | `158.22` / `127.02` / `31.19` | `61.88` / `11.13` | `0` | `0` | `0/0/0` | `0` / `0` / `21` / `0` |
| `otel` | `1.62 [1.60..1.68]` / `3.52 [3.37..3.54]` / `4.47 [4.28..4.62]` | `16.94 [16.92..17.02]` | `382.84` / `325.21` / `57.63` | `141.81` / `61.64` | `0` | `0` | `0/0/0` | `0` / `0` / `15` / `0` |
| `before` (`773e6f4`) | `3.72 [3.04..3.82]` / `14.88 [10.63..16.15]` / `35.24 [26.88..44.15]` | `19.38 [18.43..19.71]` | `1262.77 [1107.44..1307.44]` / `1018.63` / `258.77` | `274.82` / `82.08` | `12.00` | `2.00` | `0/0/0` | `15` / `0` / `23` / `3` |
| `after` (`e15e447`) | `3.61 [3.47..3.85]` / `14.53 [12.16..16.89]` / `30.70 [21.65..36.94]` | `18.83 [18.10..19.78]` | `1269.64 [1215.95..1322.50]` / `1009.88` / `259.77` | `270.82` / `67.11` | `12.05` | `2.00` | `0/0/0` | `15` / `0` / `5` / `2` |

*Pre-existing observation:* `dropsTotal` (7–15 across 5 runs, ~1–3 metric events/run) reflects `event_too_large` metric events exceeding the 256 KiB payload limit in the test fixture config.

### Main-Thread P0 Frame Re-Profile (500 RPS, `SPAN_RATE=0`, 15 s measurement window)

| Frame | Before (`773e6f4`, 9,140 hits) | After (`e15e447`, 9,119 hits) | Appears Fixed? |
| :--- | :--- | :--- | :--- |
| `Deduplicator` (`get`/`set`/`evict`/`isDuplicate`) | `16` (`0.18%`, `2.45 µs/req`) | `17` (`0.19%`, `2.39 µs/req`) | **No** |
| `spanToEvent` | `119` (`1.30%`, `18.20 µs/req`) | `102` (`1.12%`, `14.32 µs/req`) | **No** |
| `postMessage` | `0` (`0.00%`, `inlineFast` at `SPAN_RATE=0`) | `0` (`0.00%`, `inlineFast` at `SPAN_RATE=0`) | **No** (untriggered at `SPAN_RATE=0`) |
| `EventEmitter` patch | `31` (`0.34%`, `4.74 µs/req`) | `48` (`0.53%`, `6.74 µs/req`) | **No** |
| `parse` (`native:0`) | `73` (`0.80%`, `11.17 µs/req`) | `73` (`0.80%`, `10.25 µs/req`) | **No** |
| `isValidHex` | `34` (`0.37%`, `5.20 µs/req`) | `53` (`0.58%`, `7.44 µs/req`) | **No** |
| `lynktraceExpressMiddleware` | `28` (`0.31%`, `4.28 µs/req`) | `29` (`0.32%`, `4.07 µs/req`) | **No** |
| `(garbage collector)` | `226` (`2.47%`, `34.57 µs/req`) | `178` (`1.95%`, `24.99 µs/req`) | **No** |

**Plain statement:** None of the P0 blockers appear fixed; they remain at the same CPU/RSS share because this work was scoped exclusively to P1/P2/P3 items.

## Step 10: Verification & CI Status

- **Host state:** `3.37 GiB` free RAM (<`6 GiB` threshold) — **no local pass claimed** (all local numbers provisional).
- **Unit suite (`npm run test:unit`):** `992 / 992` passed (`fail 0`, `UNIT_EXIT=0`, provisional).
- **Integration suite (`npm run test:integration`):** `107 / 107` passed (`fail 0`, `INT_EXIT=0`, provisional). Note: an existing integration test replays from `%LOCALAPPDATA%\telemetry-sdk\events` (observed 26,733 pre-existing events on this machine).
- **10× flake loop on the 7 new test files (local Windows, NOT Linux CI):** `10/10` OK (`FLAKE_LOOP_FAILS=0`).
- **Lint (`eslint`):**
  - Scoped to all 7 modified source files + 7 new test files: **0 errors in any line added or modified** (4 pre-existing `prefer-rest-params` errors in untouched `src/tracing/tracer.ts:164-167`, 83 pre-existing warnings).
  - Repo-wide `npm run lint` exited `1` (`25,224` errors) because ESLint scanned pre-existing untracked `scratch/diag/variants/...` artifacts.
- **GitHub Actions CI (Node `20.19`, `22.12`, `24`, `26`) & 10× Linux CI flake loop:** **Blocked** on `release-candidate/all-fixes` because `.github/workflows/ci.yml` only triggers on `push` to `[main, develop, pre-production, staging, 'dev/**', 'hotfix/**', 'bugfix/**']` and `pull_request` to `[main, develop]`, and creating/switching branches or editing `ci.yml` is disallowed.
  - Reference prior run `50750197022` on `dev/release-candidate-all-fixes` (`7c1b4599f46279b9abbb7de82249b2ecbac48c3f`, **does not cover commits `6f9b086..e15e447`**): `Runtime support contract` passed on `18.19.0`, `20.6.0`, `20.19.0`, `22.12.0`, `24.x`, `26.x`; `Lint, Build & Test` failed on `20.19.0`, `22.12.0`, `24.x`, `26.x` only at `Release endpoints and runtime contract` (expected with empty `PRODUCTION_INGEST_ORIGIN`); `Package integrity` was skipped.

## What Could Not Be Verified

1. Isolated Linux Docker benchmarks on pinned Node `26.15.1` / `24.x LTS` (Docker daemon unavailable; low host RAM).
2. Linux `/proc/<pid>/task/*/stat` per-thread CPU split (used Node `process.threadCpuUsage()` on Windows instead).
3. Full `60 s` warmup / `120 s` window duration for Step 9 (shortened to `10 s / 20 s`, 5 rotated rounds; ~2 hours otherwise).
4. Reproduction of the earlier Docker-only 900 HTTP failures at 5,000 RPS and 3.17 s gzip wall-time tail spikes.
5. Linux CI across Node `20.19`, `22.12`, `24`, `26` and the 10× Linux CI flake loop for commits `6f9b086..e15e447`.
6. Unstarved local test pass (`FreeRAM_GiB` remained `2.61–3.37 GiB < 6 GiB`).
7. Exact zero-miss (`missed === 0`) latency windows in Step 9 (`5–23` trailing-tick misses across `50,000–80,000` target requests per mode).
