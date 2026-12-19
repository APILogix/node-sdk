# Fix 2 Results — SDK-Owned Instrumentation Re-Init Guard (`fix2-reinit-guard`)

- **Parent branch / commit:** `fix1-batching` @ `060453e` (base: `be13483`)
- **Host / Runtime:** Node `v26.15.1`, Windows 11, i5-13420H (12T), AC power, `Balanced` plan, single-host load gen (Phase 0 pre-flight PASS: `1k: 999.1 RPS, P95 1.67 ms`; `5k: 4,996.5 RPS, P95 5.35 ms`)
- **Root cause fixed:** `src/instrumentation/auto-instrument.ts:588-616` checked private shimmer markers (`http.request.__wrapped`, `http.get.__wrapped`, `https.request.__wrapped`, `app.use.__wrapped`, `app.handle.__wrapped`), which remain truthy after `resetAutoInstrumentations()` on Node `v26.15.1`, causing re-init to skip `http` (`simplified-remote-config.test.ts:332`).
- **Change:** Replaced those checks with SDK-owned `Symbol.for('lynktrace.instrumented')` tracked in `instrumentedTargets` (set in `safeRegister()` on registration, deleted in `clearInstrumentedMarkers()` inside `resetAutoInstrumentations()`). Also updated `tests/unit/sec-01-signal-safety.test.ts` (caught by full suite: it spawned a child keeping `setInterval` alive expecting `SIGTERM` to call `process.exit(143)`, contradicting Fix 1 Decision 3).

## Test Results per Supported Node Major (`package.json` `engines: ">=20.19.0 <21 || >=22.12.0"`)
| Node Version | Status | Evidence |
|---|---|---|
| **`v26.15.1`** (installed) | **PASS — `998 / 998`** (`891/891` unit, `107/107` integration, `0` failed, `0` skipped, `0` todo) | `scratch/diag/fix2/unit.tap`, `scratch/diag/fix2/integration.tap` |
| `20.x` (`>=20.19.0 <21`) | **NOT RUN** (not installed on host) | Only `C:\Program Files\nodejs\node.exe` (`v26.15.1`); no `nvm`/`fnm`/`volta` |
| `22.x` (`>=22.12.0`) | **NOT RUN** (not installed on host) | Same as above |
| `24.x` | **NOT RUN** (not installed on host) | Same as above |

- **New Fix 2 tests (`tests/unit/fix2-reinit-guard.test.ts`, 3/3 pass):** double-init idempotency, reset-then-re-init with stale `http.request.__wrapped = true`, and bootstrap → hot-reload upgrade → reset → re-init.
- **Previously failing test:** `simplified-remote-config.test.ts:332` (`selectively excludes disabled libraries with { enabled: true, disabled: ["redis", "bullmq"] }`) **PASS** (`89.7 ms`).
- **Contract / package checks:** `npm run test:runtime` exit `0` (`12 lazy exports`), `verify-sdk-events.mjs` exit `0` (`9` event types), `verify-package.mjs` exit `0` (`338 .js files, ESM + CJS present`).

## Resolved SDK Config (`500 RPS` Check)
- Identical to amended `fix1-batching`: `maxPostsPerRoutePerSecond = 5`, `maxGlobalPostsPerSecond = 20`, `maxBatchBytes = 1,048,576` (`maxPayloadBytes = 1,048,577`, clamped from `262,144`), non-immediate `flushIntervalMs = 1,000` (clamped from stub `100 ms`), `traces/spans/requests` `batchSize = 500`.

## Before / After Table (`500 RPS`, Medians `[min..max]`, 5 Alternating Pairs × 15 s)

