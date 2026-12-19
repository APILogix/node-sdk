# Fix 1 Results — Batching Storm, Log Flood, Byte Rate Limiter, and Lifecycle (`fix1-batching`)

- **Base commit:** `be13483` (clean Step 1 baseline measured in `C:/Users/vikas/AppData/Local/Temp/sdk-wt/be13483` with counter-only patch)
- **Host / Runtime:** Node `v26.15.1`, Windows 11, i5-13420H (12T), `Balanced` plan, single-host load gen. Phase 0 pre-flight **PASS** for byte-limiter rerun (`1k: 999.5 RPS, P95 2.88 ms`; `5k: 4,979.7 RPS, P95 11.57 ms`; host caveat: `BatteryStatus=1`, `FreePhysicalMemory=1.59 GB`, `Balanced` plan; first attempt aborted on 47–53% background CPU spike).
- **Harness:** `scratch/diag/bench-variant.mjs` via `scratch/diag/run-fix1-bench.mjs` (`5` alternating ON/OFF pairs × `15 s`, `VERIFY_IDS=1 SPAN_RATE=1`, empty temp `LOCALAPPDATA` per run).
- **Backend 4 MiB limit (pre- vs post-decompression):** Not specified in repo code or docs (`REMOTE_CONFIG_FIELD_REFERENCE.md:81,94` says only *"prevents HTTP 413"*). `limits-engine.ts:85` and `batch-manager.ts:429,450` enforce it on **uncompressed** bytes; fallback path checks `rawBuf.byteLength > maxPayloadBytes` before calling `compressGzip`.

## Resolved SDK Config (Final `fix1-batching`)
- **Defaults (`src/constants/defaults.ts:97-99`):** `traces`, `spans`, `requests` `batchSize` raised `500 → 2,000`; `flushIntervalMs: 5,000` unchanged. *(Benchmark stub `TEST_REMOTE_CONFIG` still sends `batchSize: 500`, `flushIntervalMs: 100`, `maxPayloadSize: 262,144` — testing clamp + deferral growth directly.)*
- **Local rate-limit constants (`src/transport/transport-router.ts:58-65`, NOT remote-configurable):**
  - `DEFAULT_MAX_BYTES_PER_SECOND = 10 * 1024 * 1024` (`10 MiB/s` uncompressed per transport, `ByteRateLimiter` sliding 1 s window).
  - Safety ceilings: `DEFAULT_MAX_POSTS_PER_ROUTE_PER_SECOND = 20`, `DEFAULT_MAX_GLOBAL_POSTS_PER_SECOND = 50`.
  - When deferred, `BatchManager` lets the batch grow up to `SAFETY_CEILINGS.batchSize` (`5,000` events) / `maxBatchBytes` (`1,048,576 B` uncompressed floor, `effectiveMaxPayloadBytes = 1,048,577`), **never dropping on rate limit**.
  - Non-immediate routes clamped from stub `100 ms` → `1,000 ms`; `errors` non-fatal batched on `flushIntervalMs`, fatal bypasses limiter with `5 / 10 s` cap.
- **Counters added:** cumulative uncapped `droppedByRoute`, `queueHighWaterMark`, and `rateLimitDeferrals` in `TransportRouter.getDebugState()`.
- **Lifecycle:** once-guarded `2 s` `beforeExit` flush; sync `process.on('exit')` spool unchanged. (`SIGTERM`/`SIGINT` sole-listener re-raise is updated on `fix2-reinit-guard`.)

## Before / After Table (Medians `[min..max]`, 5 Alternating Pairs × 15 s)

| Tier / Variant | Valid | ON RPS | POSTs/s (in-win / incl. drain) | POSTs / 1k req | Events / batch | Ev/req | P95 Δ vs plain (ms) | CPU Δ (us/req) | RSS Δ (MiB) | `mainElu` | `localFb` | Drops (all routes) | Warns |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **500 — `be13483`** | 5/5 | `499.73` `[499.67..499.87]` | `129.20` `[118.60..139.27]` / `129.07` `[118.67..138.93]` | `258.17` `[237.40..277.90]` | `19.37` `[17.99..21.06]` | `5.00` | `+13.15` `[10.17..15.19]` | `+2,333.7` `[2,165.3..2,379.6]` | `+344.9` `[330.0..358.8]` | `0.83` | `0` | `0` | `193` |
| **500 — `fix1` (prior: 5/rt, 20 glb)** | 5/5 | `499.87` `[499.67..499.93]` | `5.47` `[5.40..5.80]` / `5.67` `[5.60..6.07]` | `11.33` `[11.20..12.14]` | `441.12` `[411.87..446.31]` | `5.00` | `+5.94` `[5.27..7.74]` | `+1,834.3` `[1,596.0..2,121.2]` | `+376.9` `[327.1..399.6]` | `0.57` | `0` | `0` | `0` |
| **500 — `fix1` (final: 10 MiB/s, 20/rt, 50 glb)** | **5/5** | `499.80` `[499.60..499.93]` | **`5.80`** `[5.47..5.87]` / **`6.07`** `[5.67..6.07]` | **`12.13`** `[11.33..12.14]` | **`412.03`** `[411.92..441.12]` | **`5.00`** | `+7.32` `[6.87..7.55]` | `+1,766.9` `[1,577.5..1,898.1]` | **`+316.1`** `[297.0..355.6]` | `0.66` | `0` | **`0`** | **`0`** |
| **1k — `be13483`** | 5/5 | `776.93` `[701.93..988.87]` | `42.53` `[35.87..81.87]` / `40.80` `[34.73..78.73]` | `51.41` `[48.31..78.74]` | `97.26` `[63.50..103.50]` | `5.00` | `+537.31` `[176.60..646.98]` | `+1,737.0` `[1,357.4..1,825.7]` | `+396.7` `[360.6..420.9]` | `1.00` | `2,181` | `0` | `58` |
| **1k — `fix1` (prior: 5/rt, 20 glb)** | 0/5 | `998.87` `[998.13..999.67]` | `10.67` `[9.93..10.73]` / `11.40` `[10.67..11.47]` | `11.41` `[10.67..11.47]` | `415.44` `[414.32..445.02]` | `4.75` | `+77.48` `[64.45..131.51]` | `+1,318.7` `[1,257.2..1,407.8]` | `+349.1` `[341.1..383.0]` | `0.96` | `0` | `spans` dropped (`missingSpans=3,717`) | `13` |
| **1k — `fix1` (final: 10 MiB/s, 20/rt, 50 glb)** | **5/5** | **`994.00`** `[976.53..999.53]` | **`10.93`** `[10.80..11.67]` / **`11.13`** `[11.00..11.93]` | **`11.14`** `[11.00..11.93]` | **`448.92`** `[418.97..454.45]` | **`5.00`** | `+222.24` `[154.13..324.66]` | **`+1,400.1`** `[1,342.7..1,431.4]` | `+377.5` `[358.0..404.4]` | `1.00` | **`0`** `[0..297]` | **`0`** | **`0`** |

