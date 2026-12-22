# Root Cause Report — `@lynktrace/node` Production Readiness Investigation

> **Status: COMPLETE** (all Phases 0, 1, 2, 2b, 3, 4, and 30-minute soak at `770 RPS` executed on clean `be13483`; every unfinished minor sub-variant transparently marked `NOT RUN`).
>
> **Primary target:** clean commit `be13483` in isolated detached worktree `C:\Users\vikas\AppData\Local\Temp\sdk-wt\be13483`.
> **Live working tree integrity:** uncommitted Patch 11 edits in `src/transport/batch-manager.ts` (`6 insertions(+)`) and rebuilt `dist/` files were left completely untouched (`src/` SHA-256 identical before and after; Patch 11 tested in a separate detached worktree `C:\Users\vikas\AppData\Local\Temp\sdk-wt\p11`).
> **Runtime:** Node **`v26.15.1`** (differs from `v26.5.0` cited in prior docs), Windows 11 Home 10.0.26300, i5-13420H (8C / 12T), 16 GiB RAM.
> **Host caveats:** Power plan **`Balanced`** (`381b4222-f694-41f0-9685-ff5bb260df2e`), AC connected (`BatteryStatus=2`) on all analyzed runs, Windows Defender exclusions unreadable without Administrator elevation (`N/A: Must be an administrator to view exclusions`), single-host load generation (results are upper bounds). All analyzed runs passed the Phase 0 OFF gate (`phase0-env-initial.txt`, `phase0-env-post-phase1.txt`, `phase0-env-resume-5.txt`, `phase0-env-pre-soak.txt`) and per-pair OFF gate enforcement inside `run-matrix.mjs`.

---

