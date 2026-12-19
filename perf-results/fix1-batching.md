# Fix 1 Results — Batching Storm and Log Flood (`fix1-batching`)

- **Base commit:** `be13483` (clean Step 1 baseline measured in isolated worktree `C:/Users/vikas/AppData/Local/Temp/sdk-wt/be13483` with counter-only patch)
- **Host / Runtime:** Node `v26.15.1`, Windows 11, i5-13420H (12T), AC power, `Balanced` plan, single-host load gen (Phase 0 pre-flight PASS: `1k: 999.9 RPS, P95 2.59 ms`; `5k: 4,965.1 RPS, P95 9.62 ms`)
- **Harness:** `scratch/diag/bench-variant.mjs` via `scratch/diag/run-fix1-bench.mjs` (`5` alternating ON/OFF pairs × `15 s`, `VERIFY_IDS=1 SPAN_RATE=1`, empty temp `LOCALAPPDATA` per run)

## Step 0 Findings (Read-Only, Pre-Edit)
- **(a) Effective runtime config after remote config:**
  - Validated in `src/core/config-validator.ts:427-428` against `SAFETY_CEILINGS` (`src/constants/limits.ts:26-29`: `batchSize` `[1, 5000]`, `flushIntervalMs` `[0, 300000]`), previously **not** clamped at runtime in `TransportRouter.buildRuntime()`.
  - Defaults (`src/constants/defaults.ts:97-105`, `tests/fixtures/remote-config.ts:113-123`): `traces/requests/spans`: `batchSize=500, flushIntervalMs=5000`; `errors`: `100 / 1000`; `metrics`: `1000 / 10000`; `logs`: `200 / 10000`; `events`: `50 / 5000`; `profiles`: `5 / 30000`; `crons`: `1 / 0`.
  - Previous `MIN_BATCH_SIZE` (`src/transport/transport-router.ts:37-47`): `traces/requests/spans/logs=10`, `metrics=50`, `errors/events/profiles/crons=1`.
  - `limits.maxPayloadSize` in `TEST_REMOTE_CONFIG` (`tests/fixtures/remote-config.ts:69`): **`262,144` B (`256 KiB` uncompressed)**; checked on raw JSON bytes (`batch-manager.ts:348`).
- **(b) Benchmark remote config source:** **Stub** (`/v1/init` returning `TEST_REMOTE_CONFIG` in both `scripts/http-rate-benchmark.mjs:25-30,58` and `scratch/diag/bench-variant.mjs:63-71,151-152`), overriding **`flushIntervalMs: 100`** on every route.
- **(c) Every flush trigger in `be13483`:**
  1. `enqueue()` hitting `getEffectiveMaxBatchSize()` (`batch-manager.ts:124-125`).
  2. Wait timer firing `pump(true)` (`batch-manager.ts:963-973`).
  3. Explicit `flush()` / `TransportRouter.flushAll()` / `shutdown()` / `SIGTERM`+`SIGINT` (`batch-manager.ts:133-169`, `lifecycle.ts:351,550-553`).
  4. `pump()` loop firing whenever `queue.size() >= minBatchSize` (`10`) OR `hasMaxWaitElapsed()` (`batch-manager.ts:247-251`), compounded by stale `firstQueuedAt`.
  5. `sendBatch()` `finally` calling `pump()` (`batch-manager.ts:748`).
  6. `schedulePump()` after `updateTransport()` (`batch-manager.ts:233-235`, `transport-router.ts:243`).
  7. Retry timer calling `ensureTimer(true)` (`batch-manager.ts:859-867`).
  8. `process.on('exit')` persists synchronously to spool (`lifecycle.ts:127-144`); **no `beforeExit` listener exists in `src/`**.