## Per-Route Drops, Queue High-Water Marks, Deferrals & Flush Reasons (Final `fix1`, Across 5 Runs)
- **500 RPS (`scratch/diag/fix1-v2/fix1-v2-batching-500.json`):**
  - Integrity: `unpaired=0, missingSpans=0, extraSpans=0, invalid=0, badTrace=0` (5/5 valid).
  - `droppedByRoute`: all `0`.
  - `queueHighWaterMark` (max over lifetime incl. 3 s @ 1k warmup): `spans=4,598, traces=1,336, requests=962` (all others `0`).
  - `rateLimitDeferrals` (sum across 5 runs): `spans=1` (all others `0`).
  - `flushReasons`: `traces`: `size=131`; `spans`: `size=221`; `requests`: `size=56, timer=19`.
- **1k RPS (`scratch/diag/fix1-v2/fix1-v2-batching-1000.json`):**
  - Integrity: `unpaired=0, missingSpans=0, extraSpans=0, invalid=0, badTrace=0` (5/5 valid).
  - `droppedByRoute`: all `0`.
  - `queueHighWaterMark` (max over lifetime incl. 3 s @ 1k warmup): `spans=4,596, traces=1,462, requests=1,236` (all others `0`).
  - `rateLimitDeferrals` (sum across 5 runs): `spans=41, traces=14, requests=3` (`58` total deferrals, `0` drops).
  - `flushReasons`: `traces`: `size=249, timer=1`; `spans`: `size=438`; `requests`: `size=145`.

## Pass / Fail Against Fix 1 Byte-Limiter Criteria
| Criterion | Result | Evidence |
|---|---|---|
| Byte limiter `10 MiB/s` + `20/rt` + `50` global (local constants) | **PASS** | `transport-router.ts:58-65`, `fix1-batching.test.ts` (15/15) |
| Deferred batches grow up to clamp max (`5,000` / `~1 MiB`), not `batchSize` | **PASS** | Verified in unit test (`maxBatchSize=5` flushed all `20` in 1 batch after deferral) |
| Default `batchSize=2,000` for `traces/spans/requests`, `flushIntervalMs=5,000` | **PASS** | `src/constants/defaults.ts:97-99` |
| `500 RPS` integrity (`0/0/0`), `0` drops, `POSTs/s <= ~6` | **PASS** | `5/5` valid, `0` drops, `5.80` in-win / `6.07` incl. drain (`P95 Δ +7.32 ms`, reported not gated) |
| `1k RPS` integrity (`0/0/0`), `0` drops | **PASS** | `5/5` valid, `0` drops, `58` deferrals, `10.93` in-win / `11.13` incl. drain (`P95 Δ +222.24 ms`, reported not gated) |
| Targeted Fix 1 tests (`65/65`) | **PASS** | `fix1-batching`, `transport-router`, `batch-manager`, `transport-event-queue`, `runtime-cleanup-regressions`, `partial-fix-regressions`, `batch-reset-flush`, `transport-resilience` |
| `SIGKILL` loss `<= 1` flush interval | **PASS** | Measured earlier on `fix1`: `~1.30 s` (`5 s` interval), `~0.86 s` (`1 s` clamped interval) |

## Files Changed in This Update
- `src/constants/defaults.ts` (`batchSize: 2000` for `traces`, `requests`, `spans`)
- `src/transport/transport-event-queue.ts` (`highWaterMark`, `getHighWaterMark()`)
- `src/transport/batch-manager.ts` (`ByteRateLimiter`, `deferredByRateLimit` growth to `5,000`, `rateLimitDeferrals`, `queueHighWaterMark`)
- `src/transport/transport-router.ts` (`10 MiB/s` byte limiter, `20/rt` + `50` global ceilings, uncapped `droppedByRoute`, `queueHighWaterMark`, `rateLimitDeferrals` in `getDebugState()`)
- `tests/unit/fix1-batching.test.ts` (3 new tests, 15 total)
- `perf-results/fix1-batching.md`
