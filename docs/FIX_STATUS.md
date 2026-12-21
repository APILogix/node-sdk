# Fix Status Summary (`release-candidate/all-fixes`)

- **Branch:** `release-candidate/all-fixes` (branched from `fix-activate-timeout` @ `5a86b25`).
- **Code/test commit verified in CI:** **`846b3718778480f2b2604eedaddc28678ea2672d`** (CI run **`50748875823`**, `origin/dev/release-candidate-all-fixes` — green on `npm ci`, lint, build, unit, integration across `20.19.0 / 22.12.0 / 24.x / 26.x`, and `6/6` runtime contract).
- **Prior `fix-activate-timeout` docs head verified in CI:** **`5a86b25512b4a7bda467a8e15a0dff8fc3b4a268`** (CI run **`50656089276`**, `origin/dev/fix-activate-timeout` — green on `npm ci`, lint, build, unit, integration across `20.19.0 / 22.12.0 / 24.x / 26.x`, and `6/6` runtime contract).
- **Prior integration head verified in CI:** **`83d30c5133b53e9e35897dca1b2288346a32a5f4`** (CI run **`50650798570`**, `origin/dev/integration-all-fixes` — green on `npm ci`, lint, build, unit, integration across `20.19.0 / 22.12.0 / 24.x / 26.x`, and `6/6` runtime contract).
- **Temporary flake branch:** `origin/flake-check-tmp` has been **deleted** after recording run `50654779831` results in Section 3 below.
- **Scope exclusion:** `Release endpoints and runtime contract` and `Package integrity (tarball ships runtime code)` are **blocked on domain (not addressed)**.
- **No end-to-end performance claims are made from the Windows host.**

---

## 1. Per-Fix Status Table

