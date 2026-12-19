# Fix 1 Results — Batching Storm, Log Flood, Rate Limiters, and Lifecycle (`fix1-batching`)

- **Base commit:** `be13483` (clean Step 1 baseline measured in `C:/Users/vikas/AppData/Local/Temp/sdk-wt/be13483` with counter-only patch)
- **Host / Runtime:** Node `v26.15.1`, Windows 11, i5-13420H (12T), AC power, `Balanced` plan, single-host load gen (Phase 0 pre-flight PASS: `1k: 999.9 RPS, P95 1.96 ms`; `5k: 4,964.8 RPS, P95 7.57 ms`)
- **Harness:** `scratch/diag/bench-variant.mjs` via `scratch/diag/run-fix1-bench.mjs` (`5` alternating ON/OFF pairs × `15 s`, `VERIFY_IDS=1 SPAN_RATE=1`, empty temp `LOCALAPPDATA` per run)

## Backend 4 MiB Limit (Pre- vs Post-Decompression)
- **Not specified in repo code or docs.** `REMOTE_CONFIG_FIELD_REFERENCE.md:81,94` documents `maxPayloadSize: 4194304` (4 MB) only as *"Maximum size of an HTTP transmission batch in bytes ... Prevents HTTP 413 Payload Too Large responses from backend gateways."* Both `src/core/limits-engine.ts:85` and `src/transport/batch-manager.ts:429,450` conservatively enforce it on **uncompressed** JSON bytes (and the fallback path in `batch-manager.ts:450` now checks `rawBuf.byteLength > maxPayloadBytes` before calling `compressGzip`, never gzipping just to measure size).

## Resolved SDK Config (Updated per Owner Decisions 1–3)
- **Rate limiters:** per-route default **`5 POSTs/s`**, global ceiling **`20 POSTs/s`** (`PostRateLimiter` defers and lets batches grow up to event/byte caps; **never drops on rate limit**). Explicit `flush()`/`shutdown()` bypass the limiter.
- **Byte cap:** `MIN_MAX_BATCH_BYTES = 1,048,576` (`1 MiB` uncompressed floor). For `TEST_REMOTE_CONFIG` (`maxPayloadSize = 262,144`), `maxBatchBytes` is raised to `1,048,576` (`effectiveMaxPayloadBytes = 1,048,577`, logged once as `maxBatchBytes_raised_to_floor`). Defaults in `src/constants/defaults.ts` remain `batchSize: 500 / flushIntervalMs: 5000 / maxPayloadSize: 4,194,304`.
- **Flush interval clamp:** non-immediate routes clamped from stub `100 ms` → **`1,000 ms`** (`flushIntervalMs_below_min`).
- **Errors:** non-fatal errors batch on `flushIntervalMs` (immediate only if `flushIntervalMs === 0 || maxBatchSize === 1`). **Fatal errors** flush immediately, bypass the per-route limiter, and have their own **`5 per 10 s`** cap.
- **Lifecycle:** added `registerBeforeExitFlushHandler()` (once-guard, `2 s` timeout); updated `SIGTERM`/`SIGINT` handlers to flush **without calling `process.exit()`** and without overriding existing handlers (note: updated `tests/unit/p1-2-signal-handlers.test.ts:51-71` accordingly); synchronous `process.on('exit')` spool persistence unchanged.

## Before / After Table (Medians `[min..max]`, 5 Alternating Pairs × 15 s)

