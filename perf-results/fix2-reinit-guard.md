# Fix 2 Results — SDK-Owned Instrumentation Re-Init Guard, Signal Re-Raise, `undici` Marker & CI Matrix (`fix2-reinit-guard`)

- **Parent branch / commit:** `fix1-batching` @ `bc88a68` (base: `be13483`). Rebased prior `effd561` onto `bc88a68` and added Items 6–8.
- **Host / Runtime:** Node `v26.15.1`, Windows 11, i5-13420H (12T), `Balanced` plan, single-host load gen.
  - Current session host load during v2 tests: `FreeRAM_GB=2.41 / 15.64`, `BatteryStatus=2` (AC), `CpuUtil=47.9%` (bare `import('./dist-tests/src/core/init.js')` took `13 s`).
  - Prior `effd561` `500 RPS` session passed Phase 0 pre-flight (`1k: 999.1 RPS, P95 1.67 ms`; `5k: 4,996.5 RPS, P95 5.35 ms`).
- **Changes (cumulative on `fix2-reinit-guard` vs `fix1-batching` `bc88a68`):**
  1. **`http` / `express` re-init guard (`effd561`):** Replaced private shimmer `__wrapped` checks with SDK-owned `Symbol.for('lynktrace.instrumented')` tracked in `instrumentedTargets`, set on registration and cleared in `clearInstrumentedMarkers()` inside `resetAutoInstrumentations()`. Fixes `simplified-remote-config.test.ts:332`.
  2. **Item 6 — `SIGTERM`/`SIGINT` sole-listener re-raise (`src/core/lifecycle.ts`):** If other listeners exist, flush (`2 s`), remove SDK listener, return without `process.exit()` or touching host listeners. If SDK is the sole listener (`process.listenerCount(signal) === 0` after `resetSignalHandlers()`), call `process.kill(process.pid, signal)`.
     - **Platform note:** On POSIX/Linux, re-raising `SIGTERM` yields signal `'SIGTERM'` / shell exit code `143`. On Windows (`win32`), libuv implements `process.kill(process.pid, 'SIGTERM')` via `TerminateProcess(pid, 1)`, yielding `{ code: 1, signal: null }`.
     - Tests updated: `tests/unit/sec-01-signal-safety.test.ts` (restored sole-listener re-raise test + added has-other-handlers test verifying `hostCalled=1, exitCalled=false, count=1, sameFn=true`) and `tests/unit/p1-2-signal-handlers.test.ts` (mocks `process.kill` to verify `{ pid: process.pid, signal: 'SIGTERM' }` with `exitCalled=false`).
  3. **Item 7 — `undici` SDK-owned marker (`src/instrumentation/auto-instrument.ts`):** Replaced `diagnostics_channel('undici:request:create').hasSubscribers` guard with `Symbol.for('lynktrace.instrumented')` on `dc.channel('undici:request:create')`, cleared in `clearInstrumentedMarkers()`. Added reset-then-re-init test with an active external subscriber (`hasSubscribers === true`) in `tests/unit/fix2-reinit-guard.test.ts` (4/4 tests).
  4. **Item 8 — CI matrix (`.github/workflows/ci.yml`):** Added `'26.x'` to both `test` (lint, build, unit, integration, release config, runtime contract) and `runtime-contract` matrices alongside `'20.19.0'`, `'22.12.0'`, and `'24.x'` (plus unsupported versions in `runtime-contract`). Note: `push.branches` trigger does not include `fix2-reinit-guard`; CI runs on PRs, `workflow_call`, and listed branches.

## Test Results per Supported Node Major (`package.json` `engines: ">=20.19.0 <21 || >=22.12.0"`)
| Node Version | Status | Evidence |
|---|---|---|
| **`v26.15.1`** (prior `effd561`, idle host) | **PASS — `998 / 998`** (`891/891` unit `237.9 s`, `107/107` integration `149.2 s`, `0` failed) | `scratch/diag/fix2/unit.tap`, `scratch/diag/fix2/integration.tap` |
| **`v26.15.1`** (v2 full pass, loaded host) | **`979 / 1,003`** (`892/896` unit `600.1 s`, `87/107` integration `406.1 s`; `24` failed — **all** `init()` `3,000 ms` timeouts or cascading) | `scratch/diag/fix2-v2/unit.tap`, `scratch/diag/fix2-v2/integration.tap` |
| **`v26.15.1`** (v2 reruns of 11 failed files) | **`1,002 / 1,003`** across targeted reruns (`896/896` unit, `106/107` integration; `public-telemetry-metadata.test.js` still hit `init()` `3,000 ms` timeout) | `task-1114.log` (`51/56`), `task-1130.log` (`13/17`), `task-1149.log` (`9/10`), `task-1163.log` (`0/1`) |
| `20.19.0` | **NOT RUN** (not installed locally; CI NOT RUN) | `.github/workflows/ci.yml:22,58` |
| `22.12.0` | **NOT RUN** (not installed locally; CI NOT RUN) | `.github/workflows/ci.yml:22,58` |
| `24.x` | **NOT RUN** (not installed locally; CI NOT RUN) | `.github/workflows/ci.yml:22,58` |