| Item | What it fixed | Branch & commit(s) on combined head | Tests covering it & result | CI result (20.19 / 22.12 / 24 / 26) | Measured effect (source file) | Status | What remains |
|---|---|---|---|---|---|---|---|
| **Fix 1 batching** | Removed `MIN_BATCH_SIZE` flush trigger, reset `firstQueuedAt`, added clamps, `10 MiB/s` byte limiter + `20/rt` + `50` global ceilings, `batchSize: 2000` defaults, `costGovernor` warn rate-limit, `beforeExit` / signal flush | `fix1-batching` (`82d6ff6`, `060453e`, `bc88a68`) | `fix1-batching.test.ts`, `transport-router.test.ts`, `batch-manager.test.ts`, `transport-event-queue.test.ts`, `partial-fix-regressions.test.ts`, `runtime-cleanup-regressions.test.ts`, `batch-reset-flush.test.ts`, `transport-resilience.test.ts` — passed on `6350b07` (`128/128` suite); not re-run locally on `a4580f1` (host starved) | PASS / PASS / PASS / PASS (run `50654622498`) | Structural counts only (Windows, provisional): `500 RPS` `POSTs/1k req` `258.17 → 12.13`, `events/batch` `19.37 → 412.03`, `warns` `193 → 0`, `drops=0`; `1k RPS` `POSTs/1k req` `51.41 → 11.14`, `drops=0` (`perf-results/fix1-batching.md`) | **Done** | Validate E2E perf on dedicated Linux rig (`docs/linux-bench-rig.md`) |
| **Fix 2 re-init guard** | Replaced private `__wrapped` and `undici` `hasSubscribers` checks with `Symbol.for('lynktrace.instrumented')`; added sole-listener `SIGTERM`/`SIGINT` re-raise and Node `26.x` CI matrix | `fix2-reinit-guard` (`effd561`, `947b50d`) | `fix2-reinit-guard.test.ts`, `simplified-remote-config.test.ts`, `sec-01-signal-safety.test.ts`, `p1-2-signal-handlers.test.ts`, `crash-semantics.test.ts` — passed on `6350b07`; not re-run locally on `a4580f1` (host starved) | PASS / PASS / PASS / PASS (run `50654622498`) | not measured | **Done** | None in SDK |
| **Fix 2b (OTel collision, IMDS probe)** | Preserved third-party OTel `HttpInstrumentation` wrapper detection alongside SDK marker; suppressed tracing on Azure IMDS `fetch` during `init()`; held `/api/v1/errors` in `crash-semantics` SIGTERM test | `fix2-reinit-guard` (`8fc6e74`, `2b74afa`, `6eff92f`) | `p0-3-otel-provider-collision.test.ts`, `fix2-reinit-guard.test.ts`, `crash-semantics.test.ts` — passed on `6350b07`; not re-run locally on `a4580f1` (host starved) | PASS / PASS / PASS / PASS (run `50654622498`) | not measured | **Done** | None in SDK |
| **Timers and `.unref()` review** | Removed `.unref()` from bounded deadline/delay timers (`init`, `lifecycle`, `remote-config-client`, `connection-manager`); cleared `post()` timer on sync errors; aborted backoff delay on deadline; baseline-relative `<= 250 ms` exit test + 5 s leak negative test | `fix2-reinit-guard` (`2b74afa`), `fix-timers-and-ingest-origin` (`33526c9`), `integration/all-fixes` (`6350b07`) | `timer-cleanup-exit.test.ts` — **PASS 4/4 locally on `a4580f1`** | PASS / PASS / PASS / PASS (run `50654622498`) | not measured | **Done** | None in SDK |
| **Fix 3 duplicate spans** | Defaulted `sampling.spans` to `0`, kept `/api/v1/spans` route & schema, emitted late spans standalone (`lateSpansEmitted`), bypassed head sampling for `tailSampled` traces, raised trace normalize/scrub budgets to `250k` nodes / `4 MiB` (`truncatedTraceNodes`, `truncatedSpans`) | `fix3-duplicate-spans` (`0ef7fee`, `5707065`) | `fix3-duplicate-spans.test.ts`, `public-telemetry-metadata.test.ts` — passed on `6350b07`; not re-run locally on `a4580f1` (host starved) | PASS / PASS / PASS / PASS (run `50654622498`) | Volume & unit memory only (Windows, provisional): `events/req` `5.00 → 2.00`, `raw B/req` `8,253.8 → 3,264.0` (`-60.5%`), `wire B/req` `653.6 → 307.8` (`-52.9%` @ 500 RPS); 5k-span RSS Δ `+16.39 MiB` realistic / `+39.33 MiB` heavy / `+163.27 MiB` worst-case (`perf-results/fix3-duplicate-spans.md`) | **Done but needs server or backend change** | Stop sending `sampling.spans: 1` from config compiler after per-project diff, billing check at `2 events/req`, and backend `attributes.aiResponse` → `ai_response` mapping (`docs/RELEASE_BLOCKERS.md`) |
| **Fix 4 cheap CPU** | Replaced O(N) `.shift()` in `markFinalized` with fixed-size 10k ring buffer; cached `loadShedder.classifyEvent` per event with invalidation for extensions, `normalizeEvent` `log.level`, and `enrichFromContext` `traceId`/`requestId`, plus `shouldShed` re-check on priority change | `fix4-cheap-cpu` (`d380ede`, `f605155`, `64680ed`, `70ed025`) | `fix4-cheap-cpu.test.ts` — passed on `6350b07`; not re-run locally on `a4580f1` (host starved) | PASS / PASS / PASS / PASS (run `50654622498`) | Isolated microbenchmark only (`scratch/diag/bench-fix4.mjs`, Node `v26.15.1`): `markFinalized` `0.6814 → 0.5713 us/call` (`1.19x`); `classifyEvent` `3→1` `0.1497 → 0.0860 us/event` (`1.74x`). E2E: **not measured** | **Done** | Validate E2E perf on dedicated Linux rig (`docs/linux-bench-rig.md`) |
| **`fix-init-timeout`** | Scoped `initTimeoutMs` strictly to `/v1/init` (and retries), clearing `timeoutTimer` before local `activateSDK()` while preserving `initAbortController.signal` and no-`.unref()` timer | `fix-init-timeout` (`5ebe13e`), merged via `9b4c4bb` | `fix-init-timeout.test.ts` — **PASS 3/3 locally on `a4580f1`** | PASS / PASS / PASS / PASS (run `50654622498`) | not measured | **Done** | None in SDK |
| **`fix-activate-timeout`** | Added separate fail-open `activateTimeoutMs` bound around `activateSDK()` (default `30,000 ms`, clamped `5,000..120,000 ms`, never reuses `initTimeoutMs`, no `.unref()`, logs once, disables telemetry on expiry); hardened late-resolve cleanup (shuts down late `TransportRouter`, clears extensions, guards `start*` hooks, checks singleton ownership) and exposed `disabledReason` (`'disabled: activation-timeout'`, `'disabled: init-timeout'`, `'disabled: missing-origin'`) on `client.getDisabledReason()` and `getHealth().disabledReason` | `fix-activate-timeout` (`a4580f1`), `release-candidate/all-fixes` (`846b371`) | `fix-activate-timeout.test.ts` (9/9), `fix-init-timeout.test.ts` (3/3), `timer-cleanup-exit.test.ts` (4/4), `final-audit-contracts.test.ts`, `naming-standards-compatibility.test.ts` — **PASS 48/48 locally on `846b371`** | PASS / PASS / PASS / PASS (run `50748875823`) | not measured | **Done** | None in SDK |
| **`fix-ci-hygiene`** | Fixed `prefer-const` at `fix1-batching.test.ts:354` and hoisted `picomatch@4.0.7` / nested `picomatch@2.3.2` in `package-lock.json` for `npm 10 ci` | `fix-ci-hygiene` (`91790ba`, `d7cd608`) | `npm ci`, `npm run lint` (`0` errors) | PASS / PASS / PASS / PASS (run `50654622498`) | not measured | **Done** | None in SDK |
| **Ingest origin** | Replaced hardcoded `localhost:8000` default with empty `PRODUCTION_INGEST_ORIGIN = ''`, fail-closed missing-origin guard, and strict `verify-release-config.mjs` | `fix-timers-and-ingest-origin` (`dbb2fcd`, `52014b9`, `70ea83c`) | `release-config-and-origin.test.ts` — passed on `6350b07`; not re-run locally on `a4580f1` (host starved) | Unit/integration/runtime contract: PASS across all 4; `Release endpoints` & `Package integrity`: **blocked on domain (not addressed)** | not measured | **Blocked** | Supply valid HTTPS `PRODUCTION_INGEST_ORIGIN` before release (handled separately) |