## Resolved SDK Config Logged in Fix 1 Runs
- `maxPostsPerSecond`: **`5`** (shared `PostRateLimiter` across all routes on `TransportRouter`; bypassed only on explicit `flush()` / `shutdown()`).
- Non-immediate routes (`events`, `traces`, `spans`, `metrics`, `logs`, `profiles`, `requests`): stub's `flushIntervalMs: 100` **clamped → `1,000 ms`** (`clamped: true, clampReasons: ["flushIntervalMs_below_min"]`); `traces/spans/requests`: `batchSize: 500`, `maxBatchBytes: 235,929` (`< 262,144` `maxPayloadSize`); `immediate: false`.
- Immediate routes (`errors`, `crons`): `immediate: true`, `flushIntervalMs: 100` (exempt from `1,000 ms` floor; `enqueue()` dispatches immediately only when `flushIntervalMs === 0 || maxBatchSize === 1` to avoid draining non-fatal errors before exit persistence and starving the rate limiter).
- Defaults in `src/constants/defaults.ts` remain `batchSize: 500 / flushIntervalMs: 5000`.

## Before / After Table (Medians `[min..max]`, 5 Pairs × 15 s)

| Tier / Side | Valid | ON RPS | POSTs/s (in-window / total incl. drain) | POSTs / 1k req | Events / batch | Ev/req delivered | P95 Δ vs plain (ms) | CPU Δ (us/req) | RSS Δ (MiB) | `mainElu` | `localFb` | Stderr warns (drop) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **500 RPS — `be13483`** | 5/5 | `499.73` `[499.67..499.87]` | `129.20` `[118.60..139.27]` / `129.07` `[118.67..138.93]` | `258.17` `[237.40..277.90]` | `19.37` `[17.99..21.06]` | `5.00` | `+13.15` `[10.17..15.19]` | `+2,333.7` `[2,165.3..2,379.6]` | `+344.9` `[330.0..358.8]` | `0.83` | `0` | `193` (`0`) |
| **500 RPS — `fix1`** | **0/5**\* | `499.87` `[499.80..499.93]` | **`5.00`** `[5.00..5.00]` / `10.07` `[9.53..10.53]` | `20.14` `[19.07..21.07]` | `152.00` `[146.19..153.72]` | `3.00` `[2.93..3.12]` | **`+7.70`** `[6.40..8.21]` | `+1,705.0` `[1,564.7..1,924.0]` | `+332.5` `[329.7..347.7]` | `0.64` | `0` | **`15` (`15`)** |
| **1k RPS — `be13483`** | 5/5 | `776.93` `[701.93..988.87]` | `42.53` `[35.87..81.87]` / `40.80` `[34.73..78.73]` | `51.41` `[48.31..78.74]` | `97.26` `[63.50..103.50]` | `5.00` | `+537.31` `[176.60..646.98]` | `+1,737.0` `[1,357.4..1,825.7]` | `+396.7` `[360.6..420.9]` | `1.00` | `2,181` `[0..5,062]` | `58` (`0`) |
| **1k RPS — `fix1`** | **0/5**\* | `998.87` `[994.27..999.87]` | **`5.00`** `[5.00..5.00]` / `11.13` `[10.20..11.40]` | `11.13` `[10.20..11.40]` | `169.56` `[164.57..183.92]` | `1.88` `[1.87..1.97]` | `+117.69` `[110.86..154.76]` | `+1,343.8` `[1,258.5..1,371.0]` | `+387.7` `[377.6..403.6]` | `0.95` | `0` `[0..35]` | `46` (`46`) |

*\*All 5 `fix1` runs failed `VERIFY_IDS=1` integrity because the shared `5 POSTs/s` limiter + `256 KiB` uncompressed `maxPayloadSize` cap egress below raw ingress — see physics breakdown below. `baseline-be13483` integrity was `0/0/0` on all 10 runs; `fix1` had `unpaired=2,745 [1,179..3,113]`, `missingSpans=6,221 [4,627..10,689]`, `extraSpans=1,554 [141..3,160]` at `500 RPS` and `8,644 / 8,376 / 4,664` at `1k RPS` (`invalid=0, badTrace=0`).*