- **Fix 2 targeted suites inside `scratch/diag/fix2-v2/unit.tap`:**
  - `Fix 2: SDK-owned instrumentation re-init guard` (`ok 47`, 4/4 incl. `undici` marker test)
  - `P1-2: Signal handling evaluated at signal time` (`ok 77`, 3/3)
  - `SEC-01: SIGTERM/SIGINT Graceful Shutdown & Deployment Safety` (`ok 162`, 4/4)
  - `simplified-remote-config.test.ts:332` (`ok 9 - selectively excludes disabled libraries...`)
- **Contract / package checks (`task-1196.log`, exit `0`):**
  - `npm run test:runtime`: `Runtime contract OK on v26.15.1: 12 lazy exports; ESM/CJS registration verified`
  - `node scripts/verify-sdk-events.mjs`: `Schema coverage verified for trace, request, span, error, log, message, metric, profile, cron_checkin`
  - `node scripts/verify-package.mjs`: `prepack check ok — @lynktrace/node@3.3.4, 338 .js files, ESM + CJS present`
- **Diagnosis of `public-telemetry-metadata.test.js` failure (`task-1149.log`, `task-1163.log`):**
  - `init()`'s `3,000 ms` wall-clock timeout covers **both** `/v1/init` AND `activateSDK(...)` (including inspector profiling connect and all 17 auto-instrumentations — unchanged count `17`).
  - Even on an idle host (`scratch/diag/fix2/integration.tap:2231`), this test took `2,390.5 ms` (~`610 ms` margin).
  - Under current host load (`FreeRAM_GB=2.41`, `CpuUtil=47.9%`, suite runtimes `2.5–2.7×` slower), it ran in `6,128.7 ms` / `7,006.9 ms` (`full-lifecycle` ran in `8,434.2 ms` vs `3,567.0 ms` idle) and `init()` timed out right after `[FeatureController] Started subsystem: crons`, entering dormant state so `startProfile()` returned `false`. `initTimeoutMs` was **not** weakened.

## Before / After Table (`500 RPS`, Medians `[min..max]`, 5 Alternating Pairs × 15 s)

> **Note:** `500 RPS` was **NOT re-run** after the Items 6–8 edits (host at `47.9%` CPU / `2.41 GB` free RAM; Items 6–8 touch only signal exit, `undici` init marker, and CI YAML). The `fix2 (effd561)` row is from the prior run against `fix1 (060453e)`.

| Variant | Valid | ON RPS | POSTs/s (in-win / incl. drain) | POSTs / 1k req | Events / batch | P95 Δ vs plain (ms) | CPU Δ (us/req) | RSS Δ (MiB) | `mainElu` | `localFb` | Warns (drop) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **`be13483` (base)** | 5/5 | `499.73` `[499.67..499.87]` | `129.20` `[118.60..139.27]` / `129.07` `[118.67..138.93]` | `258.17` `[237.40..277.90]` | `19.37` `[17.99..21.06]` | `+13.15` `[10.17..15.19]` | `+2,333.7` `[2,165.3..2,379.6]` | `+344.9` `[330.0..358.8]` | `0.83` | `0` | `193` (`0`) |
| **`fix1` (`bc88a68`, final)** | 5/5 | `499.80` `[499.60..499.93]` | `5.80` `[5.47..5.87]` / `6.07` `[5.67..6.07]` | `12.13` `[11.33..12.14]` | `412.03` `[411.92..441.12]` | `+7.32` `[6.87..7.55]` | `+1,766.9` `[1,577.5..1,898.1]` | `+316.1` `[297.0..355.6]` | `0.66` | `0` | `0` (`0`) |
| **`fix2` (`effd561`, pre-Items 6–8)** | 5/5 | `499.73` `[499.67..499.87]` | `5.80` `[5.47..5.80]` / `6.07` `[5.67..6.07]` | `12.13` `[11.34..12.13]` | `412.03` `[412.03..441.00]` | `+6.48` `[6.19..7.41]` | `+1,702.3` `[1,440.2..1,890.3]` | `+339.9` `[318.2..385.9]` | `0.60` | `0` | `0` (`0`) |