---

## 2. Failing-Test History (Task 2B)

CI results are from run **`50654622498`** on `a4580f1` (`20.19.0 / 22.12.0 / 24.x / 26.x`). Local full-suite pass was skipped on `a4580f1` because the host was starved (`4.43–5.28 / 15.64 GiB` free RAM, `32.6–58.1%` CPU).

| Test | Why it failed | Fix commit | Status on `a4580f1` (local) | CI status (`20.19 / 22.12 / 24 / 26`) |
|---|---|---|---|---|
| `simplified-remote-config.test.ts:332` | `http.request.__wrapped` stayed truthy after `resetAutoInstrumentations()` on Node `v26.15.1`, skipping `http` on re-init | `effd561` | unverified (host starved; passed on `6350b07`) | PASS / PASS / PASS / PASS |
| `p0-3-otel-provider-collision.test.ts` | Double HTTP client span + unsuppressed Azure IMDS `fetch` probe during `init()` | `8fc6e74`, `2b74afa` | unverified (host starved; passed on `6350b07`) | PASS / PASS / PASS / PASS |
| `env-configuration.test.ts:129` | Linux/test assumption around `PULSE_ENDPOINT` env leak / isolation | `8fc6e74` | unverified (host starved) | PASS / PASS / PASS / PASS |
| `single-flight.test.ts` | Test mock isolation (IMDS/env) on Linux CI | `8fc6e74`, `52014b9` | unverified (host starved) | PASS / PASS / PASS / PASS |
| `startup-resilience.test.ts` | Test mock isolation (IMDS/env) on Linux CI; also hit `3 s` timeout on starved Windows host | `8fc6e74`, `52014b9` | unverified (host starved) | PASS / PASS / PASS / PASS |
| `fix1-batching.test.js:396` (64 cancellations) | Pending promise / `.unref()` on short-lived deadline/delay timers cancelled tests on Node `20.19` / `22.12` | `8fc6e74`, `2b74afa` | unverified (host starved; passed on `6350b07`) | PASS / PASS / PASS / PASS |
| `crash-semantics.test.ts` (`SIGTERM`) | Race between `SIGTERM` exit assertion and Fix 1 `flush(2_000)` before `/api/v1/errors` settled | `6eff92f` | unverified (host starved; passed on `6350b07`) | PASS / PASS / PASS / PASS |
| `error-classification.test.ts` | Starved Windows host triggered `overallTimeoutMs: 3000` during `activateSDK()` (passed `5/5` alone) | `5ebe13e` (merged `9b4c4bb`), `a4580f1` | unverified (host starved) | PASS / PASS / PASS / PASS |
| `timer-cleanup-exit.test.ts` | Exited in `103.7 ms` vs fixed `100 ms` limit on starved Windows host | `6350b07` | **PASS (4/4)** | PASS / PASS / PASS / PASS |
| `tracing-adversarial-audit.test.ts` | Starved Windows host triggered `overallTimeoutMs: 3000` inside `before()` (cancelled 11 subtests) | `5ebe13e` (merged `9b4c4bb`), `a4580f1` | unverified (host starved) | PASS / PASS / PASS / PASS |
| `init-e2e-wiring.test.ts` | Starved Windows host triggered `overallTimeoutMs: 3000` during `activateSDK()` | `5ebe13e` (merged `9b4c4bb`), `a4580f1` | unverified (host starved) | PASS / PASS / PASS / PASS |
| `lifecycle-state-machine.test.ts` | Starved Windows host triggered `overallTimeoutMs: 3000` (`'recovering' !== 'initialized'`) | `5ebe13e` (merged `9b4c4bb`), `a4580f1` | unverified (host starved) | PASS / PASS / PASS / PASS |
| `runtime-cleanup-regressions.test.ts` | Starved Windows host missed flush budget (`51.9–59.3 ms` when unstarved) | None (host starvation) | unverified (host starved; passed on `6350b07`) | PASS / PASS / PASS / PASS |
| `slow-query-tagging.test.ts` | Starved Windows host (`init()` timed out / delayed span tagging) | `5ebe13e` (merged `9b4c4bb`), `a4580f1` | unverified (host starved) | PASS / PASS / PASS / PASS |
| `event-loop-safety.test.ts` | Starved Windows host (`init()` took `6,989.8 ms`) | `5ebe13e` (merged `9b4c4bb`), `a4580f1` | unverified (host starved) | PASS / PASS / PASS / PASS |
| `public-telemetry-metadata.test.ts` | Starved Windows host (`init()` timed out during cold `activateSDK()` including inspector connect) | `5ebe13e` (merged `9b4c4bb`), `a4580f1` | unverified (host starved; passed on `6350b07`) | PASS / PASS / PASS / PASS |