## Flush-Reason Breakdown (Summed Across 5 Runs)
- **`baseline-be13483` @ 500 RPS:** `traces`: `timer=2205, other(minBatchSize)=651`; `spans`: `timer=1173, other=2621, size=71`; `requests`: `timer=2390, other=529`. (Both stale `firstQueuedAt` timer flushes and `MIN_BATCH_SIZE=10` drove the storm.)
- **`fix1` @ 500 RPS:** `traces`: `size=98, bytes=14, timer=0, other=0`; `spans`: `size=170, bytes=20, timer=0, other=0`; `requests`: `size=68, bytes=2, timer=3, other=0`. (**`minBatchSize` and stale-timer triggers are completely gone.** `size` outnumbers `bytes` only because `resolveFlushReason()` checks `queue.size() >= 500` first while queues are backed up behind the rate limiter, then `drainForSendByBytes()` cuts batches at `235,929 B`.)
- **CostGovernor warnings:** `193` (`500 RPS`) / `58` (`1k RPS`) → **`0`** in `fix1` (all `15` / `46` stderr warnings in `fix1` are `queue_full` drop logs).

## Root Physics Conflict (Why `5 POSTs/s` + `256 KiB` Drops at `500` & `1k` RPS)
- Measured `500 RPS` raw JSON volume (`baseline-be13483-500.json`): **`8,392.5 B/req` raw** (`4.00 MiB/s`), **`858.3 B/req` gzipped** (`~419 KiB/s`, `9.8×` compression).
- With `TEST_REMOTE_CONFIG`'s `maxPayloadSize = 262,144 B` (`maxBatchBytes = 235,929 B`, **checked uncompressed**), the mathematical minimum POST rate at `500 RPS` is `4,196,261 / 235,929 = 17.8 POSTs/s` (`~35.6 POSTs/1k req`), and at `1k RPS` is `~35.6 POSTs/s`.
- A shared per-transport `5 POSTs/s` rate limiter caps egress at `5 × 235,929 = 1.125 MiB/s` raw — leaving a **`2.875 MiB/s` deficit at `500 RPS`** (and `~6.9 MiB/s` at `1k RPS`). Thus **no software batching change can achieve both `<= ~6 POSTs/s` and zero drops at `500 RPS` while sending `5 ev/req` under a `256 KiB` uncompressed cap.**
- By contrast, raising `maxPayloadSize` to `1 MiB` uncompressed (`~90 KiB` gzipped/POST) drops `500 RPS` to `~4.6 POSTs/s`, and Fix 3 (`5 → 2` ev/req) roughly halves raw ingress too.

## SIGKILL Loss Test (`50 RPS`, `batchSize=500`, Empty Temp `LOCALAPPDATA`)
- **`flushIntervalMs=5000` (killed at `7,204 ms`, `359` req / `1,795` ev):** `11` POSTs (`1.53 POSTs/s`), batches hit `99.7%–99.9%` of `maxBatchBytes` (`spans`: `144 ev / 235.3 KB`, `traces`: `96 ev / 235.8 KB`, `requests`: `266 ev / 182.8 KB` on timer at `t=5,376 ms`), lost **`326` events (~`1.30 s`)** — **PASS** (`<= 5 s`).
- **`flushIntervalMs=100` clamped to `1,000 ms` (killed at `2,412 ms`, `119` req / `595` ev):** `4` POSTs (`1.66 POSTs/s`), lost **`214` events (~`0.86 s`)** — **PASS** (`<= 1 s` clamped interval).
- *(Bonus catch fixed during SIGKILL: `wire-snapshot.ts` `packedBytes()`/`snapshotBytes()` returned `json.length * 2 + 256`, capping batches at `~106 KB` instead of `~235 KB`; added `snapshotJsonLength()` so `estimateWireBytes()` packs to `json.length + 1`.)*

## Test Suite Status
- **Targeted + full suite (`fix1-batching`):** `883/884` unit (`9` new tests in `tests/unit/fix1-batching.test.ts` all pass; only known `simplified-remote-config.test.ts:332` fails) and `107/107` integration (`0` skipped, `0` todo) after fixing `estimateWireBytes()`, `isImmediateDispatch()` (`crash-semantics.test.ts:248`), and `F-03` test mock (`partial-fix-regressions.test.ts:58,73-80`).
- **Builds:** `build:esm` PASS, `build:cjs` PASS (`169` files, 7 pre-existing esbuild `empty-import-meta` warnings).