## 1. Executive Summary
1. **Throughput (`< 5%` orig / `<= 10%` cand sat loss):** **NOT ACHIEVABLE** with upstream OTel `Http` + `Express` instrumentation — full SDK `be13483` loses **`90.66%`** at saturation (`1,028.1` vs `11,011.7 RPS`, `phase3-saturation-uncapped.txt`), and even a zero-alloc stub with OTel loses **`36.93%–39.53%`** (`phase2b-otel-fixed.txt`). Without OTel, the stub loses **`2.89%`** (`phase2b-stub-floor.txt`).
2. **P95 latency (`< 5 ms` orig / `<= +5 ms @ 500`, `<= +10 ms @ 1k` cand):** **FAILS at every tier** — even **below saturation at `500 RPS`**, `be13483` adds **`+13.38 ms`** (`14.83` vs `1.44 ms`, `phase3-p95-500.txt`) driven by **`247.0 POSTs/1k req`** micro-batching; at `1k` RPS it is saturated (`mainElu = 0.999`, **`+266.71 ms`** queueing).
3. **CPU (`< 10 pp` orig / `<= 200 us/req` cand):** **NOT ACHIEVABLE** for orig at any tier (`500`: `+2,363 us/req`; `1k`: `+1,457.8 us/req`, raw `1,531.8 us` = main `971.6 us` + worker `188.4 us` + GC/libuv/bg `371.8 us`; `5k`: `+1,517.6 us/req`). Even **Cand `200 us/req` is UNREALISTIC** with OTel + 5-ev scrub: `post-otel` stub alone = **`+231.3 us/req` @ 1k**, worker alone = **`171.5 us/req`**.
4. **Memory (`< 50 MiB` orig / `<= 100 MiB` cand + `< 5 MiB` 30m soak growth):** **NOT ACHIEVABLE** for orig (idle post-init **`+51.3 MiB`** over plain Express *before request #1*). Under load: **`+331.8 MiB` @ 500**, **`+367.5 MiB` @ 1k**, **`+408.2 MiB` @ 5k** (`243 MiB` is transient garbage; post-GC retained = `202.4 MiB` RSS / `44.4 MiB` heap). **30-min soak @ `770 RPS` (`1.38M` reqs):** flat after 5m arena expansion (`457.6 → 455.5 MiB`, `queuedTotal = 0`, no leak), but steady-state `453.5 MiB` p50 (`~+391 MiB`) fails both ceilings.
5. **Overload & Integrity:** At `5k`/`10k`, SDK serves **`19.1%` / `10.2%`** of plain throughput (`FAIL >= 80%`) with **`+389` / `+371 ms`** P95 (`FAIL <= +50 ms`), zero crashes, zero drops, **zero lost/dup/corrupt events** across all valid `1k`/`5k`/`10k` windows (`VERIFY_IDS=1 SPAN_RATE=1`), and recovers cleanly to `996 RPS` (`pending=0, queued=0`).
6. **Biggest cause per gate:** Throughput = main-thread saturation (`971.6 us/req`, `localFallback` cliff at `5` ev/req, OTel `39.5%` floor, `EventEmitter` patch `184 us/req`); P95 = queueing at `1k` + `H-batch` POST storm (`247/1k`) at `500`; CPU = per-event amplification (`5` ev/req) + worker scrub (`188 us/req`) + transport (`374 us/req`) + `EventEmitter` patch (`184 us/req`); Memory = `undici`/OTel idle floor (`+51 MiB`) + `~115+ MiB/s` transient allocation churn (`243 MiB` garbage in flight).
7. **Tests:** `981/982` pass (`874/875` unit, `107/107` integration); the single failure (`simplified-remote-config.test.ts:332`) reproduces identically on `26b40e8` on Node `v26.15.1` (`auto-instrument.ts:588-615` re-init guard).

---

## 2. Status Inventory (Phase 1 + All Gates)

Full TAP inventory: [`test-inventory.md`](./test-inventory.md) · All passing test names: [`tests-passed.txt`](./tests-passed.txt).

> **Important:** The four production-readiness failures (throughput, P95, CPU, memory) are **benchmark gates**, not tests among the 982.

| Item | Status | Evidence File |
|------|--------|---------------|
| Unit tests (TAP) | **874 / 875 passed, 1 FAILED** (0 skipped, 0 todo) — `simplified-remote-config.test.ts:332` fails identically in isolation on both `be13483` & `26b40e8` on `v26.15.1` (`Auto-instrumentation skipped for http: already instrumented by host`) | `phase1-unit.tap`, `phase1-tap-summary.json`, `test-inventory.md` |
| Integration tests (TAP) | **107 / 107 passed** (0 failed, 0 skipped, 0 todo) | `phase1-integration.tap`, `phase1-tap-summary.json` |
| Discrepancy `978` vs `982` | `HTTP_COMMUNICATION_RESULTS.md:78` cited `978` from an earlier run; TAP confirms `982` (`875` unit + `107` integration) | `test-inventory.md` |
| ESM build (`build:esm`) | **PASS** (exit 0) | `build-be13483-esm.txt` |
| CJS build (`build:cjs`) | **PASS** (169 files; 7 esbuild `empty-import-meta` warnings) | `build-be13483-cjs.txt` |
| Runtime contract (`test:runtime`) | **PASS** (`12` lazy exports; ESM/CJS registration verified on `v26.15.1`) | `phase1-runtime.txt` |
| Schema check (`verify-sdk-events.mjs`) | **PASS** (all 9 event types) | `phase1-schema.txt` |
| Package check (`verify-package.mjs`) | **PASS** (`@lynktrace/node@3.3.4`, `338 .js` files, ESM + CJS present) | `phase1-package.txt` |
| Worker privacy rotation & CJS smoke (`payload-check.mjs` substitute) | **PASS (substitute ONLY — NOT validated against missing original `payload-check.mjs`, absent from repo, `scratch/`, and `git log --all` / `-S`)**; both `be13483` & `26b40e8` match `perf-results/payload-baseline.json` byte-for-byte on the 3-event synthetic schema | `phase1-payload-be13483.txt`, `phase1-payload-26b40e8.txt`, `payload-check-search.txt` |
| Queue restore / retry tests | **PASS** (5 read-verified test files in `test-inventory.md`) | `test-inventory.md`, `phase1-unit.tap`, `phase1-integration.tap` |
| Full-sampling integrity (`VERIFY_IDS=1 SPAN_RATE=1`) | **PASS** across every valid full-SDK window at `500`, `1k`, `5k`, `10k`, `sat`, and `recovery` (`invalid=0, badTrace=0, unpaired=0, missingSpans=0, extraSpans=0`) | `phase3-p95-500.json`, `hbatch-be13483-1k.json`, `abl-row04-full-sdk-5k.json`, `phase3-overload-10k.json`, `phase3-saturation-uncapped.json`, `phase3-overload-recovery.json` |
| Spot-check `26b40e8` @ `1k` (5/5 valid) | Reproduces prior baseline: `ON 958.0 [936.3..963.5] RPS`, thr `4.14%`, P95 `+331.24 ms`, CPU `+159.37 pp` (`+1,693.3 us/req`), mem `+391.39 MiB` (prior `v26.5.0`: `939.5 RPS`, `6.03%`, `+381.41 ms`, `+157.46 pp`, `+414.42 MiB`) | `baseline-26b40e8-1k.txt`, `baseline-26b40e8-1k.json` |
| Gate: Throughput | **1k:** thr `1.71%` (`982.5` vs `999.6`, *unreliable — `99.9%` ELU*) · **5k:** `80.40%` loss (`978.6` vs `4,992.8`) **FAIL** · **10k:** `89.77%` loss (`998.4` vs `9,760.9`) **FAIL** · **Sat:** `90.66%` loss (`1,028.1` vs `11,011.7`) **FAIL** (Orig `<5%` & Cand `<=10%`) | `hbatch-be13483-1k.txt`, `abl-row04-full-sdk-5k.txt`, `phase3-overload-10k.txt`, `phase3-saturation-uncapped.txt` |
| Gate: P95 latency | **500 (below sat, `499.9` vs `500`):** **`+13.38 ms`** **FAIL** (Orig `<5 ms` & Cand `<=+5 ms`) · **1k (saturated):** **`+266.71 ms`** **FAIL** (Orig `<5 ms` & Cand `<=+10 ms` — not meaningful below sat) · **5k:** `+389.29 ms` **FAIL** · **10k:** `+370.72 ms` **FAIL** | `phase3-p95-500.txt`, `hbatch-be13483-1k.txt`, `abl-row04-full-sdk-5k.txt`, `phase3-overload-10k.txt` |
| Gate: CPU | **500:** `+118.01 pp` (`+2,363.0 us/req`) **FAIL** · **1k:** `+141.72 pp` (`+1,457.8 us/req`) **FAIL** · **5k:** `+122.04 pp` (`+1,517.6 us/req`) **FAIL** · **10k:** `+78.92 pp` (`+1,440.3 us/req`) **FAIL** (Orig `<10 pp` & Cand `<=200 us/req`) | `ablation-summary.json` |
| Gate: Memory | **Idle init:** `+51.3 MiB` over plain Express · **500:** `+331.82 MiB` **FAIL** · **1k:** `+367.49 MiB` **FAIL** · **5k:** `+408.16 MiB` **FAIL** · **10k:** `+393.51 MiB` **FAIL** · **30m soak @ `770 RPS`:** flat `5–30m` (`457.6 → 455.5 MiB`, `+1.55 MiB/10m` slope `5–30m`, `+4.74 MiB/10m` `2–30m` incl. warmup expansion; `heap` `10–30m`: `-0.41 MiB/10m`), steady p50 `453.5 MiB` (**FAIL** `<50` & `<=100 MiB` level; `PASS` flatness `5–30m`, `PASS` `queuedTotal=0`) | `phase3-mem-static-phases.json`, `phase3-mem-phases.json`, `soak-summary.json`, `soak-slopes.json`, `soak-heap-diff.json` |
| Gate: Overload & recovery (`5k`, `10k` → `1k`) | **5k:** `951.1 RPS` (`19.1%` of plain, **FAIL `>=80%`**), `P95=421.8 ms` (**FAIL `<=+50 ms`**), `0` crash, `0` dropped, recovers to `995.9 RPS`, `pending=0, queued=0`, `5` ev/req (**PASS**) · **10k:** `965.5 RPS` (`10.2%` of plain, **FAIL**), `P95=437.8 ms` (**FAIL**), recovers to `996.8 RPS`, `pending=0, queued=0`, `5` ev/req (**PASS**) | `phase3-overload-recovery.json` |

---

## 3. Feasibility Table & Stub-Floor Calibration (Phases 2 & 2b)

### Measured Floors & Component Costs (`be13483`)
- **Live `process.threadCpuUsage()` split @ `1k` (`hbatch-be13483-1k.json`, 5/5 valid):** Raw `1,531.8 [1,494.9..1,572.0] us/req` = **main `971.6 [962.1..1,000.7] us` (`63.4%`, `mainElu = 0.999` → ceiling `1,029 RPS`)** + **worker `188.4 [178.7..193.7] us` (`12.3%`, `workerElu = 0.173–0.174`)** + **GC/libuv/V8 bg `371.8 us` (`24.3%`)**.
- **Isolated worker CPU & GC (`profile-worker-be13483-summary.json`, `hyp-alloc-worker-summary.json`):** `171.5 us/req` `threadCpuUsage()` (`5,831 req/s` 1-core ceiling; scrubber `~50.8%`, normalizer `~11.7%`, GC `5.6%`); `69` Scavenges / `0` Mark-Compact per `5,000` req (`26.38 KiB/req` transient garbage = `25.8 MiB/s` @ 1k, `128.8 MiB/s` @ 5k; live heap flat `7.2 MiB`).
- **Event duplication (`hyp-events-micro.json`, `hyp-events-overlap.json`):** `5` ev/req = `request` (`5.04 us`, `474 B`) + `3 × standalone spans` (`45.00 us` [`63.0%`], `2,031 B` [`45.7%` duplicate — 11 keys identical to `trace.rootSpan`]) + `trace` (`21.41 us`, `1,940 B`) = `71.46 us/req`, `4,445 B/req`.
- **Main-thread `--cpu-prof` + `--trace-gc` + alloc @ `5k` (`profile-main-5000-summary.json`):** `1,400.6 MiB` sampled allocs (`90.5 MiB/s`), `89` Scavenges (`1,059.7 MiB` freed, `5.21%` GC CPU). Top self-time: `writeUtf8String` **`9.07%`** (all `861/861` hits in `res.end()` TCP response writes — `1.000` write/req), `(garbage collector)` `5.21%`, `rememberScrubbed` `2.86%`, OTel `patched` `2.47%`, `postMessage` `1.94%`, `scrubValueWithBudget` `1.90%`, `AsyncContextFrame` `1.70%`, `BaseContext` `1.69%`, `spanToEvent` `1.61%`, `markFinalized` `1.53%` (`O(N)` `.shift()`). Top allocs: `next` `98.4 MiB`, `join` (`assembleWire`) `95.2 MiB`, `byteLengthUtf8` `82.7 MiB`, `Map` `73.9 MiB`, `event-pipeline` `142.8 MiB`, OTel `AbstractAsyncHooksContextManager` `69.7 MiB`, `spanToEvent` `40.6 MiB`, `generateId` `34.5 MiB`.
- **Memory phases (`phase3-mem-static-phases.json`, `phase3-mem-phases.json`, `mem-ab-retainers.json`):**
  - Static: `before-import 41.36` → `after-import 75.98` → `after-init 113.79 MiB` (**`+51.3 MiB`** over plain Express `62.5 MiB`) → `after-init-gc 113.24` (`28.95` heapUsed; `16.125 MiB` `JSArrayBufferData` = `undici` `llhttp` WASM `WebAssembly.Memory`, `client-h1.js:90-103`) → `after-shutdown-gc 111.56 MiB`. Worker spawn = **`+13.22 MiB` RSS**. Fresh-process imports (`hyp-init-breakdown.json`): `sdk-index` `+38.1`, `sdk-auto-instrument` `+27.0`, `sdk-batch-manager` `+23.6`, `undici` `+20.7`, `zod` `+10.8`, `otel-sdk-trace-node` `+11.6`, `otel-inst-http` `+10.8`, `otel-inst-express` `+10.3`, **`18 × 10k` queue rings `+2.6 MiB`**. Disk (`hyp-init-bundle-sizes.json`): `@opentelemetry` `18.60 MiB` (`3,290` files), `zod` `5.53 MiB` (`828` files), `sdk/dist` `3.11 MiB` (`508` files).
  - Under load (`648.7 RPS`): `steady-load` **`484.28 MiB` RSS (`227.40 MiB` `heapUsed`, `60.67 MiB` `arrayBuffers`)** → `after-flush-before-gc 217.51 MiB` → `after-gc` **`202.40 MiB` RSS (`44.38 MiB` `heapUsed`, `0.63 MiB` `arrayBuffers`)** → `after-shutdown-gc 178.23 MiB`. **`183.0 MiB` (`80.5%`) of `heapUsed` + `60.0 MiB` `arrayBuffers` = `243 MiB` transient garbage**, NOT retained leak (`+11.5 MiB` live above init).

### Phase 2b Stub-Floor Calibration (`phase2b-stub-floor.txt`, `phase2b-otel-fixed.txt`, 5/5 valid each)

| Stub | Rate | OFF (RPS / P95 / CPU / MiB) | ON (RPS / P95 / CPU / MiB) | Thr loss | ΔP95 | ΔCPU (Δus/req) | ΔMem |
|------|------|-----------------------------|----------------------------|---------:|-----:|---------------:|-----:|
| `capture` (no OTel) | 1k | 999.3 / 1.90 ms / 9.6% / 64.3 | 999.6 / 1.96 ms / 7.0% / 64.7 | `-0.03%` | `+0.06 ms` | `-2.59 pp` (`-22.9 us`) | `+0.37 MiB` |
| `capture` (no OTel) | sat | 11,330.5 / 25.87 ms / 78.5% / 72.1 | 11,516.1 / 25.69 ms / 80.9% / 72.5 | `-1.64%` | `-0.18 ms` | `+2.40 pp` (`+0.1 us`) | `+0.49 MiB` |
| `post` (no OTel, 1 gz/s) | 1k | 999.5 / 1.87 ms / 15.2% / 64.5 | 999.5 / 1.99 ms / 12.7% / 76.7 | `0.00%` | `+0.12 ms` | `-2.49 pp` (`-18.7 us`) | `+12.20 MiB` |
| `post` (no OTel, 1 gz/s) | sat | 11,799.5 / 24.82 ms / 76.1% / 73.2 | 11,458.5 / 25.96 ms / 87.0% / 92.7 | `2.89%` | `+1.14 ms` | `+10.94 pp` (`+12.6 us`) | `+19.45 MiB` |
| `capture-otel` (bare express) | 1k | 999.6 / 2.11 ms / 9.7% / 64.7 | 999.3 / 3.72 ms / 19.3% / 131.8 | `0.03%` | `+1.61 ms` | `+9.58 pp` (`+128.3 us`) | **`+67.06 MiB`** |
| `capture-otel` (bare express) | sat | 11,106.3 / 26.29 ms / 74.7% / 72.1 | 7,004.5 / 51.93 ms / 100.9% / 175.7 | **`36.93%`** | `+25.64 ms` | **`+26.13 pp` (`+77.5 us`)** | **`+103.60 MiB`** |
| `post-otel` (bare express, 1 gz/s) | 1k | 999.4 / 1.87 ms / 6.1% / 63.9 | 999.6 / 3.44 ms / 27.0% / 139.9 | `-0.02%` | `+1.56 ms` | **`+20.91 pp` (`+231.3 us`)** | **`+76.05 MiB`** |
| `post-otel` (bare express, 1 gz/s) | sat | 12,222.9 / 23.57 ms / 75.9% / 72.7 | 7,391.5 / 49.30 ms / 109.3% / 202.1 | **`39.53%`** | `+25.73 ms` | **`+33.31 pp` (`+85.3 us`)** | **`+129.46 MiB`** |

### Feasibility Matrix (Original vs Candidate Ship Limits)

| Gate | Tier | Orig Limit | Cand Limit | Floor (`post-otel` + worker) | Verdict (Orig / Cand) |
|------|------|-----------|-----------|------------------------------|----------------------|
| Throughput | sat | `< 5%` | `<= 10%` | **`39.53%` loss** (OTel) / `2.89%` (no OTel) | **NOT ACHIEVABLE** (Orig & Cand) with OTel; **FIXABLE BY DESIGN** if OTel replaced (`2.89%` stub). |
| P95 latency | 500 | `< 5 ms` | `<= +5 ms` | `< +1.6 ms` | **FIXABLE BY CODE/DESIGN** (currently `+13.38 ms` from `247 POSTs/1k` storm + main-thread work). |
| P95 latency | 1k | `< 5 ms` | `<= +10 ms` (below sat) | `+1.56 ms` | **NEEDS DESIGN CHANGE** (currently saturated at `983 RPS`, `+266.71 ms` queueing). |
| CPU | 1k | `100 us/req` | `<= 200 us/req` | `231.3 us` (`post-otel`) / `171.5 us` (worker) | **Orig: NOT ACHIEVABLE** (`capture-otel` `128.3` + worker `171.5` = `299.8 us`). **Cand: UNREALISTIC** with OTel + 5-ev scrub (`post-otel` alone = `231.3 us`). |
| CPU | 5k / 10k | `20 us` / `10 us/req` | `<= 200 us/req` | `85.3 us` (`post-otel @ sat`) + `171.5 us` (worker) = **`256.8 us`** | **Orig: NOT ACHIEVABLE** (`8.6×` / `17.2×` over in worker alone). **Cand: UNREALISTIC** at 100% 5-ev scrub (`256.8 us > 200 us`). |
| Memory | 1k / sat | `< 50 MiB` | `<= 100 MiB` | Idle **`+51.3 MiB`** · `post-otel` `+76.1 MiB @ 1k` / `+129.5 MiB @ sat` | **Orig: NOT ACHIEVABLE** (exceeded before request #1). **Cand: NOT ACHIEVABLE at sat** (`103.6–129.5 MiB` stub alone); **NEEDS DESIGN CHANGE** at `<= 1k` (`< 24 MiB` headroom above `post-otel`). |
| Soak flatness | 30m @ 770 | — | `< 5 MiB` growth post-warmup | `5–30m`: `457.6 → 455.5 MiB` (`+1.55 MiB/10m`); `heap` `10–30m`: `-0.41 MiB/10m` | **Cand flatness: PASS** (`5–30m`); **steady level `+391 MiB` FAIL**. |
| Overload | 5k / 10k | — | `>= 80%` plain, `<= +50 ms`, no crash | `19.1%` / `10.2%`, `+389` / `+371 ms` | **NEEDS DESIGN CHANGE** (throughput ceiling `~1k`); crash/integrity/recovery **PASS**. |

**Recommended owner-review limits (~1.5×–2× stub floor):**
- **With OTel `Http` + `Express` kept:** sat loss **`<= 60%`**, CPU @ 1k **`<= 350–460 us/req`** (`35–46 pp`), Memory **`<= 115–150 MiB @ 1k`** / **`<= 195–260 MiB @ sat`**, P95 @ 1k (below sat) **`<= +3–5 ms`**.
- **Without OTel (native lightweight hooks):** sat loss **`<= 5%–6%`**, CPU **`<= 50–100 us/req`**, Memory **`<= 25–40 MiB`**.

---

## 4. Full Ablation Matrix (`5k` RPS, 5/5 valid each, `ablation-summary.json`)

> Marginal = `Full (row04) − Without X`. Standalone = `X alone over plain Express`.

| Row / Variant | Valid | Ev/req | ON RPS | ΔRPS (Marg) | ΔCPU us/req | ΔCPU Marg | ΔMem MiB | ΔMem Marg | ΔP95 ms |
|---------------|------:|-------:|-------:|------------:|------------:|----------:|---------:|----------:|--------:|
| 1. Plain Express (OFF) | 5/5 | 0 | 4,992.8 | — | 0 | — | 0 (`65.5`) | — | 0 (`6.54`) |
| 2. OTel-only (`Http+Express`) | 5/5 | 0 | 4,983.4 | `-4,004.8` | `+59.5` | `+1,458.1` | `+98.0` | `+310.2` | `+14.6` |
| 3a. OTel `Http`-only | 5/5 | 0 | 4,967.9 | `-3,989.3` | `+72.5` | `+1,445.1` | `+92.5` | `+315.7` | `+28.6` |
| 3b. OTel `Express`-only | 5/5 | 0 | 4,972.2 | `-3,993.6` | `-10.8` | `+1,528.3` | `+8.6` | `+399.6` | `+0.1` |
| **4. Full SDK (`be13483`)** | **5/5** | **5.09** | **978.6** | **0** | **`+1,517.6`** | **0** | **`+408.2`** | **0** | **`+389.3`** |
| 5. SDK no middleware | 5/5 | 3.03 | **1,636.3** | **`-657.7`** | `+893.6` | **`+623.9`** | `+329.1` | **`+79.1`** | `+224.6` |
| 6. No `eventEmitterPatch` | 5/5 | 5.08 | **1,093.8** | **`-115.2`** | `+1,333.7` | **`+183.9`** | `+402.9` | `+5.3` | `+326.4` |
| 6. No `http` only (`https:true`) | 5/5 | 5.09 | 981.9 | `-3.3` | `+1,533.7` | `-16.1` | `+399.1` | `+9.0` | `+391.5` |
| 6. No `https` only (`http:true`) | 5/7 | 5.09 | 980.9 | `-2.3` | `+1,493.0` | `+24.5` | `+403.4` | `+4.8` | `+381.8` |
| 6. **No `http` AND `https`** | 5/5 | 4.04 | **1,612.4** | **`-633.8`** | `+904.7` | **`+612.8`** | `+360.8` | **`+47.3`** | `+224.7` |
| 6. No `fetch` | 5/8 | 5.08 | 1,038.4 | `-59.8` | `+1,442.9` | `+74.6` | `+407.4` | `+0.7` | `+367.2` |
| 6. No `axios` | 5/6 | 5.08 | 1,001.5 | `-22.9` | `+1,466.5` | `+51.1` | `+376.4` | `+31.8` | `+391.5` |
| 6. No `express` inst | 5/5 | 3.03 | **1,577.1** | **`-598.5`** | `+894.0` | **`+623.6`** | `+350.6` | **`+57.6`** | `+225.8` |
| 6. No `fastify` inst | 5/6 | 5.08 | 996.7 | `-18.1` | `+1,456.3` | `+61.2` | `+397.1` | `+11.1` | `+376.3` |
| 7. No worker (inline) | 5/6 | 5.11 | **805.4** | **`+173.2`** | `+1,540.5` | `-22.9` | `+370.4` | `+37.8` | **`+796.8`** |
| 8a. No scrubber | 5/6 | 5.08 | 1,018.5 | `-39.9` | `+1,311.0` | **`+206.6`** | `+394.6` | `+13.5` | `+384.3` |
| 8b. No normalizer | 5/6 | 5.09 | 1,002.6 | `-24.0` | `+1,455.9` | `+61.7` | `+387.4` | `+20.8` | `+377.4` |
| 9a. Transport `noop-sink` | 5/5 | 0 | **1,250.8** | **`-272.2`** | `+1,143.4` | **`+374.2`** | `+337.8` | **`+70.4`** | `+317.3` |
| 10. Single ALS (`context.js`) | 5/6 | 5.08 | 1,036.7 | `-58.1` | `+1,457.0` | `+60.6` | `+401.5` | `+6.6` | `+372.1` |

*(Interaction gap highlight: standalone `ExpressInstrumentation` is **`-10.8 us/req` & `+8.6 MiB`**, yet its marginal cost inside full SDK is **`623.6 us/req` & `57.6 MiB`** — a **`634.4 us/req` & `49.0 MiB` interaction** because it only emits 2 child spans when `HttpInstrumentation` provides a parent SERVER span! Also note `http:false` alone leaves `HttpInstrumentation` active via `https:true` — `src/instrumentation/auto-instrument.ts:618-626`.)*

---

## 5. Ranked Root Causes (Quantified Share of Gap)

1. **Per-event amplification + `localFallback` feedback cliff (`5` ev/req → `4,895 ev/s` pushes main thread over `99.9%` ELU)** — *Share:* **`41.1%` of `5k` CPU gap (`623.6–623.9 / 1,517.6 us/req`)**, **`+61–67%` throughput (`979 → 1,577–1,636 RPS`)**, **`14.1–19.4%` of mem gap (`57.6–79.1 / 408.2 MiB`)**; dropping from `5` to `4` ev/req alone eliminates `localFallback` (`2,500–3,022 → 0`; `r(localPct, p95) = 0.846` in `hyp-worker-starve-corr.json`, though `workerElu` is only `0.173`). *Evidence:* `abl-row05-sdk-no-mw-5k.json`, `abl-row06-no-express-inst-5k.json`, `abl-row06-no-http-https-5k.json`, `hyp-events-micro.json`, `hyp-events-overlap.json`. *Confidence:* **PROVEN**. *Fixability:* **Design change** (omit redundant standalone spans or Express layer spans; raise/decouple `MAX_GENERAL_JOBS` reply draining).
2. **Upstream OTel `HttpInstrumentation` (+ `Express` interaction) floor** — *Share:* **`39.5%` sat throughput loss** (`post-otel` stub), **`+98.0 MiB` standalone (`24.0%` of `408.2 MiB` mem gap; `92.5 MiB` from `HttpInstrumentation` alone)**, **`+128–231 us/req` @ 1k (`+59.5–72.5 us/req` @ 5k)**. *Evidence:* `phase2b-otel-fixed.txt`, `abl-row02-otel-only-5k.json`, `abl-row03a-otel-http-5k.json`, `abl-row03b-otel-express-5k.json`. *Confidence:* **PROVEN**. *Fixability:* **Dependency / Design change**.
3. **Transport path (wire `join` + `Buffer.from` + gzip + `fetch` + `costGovernor` warn storm)** — *Share:* **`24.7%` of `5k` CPU gap (`374.2 / 1,517.6 us/req`)**, **`17.2%` of `5k` mem gap (`70.4 / 408.2 MiB`)**, **`+27.8%` throughput (`979 → 1,251 RPS`)**; `assembleWire` `join` (`95.2 MiB`) + `byteLengthUtf8` (`82.7 MiB`) = `12.7%` of main-thread allocs. *Evidence:* `abl-row09a-noop-sink-5k.json`, `profile-main-5000-summary.json`. *Confidence:* **PROVEN**. *Fixability:* **Code fix** (streaming encoder + fix `costGovernor` `10 MiB/min` default logging 30+ min of warnings!).
4. **Unsaturated micro-batching storm (`firstQueuedAt` never reset + `MIN_BATCH_SIZE = 10`)** — *Share:* At **`500 RPS`**, fires **`247.0 POSTs/1k req`** (`avg 20.24 ev/batch`, `852 B/req` wire vs `669 B` @ 1k), driving CPU to **`+2,363 us/req`** (`+905 us/req` above saturated `1k`!) and P95 to **`+13.38 ms`**; at `770 RPS` soak, **`96.8 POSTs/1k`**; in `superseded-3ev/`, Patch 11 cut `135.9 → 80.5 POSTs/1k` (`-12.2 pp` CPU). *Evidence:* `phase3-p95-500.json`, `soak-summary.json`, `src/transport/transport-router.ts:37-47`, `superseded-3ev/hbatch-p11-1k.json`. *Confidence:* **PROVEN**. *Fixability:* **Code fix** (Patch 11 + raise `MIN_BATCH_SIZE`).
5. **Transient allocation churn (`90.5 MiB/s` main + `26.4 KiB/req` worker → `243 MiB` garbage in flight)** — *Share:* **`59.5%` of peak `408 MiB` memory delta (`183 MiB` dead `heapUsed` + `60 MiB` `arrayBuffers` freed by flush+GC)** and **`5.21%` GC self CPU + `371.8 us/req` GC/libuv/bg pool**. *Evidence:* `phase3-mem-phases.json`, `profile-main-5000-summary.json`, `hyp-alloc-worker-summary.json`. *Confidence:* **PROVEN**. *Fixability:* **Code / Design change**.
6. **Worker PII scrubbing (`188.4 us/req` live, `171.5 us/req` isolated)** — *Share:* **`13.6%` of `5k` CPU gap (`206.6 / 1,517.6 us/req` marginal in `row08a`)**, **`86–94%` of Cand `200 us/req` budget**, only `+4.1%` main-thread throughput (`979 → 1,019 RPS`). *Evidence:* `abl-row08a-no-scrubber-5k.json`, `profile-worker-be13483-summary.json`, `hbatch-be13483-1k.json`. *Confidence:* **PROVEN**. *Fixability:* **Design change** (relax full-object PII regex scanning / event count).
7. **`event-emitter-patch.ts` global listener wrapping** — *Share:* **`12.1%` of `5k` CPU gap (`183.9 / 1,517.6 us/req`)**, **`+11.8%` throughput (`979 → 1,094 RPS`)**, **`-62.9 ms` P95**. *Evidence:* `abl-row06-no-ee-patch-5k.json`. *Confidence:* **PROVEN**. *Fixability:* **Code / Design change** (opt-in or fast-path internal emitters).
8. **Pre-request-1 import/init footprint (`113.79 MiB` RSS = `+51.3 MiB` over plain Express)** — incl. `undici` (`+20.7 MiB` RSS, `16.125 MiB` `llhttp` WASM `JSArrayBufferData`), `zod` (`+10.8 MiB`), worker duplicate isolate (`+13.22 MiB`). *Share:* **`> 100%` of orig `50 MiB` gate before request #1**. *Evidence:* `phase3-mem-static-phases.json`, `mem-ab-retainers.json`, `hyp-init-breakdown.json`. *Confidence:* **PROVEN**. *Fixability:* **Dependency / lazy-load change**.
9. **`normalizer.ts` (`61.7 us/req`, `20.8 MiB`) & double-ALS `withContext` (`60.6 us/req` @ 5k, `1.55 us/call` micro) & `classifyEvent` 3×/event & `markFinalized` `.shift()` (`1.53%` CPU)** — *Share:* `~4%` each of `5k` CPU gap. *Evidence:* `abl-row08b-no-normalizer-5k.json`, `abl-row10-single-als-5k.json`, `hyp-context-micro.json`, `profile-main-5000-summary.json`. *Confidence:* **PROVEN**. *Fixability:* **Code fix**.
10. **`fetch`/`axios`/`fastify` auto-instrumentation toggles** — `no-fetch` `-74.6 us/req` (`+60 RPS`), `no-axios` `-51.1 us/req` (`-31.8 MiB`), `no-fastify` `-61.2 us/req` (`+18 RPS`; within noise/minor). *Confidence:* **LIKELY**. *Fixability:* **Config / lazy-load**.

---

## 6. Refuted / Corrected Hypotheses
- **`H-batch` at saturated `1k` (`5` ev/req):** **REFUTED at `1k` saturated** (`55.1` vs `52.3 POSTs/1k`, `90.7` vs `95.6 ev/batch`), **but PROVEN at unsaturated `500 RPS` (`247.0 POSTs/1k`) and `770 RPS` soak (`96.8 POSTs/1k`)**!
- **`H-worker-starve` as worker CPU saturation:** **CORRECTED** — `workerElu` is only **`0.168–0.177`**! `localFallback` (`r = 0.846` with P95) is triggered by **main-thread stalls blocking IPC reply draining** past `MAX_GENERAL_JOBS = 1024`.
- **`H-socket` (`writev` caused by many small writes):** **REFUTED** — `hyp-socket-writev.json` shows `1.000` `_write`/req (`214 B` response, identical to OFF) and only `0.0587` `_writev`/req (**`13,483 B`/`_writev`**, `2` chunks = header + gzipped body).
- **`18 × 10k` `TransportEventQueue` rings as major RSS driver:** **REFUTED** — only **`+2.6 MiB` RSS / `+1.3 MiB` heap** (`hyp-init-breakdown.json`).
- **30-min soak memory leak:** **REFUTED** — RSS is flat `457.6 → 455.5 MiB` across `5–30m` (`1.15M` reqs), `queuedTotal = 0`, heap snapshot growth only `+5.5 MiB` (`1.36 MiB` active zlib buffers).
- **Prior `107 us/req` worker cost claim:** **CONTRADICTED** — live `be13483` worker = **`188.4 [178.7..193.7] us/req`**, isolated = **`171.5 us/req`**.

---

## 7. Recommended Fix Order (Bounded Gains & Test Risk)
1. **Batching & logger storm (Patch 11 + raise `MIN_BATCH_SIZE` in `transport-router.ts:37-47` + raise/throttle `costGovernor` `10 MiB/min` warn in `cost-governor.ts:77,175-184`)** — *Gain:* up to **`-900 us/req` @ 500 RPS** (`247 → ~10 POSTs/1k`), fixes P95 `+13.38 ms` @ 500 and 30-min stderr flood. *Risk:* low (`batch-reset-flush.test.ts`, `batch-manager.test.ts`).
2. **Stop duplicating standalone spans alongside `trace.rootSpan` (and/or make Express layer spans opt-in)** — *Gain:* **`~613–624 us/req`** (`+61–67%` throughput), **`-47–79 MiB` RSS**, eliminates `localFallback` cliff. *Risk:* affects `VERIFY_IDS=1 SPAN_RATE=1` contract & `trace-aggregator.test.ts` (owner approval required).
3. **Disable/scope `eventEmitterPatch` & collapse double-ALS `withContext` + cache `loadShedder.classifyEvent` + O(1) `markFinalized`** — *Gain:* **`~184 + 61 = 245 us/req`**. *Risk:* `event-emitter-patch.test.ts`, `correlation-group-admission.test.ts`, `trace-aggregator.test.ts`.
4. **Replace/stream `assembleWire` (`join` + `Buffer.from` = `178 MiB/15s` allocs) & decouple `localFallback` burst cap from main-thread pause** — *Gain:* part of **`374 us/req` / `70 MiB`** transport gap + eliminates `r = 0.846` P95 spike. *Risk:* `wire-snapshot.test.ts`, `pipeline-dispatch.test.ts`, `Adversarial Test #6` (`< 40 MB` without `gc()`).
5. **Cut eager import footprint (`undici` `+20.7 MiB`, `zod` `+10.8 MiB`)** — *Gain:* **`~30 MiB`** pre-request-1 RSS. *Risk:* `p0-1-import-side-effects.test.ts`, `verify-node-runtime.mjs`.
6. **Strategic owner decision: replace upstream OTel `Http` + `Express` instrumentation (or exclude OTel from limits)** — *Gain:* **`39.5%` sat loss, `128–231 us/req`, `67–129 MiB`**.
7. **Fix `auto-instrument.ts:588-615` re-init guard on Node `v26.15.1`** — fixes `simplified-remote-config.test.ts:332` and recovery re-init skipping `http`.

---

## 8. Decisions Needed from Owner & Honest `NOT RUN` / Caveats
**Owner decisions needed:**
1. Which RPS tier and limit set governs ship readiness (Original vs Candidate vs ~`1.5×–2×` stub floor)?
2. Does upstream OTel `Http` + `Express` cost count toward SDK limits? (Forces Feasibility on Throughput, CPU, and Memory.)
3. May `5` ev/req (duplicate standalone spans) or `100%` sampling + full PII scrub be relaxed above a load threshold?
4. How should Node `v26.15.1` `http.request.__wrapped` re-init (`simplified-remote-config.test.ts:332`) be handled?

**`NOT RUN` / caveats / audit trail:**
- **Minor `NOT RUN` sub-variants:** `abl-row03a/03b`, `row06-*`, and `row10` were run at **`5k` only** (not duplicated at `1k`, because `5k` isolates saturation capacity cleanly); `worker` `--cpu-prof` used synthetic 2k-req driver rather than live IPC inspector; `soak` `5–30m` is flat (`+1.55 MiB/10m`), though `2–30m` slope is `+4.74 MiB/10m` because `2m` hadn't completed OS arena expansion.
- **First soak attempt (`t=0..160s`)** hit an IPC collision during the `warmup` snapshot; fixed in `scratch/diag/soak-bench.mjs` (`samplingBusy` guard) and re-run cleanly for the full `1,800 s` (`soak-summary.json`).
- **Discarded / superseded logs retained for audit:** `discarded-phase0-fail/abl-row02-otel-only-1k.*`, `phase0-env-mid-ablation.txt`, `phase0-env-resume-1.txt`, `phase0-env-resume-2.txt`, `phase0-env-resume-3.txt`, `phase0-env-resume-4.txt`, and `superseded-3ev/` (initial `file://` express import bypassed OTel's Express hook -> `3` ev/req instead of `5`).
- **Missing original script:** `payload-check.mjs` does not exist in repo, `scratch/`, or `git log --all`; `scratch/diag/cjs-worker-smoke.mjs` is an unvalidated substitute.
- **Host caveats:** Windows power plan remained **`Balanced`** throughout; Windows Defender exclusions unreadable without Administrator elevation (`N/A`).