---

## 3. Linux 10× Flake Loop (Task 2C)

Executed on Linux (`ubuntu-latest`, Node `24.x`) via isolated temporary branch `flake-check-tmp` (`215cdc6` = `a4580f1` + `.github/workflows/flake-check.yml`, leaving `fix-activate-timeout` and `ci.yml` untouched; **`origin/flake-check-tmp` deleted after recording**). CI run **`50654779831`** — **160/160 runs passed (0 flakes)**. Unit files ran with `node --test --test-concurrency=1`; integration files ran with `node --expose-gc --test --test-concurrency=1`.

| Test file | Pass count | Median (ms) | Max (ms) | Flaky? |
|---|---:|---:|---:|---|
| `simplified-remote-config.test.ts` | `10/10` | `779.6` | `824.6` | OK |
| `p0-3-otel-provider-collision.test.ts` | `10/10` | `893.0` | `899.5` | OK |
| `env-configuration.test.ts` | `10/10` | `518.7` | `528.1` | OK |
| `single-flight.test.ts` | `10/10` | `637.4` | `654.7` | OK |
| `startup-resilience.test.ts` | `10/10` | `752.4` | `820.0` | OK |
| `fix1-batching.test.ts` | `10/10` | `2029.7` | `2036.7` | OK |
| `crash-semantics.test.ts` | `10/10` | `7493.5` | `7534.1` | OK |
| `error-classification.test.ts` | `10/10` | `1642.2` | `1653.9` | OK |
| `timer-cleanup-exit.test.ts` | `10/10` | `6616.1` | `6676.7` | OK |
| `tracing-adversarial-audit.test.ts` | `10/10` | `2711.4` | `2781.8` | OK |
| `init-e2e-wiring.test.ts` | `10/10` | `1165.5` | `1181.8` | OK |
| `lifecycle-state-machine.test.ts` | `10/10` | `521.5` | `528.8` | OK |
| `runtime-cleanup-regressions.test.ts` | `10/10` | `3511.4` | `3514.4` | OK |
| `slow-query-tagging.test.ts` | `10/10` | `1163.5` | `1169.2` | OK |
| `event-loop-safety.test.ts` | `10/10` | `1177.8` | `1186.6` | OK |
| `public-telemetry-metadata.test.ts` | `10/10` | `1645.5` | `1670.9` | OK |

