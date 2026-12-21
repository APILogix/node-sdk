Do not release until PRODUCTION_INGEST_ORIGIN is set and Release endpoints + Package integrity pass.

## Summary

Consolidates all SDK correctness, batching, tracing, lifecycle, timeout, and CI-hygiene fixes into `release-candidate/all-fixes` (`origin/dev/release-candidate-all-fixes`):

- **Fix 1 (`fix1-batching` — `82d6ff6`, `060453e`, `bc88a68`):** Removed `MIN_BATCH_SIZE` flush trigger, reset `firstQueuedAt`, raised default `batchSize` for `traces`/`spans`/`requests` to `2,000` (`flushIntervalMs: 5,000`), added client-side clamps and non-configurable `10 MiB/s` byte limiter (`20 POSTs/s` per route, `50` global), deferred batch growth to `5,000` events / `maxBatchBytes` (`1 MiB` floor), rate-limited `costGovernor` warnings, added `beforeExit` flush (`2 s`).
- **Fix 2 / 2b (`fix2-reinit-guard` — `effd561`, `947b50d`, `8fc6e74`, `2b74afa`, `6eff92f`):** Replaced `__wrapped` and `undici` `hasSubscribers` checks with `Symbol.for('lynktrace.instrumented')`; preserved third-party OTel `HttpInstrumentation` wrapper detection; suppressed Azure IMDS `fetch` tracing during `init()`; flushed `SIGTERM`/`SIGINT` without `process.exit()` when other listeners exist and re-raised when sole listener; added Node `26.x` to CI matrix.
- **CI Hygiene (`fix-ci-hygiene` — `91790ba`, `d7cd608`):** Fixed `prefer-const` at `fix1-batching.test.ts:354` and hoisted `picomatch@4.0.7` / nested `picomatch@2.3.2` for `npm 10 ci`.
- **Fix 3 (`fix3-duplicate-spans` — `0ef7fee`, `5707065`):** Defaulted `DEFAULT_SAMPLING.spans` to `0` (standalone spans opt-in once config compiler stops sending `1`), kept `/api/v1/spans` route & schema intact, emitted late spans standalone (`lateSpansEmitted`), bypassed head sampling for `tailSampled` traces, raised trace normalize/scrub budgets to `250,000` nodes / `4 MiB` (`truncatedTraceNodes`, `truncatedSpans`).
- **Timers & Ingest Origin (`fix-timers-and-ingest-origin` — `33526c9`, `dbb2fcd`, `52014b9`, `70ea83c`; `integration/all-fixes` — `6350b07`):** Removed `.unref()` from bounded deadline/delay timers, cleared `post()` timer on sync errors, aborted retry backoff on deadline, added baseline-relative `<= 250 ms` exit-overhead test with 5 s leak negative test, replaced `localhost:8000` default with empty `PRODUCTION_INGEST_ORIGIN = ''` + strict `verify-release-config.mjs`.
- **Fix 4 (`fix4-cheap-cpu` — `d380ede`, `f605155`, `64680ed`, `70ed025`):** Replaced `O(N)` `.shift()` in `markFinalized` with fixed 10k FIFO ring buffer; cached `loadShedder.classifyEvent` per event with invalidation for extensions, `normalizeEvent` `log.level`, and `enrichFromContext` `traceId`/`requestId`, plus `shouldShed` re-check on changed priority; added `docs/linux-bench-rig.md` spec.
- **Init & Activation Timeouts (`fix-init-timeout` — `5ebe13e` / `9b4c4bb`; `fix-activate-timeout` — `a4580f1`; `release-candidate/all-fixes` — `846b371`):** Scoped `initTimeoutMs` strictly to `/v1/init` (and retries); added separate fail-open `activateTimeoutMs` (`30,000 ms` default, clamped `5,000..120,000 ms`, no `.unref()`, warns once, disables telemetry on expiry); fixed late-resolve leaks (`TransportRouter` instance shutdown, plugin/processor registry cleanup, `start*` hook guards, singleton ownership checks) and exposed `disabledReason` (`'disabled: activation-timeout'`, `'disabled: init-timeout'`, `'disabled: missing-origin'`) on `client.getDisabledReason()` and `getHealth().disabledReason`.

## Verification

- **CI Run `50748875823`** on `846b3718778480f2b2604eedaddc28678ea2672d`:
  - Node `20.19.0`, `22.12.0`, `24.x`, `26.x`: `npm ci`, `Lint`, `Build (ESM + CJS)`, `Unit tests`, `Integration tests` — **PASS**.
  - `Runtime support contract` (`18.19.0`, `20.6.0`, `20.19.0`, `22.12.0`, `24.x`, `26.x`) — **6/6 PASS**.
  - `Release endpoints and runtime contract` & `Package integrity (tarball ships runtime code)` — **blocked on domain (not addressed)**.
- **Linux 10× Flake Loop (`50654779831`, `ubuntu-latest`, Node `24.x`):** **160/160 PASS** across all 16 previously failing test files (0 flakes). Results archived in `docs/FIX_STATUS.md`.
- **Local targeted Part 2 verification (`846b371`):** `48/48 PASS` (`fix-activate-timeout.test.ts` 9/9, `fix-init-timeout.test.ts` 3/3, `timer-cleanup-exit.test.ts` 4/4, `final-audit-contracts.test.ts`, `naming-standards-compatibility.test.ts`).

## Customer-Visible Behavior Changes (see `docs/RELEASE_NOTES_DRAFT.md`)

- Batching flushes only on size, bytes, timer, shutdown, or immediate routes (`errors`, `crons`); clamps and local rate limiter cannot be disabled.
- `DEFAULT_SAMPLING.spans = 0` takes effect only once the remote config server stops sending `1`; late spans on sampled traces remain emitted; `tailSampled` traces now bypass head `sampling.traces`.
- `SIGTERM`/`SIGINT` flush without `process.exit()` when host listeners exist; re-raise when sole listener (`handleSignals: false` opts out).
- Re-init guard uses `Symbol.for('lynktrace.instrumented')` + preserves third-party OTel `HttpInstrumentation`; Azure IMDS probe is suppressed from tracing.
- Trace normalize/scrub budgets raised from `50k` → `250k` nodes and `512 KiB` → `4 MiB`.
- Bounded timers no longer call `.unref()`; explicit cleanup prevents exit hangs.
- Early load-shedding still runs before `beforeSend`; already-queued events are not retroactively reclassified.
- `initTimeoutMs` covers `/v1/init` only; `activateTimeoutMs` bounds local activation separately and fails open.

## Release Blockers (see `docs/RELEASE_BLOCKERS.md`)

1. **Ingest origin & release config:** pending, handled separately (`PRODUCTION_INGEST_ORIGIN = ''` intentionally fails `verify-release-config.mjs` and skips `Package integrity`).
2. **Backend `attributes.aiResponse` → `ai_response` mapping** in `writeTraceSpanTree` (unverified in this repo).
3. **Billing check at `2 events/req`** (unverified in this repo).
4. **Per-project `spans: 1` vs `0` diff** before changing the remote config compiler (unverified in this repo).
5. **Dedicated Linux benchmark rig & frozen gates** (`docs/linux-bench-rig.md` — not started; no cloud CLI/credentials available in this environment).

*No end-to-end performance claims are made from the Windows host.*