| Tier / Variant | Valid | ON RPS | POSTs/s (in-win / total) | POSTs / 1k req | Events / batch | Ev/req | P95 Δ vs plain (ms) | CPU Δ (us/req) | RSS Δ (MiB) | `mainElu` | `localFb` | Warns (drop) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **500 RPS — `be13483`** | 5/5 | `499.73` `[499.67..499.87]` | `129.20` `[118.60..139.27]` / `129.07` `[118.67..138.93]` | `258.17` `[237.40..277.90]` | `19.37` `[17.99..21.06]` | `5.00` | `+13.15` `[10.17..15.19]` | `+2,333.7` `[2,165.3..2,379.6]` | `+344.9` `[330.0..358.8]` | `0.83` | `0` | `193` (`0`) |
| **500 RPS — `fix1` (initial shared 5/s, 256 KiB)** | 0/5 | `499.87` `[499.80..499.93]` | `5.00` / `10.07` `[9.53..10.53]` | `20.14` `[19.07..21.07]` | `152.00` `[146.19..153.72]` | `3.00` | `+7.70` `[6.40..8.21]` | `+1,705.0` `[1,564.7..1,924.0]` | `+332.5` `[329.7..347.7]` | `0.64` | `0` | `15` (`15`) |
| **500 RPS — `fix1` (amended: 5/route, 20 global, 1 MiB)** | **5/5** | `499.87` `[499.67..499.93]` | **`5.47`** `[5.40..5.80]` / **`5.67`** `[5.60..6.07]` | **`11.33`** `[11.20..12.14]` | **`441.12`** `[411.87..446.31]` | **`5.00`** | **`+5.94`** `[5.27..7.74]` | **`+1,834.3`** `[1,596.0..2,121.2]` | `+376.9` `[327.1..399.6]` | **`0.57`** | `0` | **`0` (`0`)** |
| **1k RPS — `be13483`** | 5/5 | `776.93` `[701.93..988.87]` | `42.53` `[35.87..81.87]` / `40.80` `[34.73..78.73]` | `51.41` `[48.31..78.74]` | `97.26` `[63.50..103.50]` | `5.00` | `+537.31` `[176.60..646.98]` | `+1,737.0` `[1,357.4..1,825.7]` | `+396.7` `[360.6..420.9]` | `1.00` | `2,181` | `58` (`0`) |
| **1k RPS — `fix1` (amended: 5/route, 20 global, 1 MiB)** | **0/5**\* | **`998.87`** `[998.13..999.67]` | `10.67` `[9.93..10.73]` / `11.40` `[10.67..11.47]` | `11.41` `[10.67..11.47]` | `415.44` `[414.32..445.02]` | `4.75` | **`+77.48`** `[64.45..131.51]` | **`+1,318.7`** `[1,257.2..1,407.8]` | **`+349.1`** `[341.1..383.0]` | `0.96` | **`0`** | `13` (`13`) |

*\*At `1k RPS`, `unpaired=0` and `extraSpans=0`; ONLY `spans` dropped (`missingSpans=3,717 [3,402..4,053]`) because `spans` produces `3,000 ev/s` (`1k × 3`) while `batchSize=500 × 5 POSTs/s per route = 2,500 spans/s` (`flushTotals` across 75 s: `spans=372` = `4.96 POSTs/s`). Fix 3 removes duplicate standalone spans.*

## Flush-Reason Totals (Amended Fix 1, Across 5 Runs)
- **`500 RPS`:** `traces`: `size=125`; `spans`: `size=220`; `requests`: `size=48, timer=26` (`other=0`, `bytes=0`, `0` drops, `0` warnings; `wireB/req`: `858.3 → 651.1 B`).
- **`1k RPS`:** `traces`: `size=263`; `spans`: `size=372, timer=1`; `requests`: `size=145` (`other=0`, `bytes=0`).

## Pass / Fail Against Fix 1 Success Criteria
| Criterion | Result | Evidence |
|---|---|---|
| `POSTs/s` at `500 RPS <= ~6` | **PASS** | `5.47` in-window / `5.67 [5.60..6.07]` total incl. drain (`22.8×` drop from `129.07`) |
| `P95 Δ` at `500 RPS < +2 ms` | **FAIL** | `+5.94 ms [5.27..7.74]` (improved `-7.21 ms` / `-54.8%` from `+13.15 ms`) |
| Integrity (`VERIFY_IDS=1 SPAN_RATE=1`) | **PASS @ 500 / FAIL @ 1k** | `0/0/0` on 5/5 runs @ `500`; `spans` `missingSpans=3,717` @ `1k` (per-route `5/s × 500 = 2,500 spans/s < 3,000 spans/s`) |
| No new test failures | **PASS** | Targeted amendment suite `52/53` + `fix1-batching` `12/12` + `crash-semantics` + `p1-2-signal-handlers` pass (full suite re-run on `fix2-reinit-guard`) |
| `SIGKILL` loss `<= 1` flush interval | **PASS** | Measured on initial `fix1`: `~1.30 s` (`5 s` interval), `~0.86 s` (`1 s` clamped interval) |

## Files Changed in Amendment
- `src/transport/transport-event-queue.ts` (`hasCritical()`)
- `src/transport/batch-manager.ts` (`PostRateLimiter` windowMs + `canAcquire`, per-route + global atomic check, fatal bypass with `5 / 10 s` cap, skip gzip when oversized on fallback path)
- `src/transport/transport-router.ts` (per-route `5/s` + global `20/s` + fatal `5/10s`, `MIN_MAX_BATCH_BYTES = 1 MiB`)
- `src/core/lifecycle.ts` + `src/core/init.ts` (`registerBeforeExitFlushHandler` once-guard + `2 s` timeout, `SIGTERM`/`SIGINT` without `process.exit()`)
- `tests/unit/fix1-batching.test.ts` (12 tests total) + `tests/unit/p1-2-signal-handlers.test.ts`