- **Items 6–8 `500 RPS` benchmark:** `NOT RUN`.

## Pass / Fail Against Fix 2 Criteria
| Criterion | Result | Evidence |
|---|---|---|
| `http`/`express` SDK-owned marker + `simplified-remote-config.test.ts:332` | **PASS** | `fix2-reinit-guard` 4/4, `simplified-remote-config.test.ts:332` PASS (`scratch/diag/fix2-v2/unit.tap`) |
| Item 6: `SIGTERM`/`SIGINT` sole-listener re-raise + has-other-handlers tests | **PASS** | `sec-01-signal-safety` 4/4 (`win32` code `1`; POSIX `SIGTERM`/`143`), `p1-2-signal-handlers` 3/3 |
| Item 7: `undici` SDK marker replacing `hasSubscribers` + reset-then-re-init test | **PASS** | `src/instrumentation/auto-instrument.ts`, `fix2-reinit-guard.test.ts` (4/4) |
| Full single-pass suite on `v26.15.1` (Items 6–8) | **INCOMPLETE (host load)** | `979/1,003` full pass (`24` `init()` `3,000 ms` timeouts); `1,002/1,003` across reruns (`public-telemetry-metadata.test.js` still timed out on cold `init()` at `47.9%` CPU / `2.41 GB` free RAM). Prior `effd561` passed `998/998` cleanly when idle. |
| Item 8: CI matrix on Node `20.19`, `22.12`, `24`, `26` | **CONFIG UPDATED / CI NOT RUN** | `.github/workflows/ci.yml:22,58` updated; not pushed, not run remotely or locally (`20/22/24` not installed) |
| Contract / package checks (`test:runtime`, `verify-sdk-events`, `verify-package`) | **PASS** | Exit `0` (`task-1196.log`) |

## Files Changed on `fix2-reinit-guard` (vs `fix1-batching` `bc88a68`)
- `src/instrumentation/auto-instrument.ts` (`LYNKTRACE_INSTRUMENTED` marker for `http`, `express`, `undici`)
- `src/core/lifecycle.ts` (sole-listener re-raise via `process.kill(process.pid, signal)`)
- `.github/workflows/ci.yml` (added `'26.x'` to `test` and `runtime-contract` matrices)
- `tests/unit/fix2-reinit-guard.test.ts` (4 tests incl. `undici` reset-then-re-init)
- `tests/unit/sec-01-signal-safety.test.ts` (sole-listener re-raise + has-other-handlers tests)
- `tests/unit/p1-2-signal-handlers.test.ts` (sole-listener `process.kill` assertion)
- `perf-results/fix2-reinit-guard.md`

## Not Fixed (Out of Scope)
- Fix 3 (duplicate standalone spans) and Fix 4 (`markFinalized`/`.shift()`, `classifyEvent` caching) — **NOT started**.
- `init()`'s `3,000 ms` wall-clock timeout currently covers both `/v1/init` HTTP and all of `activateSDK(...)`, leaving tight headroom (`~610 ms`) for `public-telemetry-metadata.test.js` even on an idle host (and failing under CPU/RAM pressure).
- `ci.yml` `push.branches` filter does not match feature branch names like `fix2-reinit-guard` (only runs via PR, `workflow_call`, or listed branches).
- `TEST_REMOTE_CONFIG` still supplies `batchSize: 500`, `flushIntervalMs: 100`, `maxPayloadSize: 262,144` (clamped at runtime).
- All explicitly out-of-scope items (`eventEmitterPatch`, double-ALS, `assembleWire`, `MAX_GENERAL_JOBS`, lazy imports, OTel replacement).

## Open Questions for Owner
1. Re-run the single-pass `1,003`-test suite (and optionally `500 RPS` sanity check) on an idle host or via CI PR to clear `public-telemetry-metadata.test.js` and verify Node `20.19.0`, `22.12.0`, `24.x`, and `26.x`?
2. Should `init()`'s `initTimeoutMs` budget be separated from local `activateSDK(...)` module/inspector startup (separate follow-up)?
3. Ready to approve `fix1-batching` (`bc88a68`) and `fix2-reinit-guard`, and authorize **Fix 3 Step 0 (read-only consumer inventory)**?