---

## 4. Benchmarks & Original Gates (Tasks 2D & 2E)

See [`perf-results/fix-activate-timeout-bench.md`](../perf-results/fix-activate-timeout-bench.md). Benchmarks were **NOT RUN** on `a4580f1` because the Windows host failed the preconditions (`Power plan: Balanced` instead of `High Performance`; `FreeRAM: 4.43–5.28 / 15.64 GiB`; `CPU: 32.6–58.1%`; `BatteryStatus: 2` AC).

| Gate | Original Target | Baseline `be13483` (Windows, provisional; source) | Current `fix-activate-timeout` (`a4580f1`) |
|---|---|---|---|
| Throughput capacity loss at saturation | `< 5%` | `90.66%` loss (`1,028.1` vs `11,011.7 RPS`; `perf-results/root-cause/ROOT_CAUSE_REPORT.md:13,43`) | **not measured** |
| P95 latency delta at `500 RPS` | `< 5 ms` | `+13.38 ms` (`14.83` vs `1.44 ms`; `perf-results/root-cause/ROOT_CAUSE_REPORT.md:14,44`) | **not measured** |
| CPU overhead (`us/req` & `pp`) | `< 10 pp` (`~100 us/req` @ 1k, `~200 us/req` @ 500) | `500`: `+118.01 pp` (`+2,363.0 us/req`); `1k`: `+141.72 pp` (`+1,457.8 us/req`); `5k`: `+122.04 pp` (`+1,517.6 us/req`) (`perf-results/root-cause/ROOT_CAUSE_REPORT.md:15,45`) | **not measured** |
| Memory (idle post-init) | `< 50 MiB` | `+51.3 MiB` over plain Express (`perf-results/root-cause/ROOT_CAUSE_REPORT.md:16,46`) | **not measured** |
| Memory (under load) | `< 50 MiB` | `500`: `+331.82 MiB`; `1k`: `+367.49 MiB`; `5k`: `+408.16 MiB` (`perf-results/root-cause/ROOT_CAUSE_REPORT.md:16,46`) | **not measured** |

*Note:* The commit updating `docs/FIX_STATUS.md` is documentation-only with zero changes to `src/`, `tests/`, `scripts/`, or `package*.json` relative to CI-verified commit `846b371`.