## Pass / Fail Against Fix 1 Success Criteria
| Criterion | Result | Measured Evidence |
|---|---|---|
| `POSTs/s` at `500 RPS <= ~6` | **PASS (in-window) / FAIL (incl. drain)** | `5.00` in-window (`PostRateLimiter(5)`), `10.07` incl. post-window `flush()` backlog |
| `P95 Δ` at `500 RPS < +2 ms` | **FAIL** | `+7.70 ms [6.40..8.21]` (improved `-5.45 ms` from `+13.15 ms`, still above `+2 ms`) |
| Integrity (`VERIFY_IDS=1 SPAN_RATE=1`) | **FAIL** | `unpaired=2,745, missingSpans=6,221, extraSpans=1,554` at `500` (caused by `1.125 MiB/s` cap < `4.00 MiB/s` raw ingress) |
| No new test failures | **PASS** | `990/991` (only known `simplified-remote-config.test.ts:332` fails) |
| `SIGKILL` loss `<= 1` flush interval | **PASS** | `~1.30 s` (`5 s` interval), `~0.86 s` (`1 s` clamped interval) |

## Files Changed
- `src/transport/batch-manager.ts` (`FlushReason`, `PostRateLimiter`, Patch 11 `firstQueuedAt` reset, removed `minBatchSize` trigger, byte-capped drain, `isImmediateDispatch`)
- `src/transport/transport-event-queue.ts` (`bufferedWireBytes`, `drainForSendByBytes`, `getBufferedWireBytes`, `estimateWireBytes`)
- `src/transport/wire-snapshot.ts` (`snapshotJsonLength`)
- `src/transport/transport-router.ts` (client-side clamps, `PostRateLimiter(5)`, once-per-init/config logging, `flushReasons`/`resolvedRoutes` debug state)
- `src/utils/cost-governor.ts` (windowed budget warning with `suppressed` count)
- `src/core/lifecycle.ts` (`'shutdown'` flush reason propagation)
- `tests/unit/fix1-batching.test.ts` (9 new tests)
- `tests/unit/partial-fix-regressions.test.ts` (`F-03` updated to `maxBatchSize: 1` and `drainForSendByBytes`)

## Not Fixed (Out of Scope / Discovered)
1. **`TransportRouter.dropped` array capped at `500`** (`transport-router.ts:499`) masked `droppedDelta` as `0` in the harness even when `15–46` drop warnings fired.
2. **No `process.on('beforeExit')` handler** exists in `src/` (only `SIGTERM`/`SIGINT` and synchronous `exit` spool persistence).
3. **`P95 Δ +7.70 ms @ 500 RPS`** remains above `+2 ms` due to Fixes 2–4 and OTel/worker/transport overhead (`mainElu = 0.64`).
4. **Everything explicitly out of scope:** `reinit-guard`, duplicate standalone spans, `markFinalized`/`.shift()`, `classifyEvent` caching, `eventEmitterPatch`, double-ALS, `assembleWire`, `MAX_GENERAL_JOBS`, lazy imports, OTel replacement.

## Open Questions for Owner
1. To satisfy **both** `<= ~6 POSTs/s` and zero drops at `500 RPS`, should we: **(a)** raise `limits.maxPayloadSize` from `256 KiB` to `>= 1 MiB` uncompressed, **(b)** apply the payload limit to **compressed** wire bytes (`~419 KiB/s` total @ 500 RPS), **(c)** raise/remove the default `5 POSTs/s` limiter (or make it per-route), or **(d)** proceed directly to **Fix 3** (duplicate spans `5 → 2` ev/req) first and re-measure?
2. Should `errors` stay batched on its `flushIntervalMs` (unless `batchSize === 1 || flushIntervalMs === 0`), or should `fatal` errors bypass the timer and flush immediately?
3. Should we register a `beforeExit` flush listener, or leave `exit` spool persistence as-is?
4. Do you approve `fix1-batching` as-is (and want me to adjust the rate limiter / `maxPayloadSize` before branching `fix2-reinit-guard`), or should I proceed to **Fix 2**?