| Variant | Valid | ON RPS | POSTs/s (in-win / total) | POSTs / 1k req | Events / batch | P95 Δ vs plain (ms) | CPU Δ (us/req) | RSS Δ (MiB) | `mainElu` | `localFb` | Warns (drop) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **`be13483` (base)** | 5/5 | `499.73` `[499.67..499.87]` | `129.20` `[118.60..139.27]` / `129.07` `[118.67..138.93]` | `258.17` `[237.40..277.90]` | `19.37` `[17.99..21.06]` | `+13.15` `[10.17..15.19]` | `+2,333.7` `[2,165.3..2,379.6]` | `+344.9` `[330.0..358.8]` | `0.83` | `0` | `193` (`0`) |
| **`fix1-batching` (`060453e`)** | 5/5 | `499.87` `[499.67..499.93]` | `5.47` `[5.40..5.80]` / `5.67` `[5.60..6.07]` | `11.33` `[11.20..12.14]` | `441.12` `[411.87..446.31]` | `+5.94` `[5.27..7.74]` | `+1,834.3` `[1,596.0..2,121.2]` | `+376.9` `[327.1..399.6]` | `0.57` | `0` | `0` (`0`) |
| **`fix2-reinit-guard`** | **5/5** | `499.73` `[499.67..499.87]` | `5.80` `[5.47..5.80]` / `6.07` `[5.67..6.07]` | `12.13` `[11.34..12.13]` | `412.03` `[412.03..441.00]` | `+6.48` `[6.19..7.41]` | `+1,702.3` `[1,440.2..1,890.3]` | `+339.9` `[318.2..385.9]` | `0.60` | `0` | `0` (`0`) |

- **Integrity (`VERIFY_IDS=1 SPAN_RATE=1`):** `unpaired=0, missingSpans=0, extraSpans=0, invalid=0, badTrace=0` on 5/5 runs (`5.00` ev/req).
- **Flush reasons (sum across 5 runs):** `traces`: `size=130`; `spans`: `size=220`; `requests`: `size=52, timer=23` (`other=0`, `bytes=0`).
- **1k RPS:** `NOT RUN` for Fix 2 (per instructions: *"This fix does not need the full perf matrix; run the 500 RPS tier once to confirm no perf change"*).

## Pass / Fail Against Fix 2 Success Criteria
| Criterion | Result | Evidence |
|---|---|---|
| Full suite on `v26.15.1` (`982/982` + new tests) | **PASS** | `998 / 998` (`891/891` unit, `107/107` integration; `0` failures) |
| No regressions on other Node majors (`engines`) | **NOT RUN** | Node `20.x` / `22.x` / `24.x` are not installed on this host (should run in CI) |
| `500 RPS` check shows no perf regression vs `fix1-batching` | **PASS** | All ranges overlap (`P95 Δ`: `+6.48 [6.19..7.41]` vs `+5.94 [5.27..7.74]`; `CPU Δ`: `+1,702` vs `+1,834 us/req`; `RSS Δ`: `+339.9` vs `+376.9 MiB`) |

## Files Changed
- `src/instrumentation/auto-instrument.ts` (`LYNKTRACE_INSTRUMENTED` symbol, `instrumentedTargets` Set, `getMarkerTargets`, `markModuleInstrumented`, `clearInstrumentedMarkers`, updated `isModuleAlreadyInstrumented`, `safeRegister`, `resetAutoInstrumentations`)
- `tests/unit/fix2-reinit-guard.test.ts` (3 new tests)
- `tests/unit/sec-01-signal-safety.test.ts` (updated `SIGTERM` sole-handler test to match Fix 1 Decision 3: no `process.exit()`)
- `perf-results/fix2-reinit-guard.md`

## Not Fixed (Out of Scope)
- Node `undici` guard (`auto-instrument.ts:595-603`) still checks `diagnostics_channel('undici:request:create').hasSubscribers` (unrelated to `http`/`express` and `simplified-remote-config.test.ts:332`).
- `TransportRouter.dropped` array cap of `500` (`transport-router.ts:499`).
- Fix 3 (duplicate standalone spans) and Fix 4 (`markFinalized`/`.shift()`, `classifyEvent` caching) — not started.
- All explicitly out-of-scope items (`eventEmitterPatch`, double-ALS, `assembleWire`, `MAX_GENERAL_JOBS`, lazy imports, OTel replacement).

## Open Questions for Owner
1. Should `sec-01-signal-safety.test.ts` stay aligned with Decision 3 (no `process.exit()`), or do you want a separate opt-in for container PID-1 exit-on-SIGTERM?
2. Since only Node `v26.15.1` is installed locally, are you comfortable validating Node `20.19+` / `22.12+` / `24.x` in CI?
3. For **Fix 3 (`fix3-duplicate-spans`)**, when you say **"continue"**, I will start **Step 0 (read-only)** to inventory every standalone `span` consumer in this repo before proposing any change. Ready to approve `fix2-reinit-guard` and proceed?
