# Fix 3 Results — Default `sampling.spans = 0` & Embedded Span Tree Completeness (`fix3-duplicate-spans`)

- **Parent branch / commit:** `fix2-reinit-guard` @ `6eff92f` (rebased from `947b50d`; base: `be13483`).
- **Companion branch:** `fix-ci-hygiene` @ `d7cd608` (rebased onto `6eff92f`, pushed to `origin/dev/fix-ci-hygiene`).
- **Host / Runtime:** Node `v26.15.1`, Windows 11, i5-13420H (12T), `BatteryStatus=2` (AC), `Balanced` plan *(NOT High Performance; single-host load gen — upper-bound caveat)*. OneDrive emptied `88–120` dirs inside the primary checkout's `node_modules` and locked `dist/core/init.js` (`TS5033`), so builds, the full `1,009`-test suite, and all benchmarks ran in isolated worktrees outside OneDrive (`C:/Users/vikas/AppData/Local/Temp/sdk-wt/{fix2,fix3,diag}`).
- **Phase 0 pre-flight (`task-1572`, outside OneDrive):** **PASS** — `1k OFF: 997.8 RPS, P95 2.94 ms` (`< 5 ms`); `5k OFF: 4,934.8 RPS, P95 12.76 ms` (`>= 4,500 RPS, < 15 ms`).
- **Production deployment requirement (Item 1):** The config compiler was **NOT** touched. **`DEFAULT_SAMPLING.spans = 0` takes effect only when the remote config server stops sending `sampling.spans: 1`** (today `remote-config.json:91` and backend configs still override defaults). Keep `/api/v1/spans` route, `SpanEvent` schema, and `RouteRegistry` intact for opt-in and late spans.

---

## 1. Embedded-Children Completeness Audit (Item 2a–2c)

Comparison of every field produced by `spanToEvent` (`src/tracing/tracer.ts:258-306`) vs embedded nodes produced by `TraceAggregator.buildTree`'s `createNode` (`src/tracing/trace-aggregator.ts:715-731`) and `TraceDocument` (`trace-aggregator.ts:654-672`):

| Field | On standalone `SpanEvent` | On embedded `rootSpan` / child | Used by backend `events_spans` / rollups? | Status |
|---|---|---|---|---|
| `spanId`, `traceId`, `parentSpanId` | Yes | Yes | Yes (keys & hierarchy) | Carried |
| `name`, `kind` | Yes | Yes | Yes | Carried |
| `startTime`, `endTime`, `duration`, `exclusiveDuration` | Yes | Yes *(note: `buildTree` lines `758-766` widen parent bounds to envelop children)* | Yes (latency/duration) | Carried |
| `status`, `statusMessage` | Yes | Yes | Yes (error/status) | Carried |
| `attributes` (`db.system`, `db.statement`, `db.operation`, `http.method`, `http.url`, `http.status_code`, `peer.service`, `net.peer.name`, `attributes.aiResponse`) | Yes | Yes (preserved verbatim through `normalizeEvent` + `SecurityScrubber`) | Yes (DB, HTTP, peer rollups; `aiResponse` attribute preserved on child — backend `writeTraceSpanTree` flattener must map it to `ai_response` if desired) | Carried |
| `events` (incl. `exception` events) | Yes | Yes | Yes (error/exception details) | Carried |
| `links` | Yes | Yes | Optional | Carried |
| `children` | No | Yes (`AggregatedSpan[]`) | Yes (tree recursion) | Carried |
| `metadata` (incl. `serviceName`, `applicationName`, `projectId`, `environment`, `release`, `sdkName`, `sdkVersion`) | Per-span | Root `TraceDocument.metadata` only (`trace-aggregator.ts:662`, overwritten with authoritative `client.metadata` from `applyRemoteIdentity` at `src/core/client.ts:144-160`) | Yes (service name) | Carried on `TraceDocument` |
| `requestId`, `sessionId`, `userId`, `tenantId` | Per-span | Root `TraceDocument` only (`trace-aggregator.ts:663-666`) | Trace-level correlation | Root-only (not per-child) |
| `aiResponse` (top-level property) | **No** (`spanToEvent` has no top-level `aiResponse` field; zero matches in `src/` for `aiResponse`/`ai_response`/`gen_ai`) | **No** (if passed as span attribute `attributes.aiResponse`, it **is** carried) | Backend DB column `ai_response` (written by `writeSpans`, NOT yet by backend flattener per owner) | **Backend gap if expected from `writeTraceSpanTree`; SDK carries `attributes.aiResponse`** |
| `eventId` | Yes | No | Standalone event dedup only | **Not carried** (per Item 2c) |
| `type` (`'span'`) | Yes | No | Discriminator on `/api/v1/spans` | **Not carried** (per Item 2c) |
| `isSampled` | Yes | No | Head-sampling gate only | **Not carried** (per Item 2c) |
| `traceFlags` | Yes | No | W3C sampling flag only | **Not carried** (per Item 2c) |
| `parentIsRemote` | Yes | No | Local-root detection in aggregator | **Not carried** (per Item 2c) |
| `resource` (per-span provider labels) | Yes | No (`TraceDocument` uses batch/client `metadata` + `resource`) | Only if external OTel providers supply distinct per-span labels | **Not carried** (per Item 2c) |
| `__lynktraceInternal`, `__pulseInternal` | Internal | Root `TraceDocument` only (stripped before wire) | No (stripped by `event-pipeline.ts:900`) | Internal only |

### Item 2d — 5,000 `maxSpansPerTrace` & Deep Tree Verification
- **Gap found & fixed:** `normalizer.ts:105` and `security-scrubber.ts:210` previously capped `trace` traversal at `50,000` nodes (and scrubber used `MAX_SCRUB_TOTAL_STRING_CHARS = 512 KiB`), which would silently strip fields/attributes on realistic 5,000-span traces (`~5k × 10 attrs ≈ 50k+` nodes).
  - Raised trace budgets to `250,000` nodes and `4 MiB` string chars in `normalizer.ts` and `security-scrubber.ts`.
  - Added `truncatedTraceNodes` counter in `normalizer.ts` (`getNormalizationStats()`).
  - Added `truncatedSpans` counter in `TraceAggregator` (`getTraceAggregatorCounters()`), incremented in `convertSpanEvent` (`src/tracing/tracer.ts:148`) when `costGovernor.canCreateSpan` or `canContinueTrace` blocks a span.
- **Note on `mapSpanTree` (`src/utils/span-tree.ts:10,19`):** Allows up to `10,000` spans iteratively (no recursion stack overflow).
- **Verified in `tests/unit/fix3-duplicate-spans.test.ts`:** 5,000-span wide trace (5 attrs each) survives `normalizeEvent` + `SecurityScrubber.scrub` with `truncatedTraceNodes === 0` and `countTreeSpans === 5,000`; depth-100 linear chain survives with `treeDepth === 100`; span `#5,001` is blocked by `costGovernor` and increments `truncatedSpans === 1`.

### 5,000-Span Memory Check on Raised Normalizer / Scrubber Budgets
Measured with `node --expose-gc scratch/diag/mem-5k-trace.mjs C:/Users/vikas/AppData/Local/Temp/sdk-wt/fix3` (Node `v26.15.1`, keeping `[input, norm, scrubbed]` live simultaneously during each measurement, then releasing and forcing GC before the next profile). `truncatedTraceNodes === 0` on all 3 profiles:

| Profile (5,000 spans) | Input JSON (MiB) | Output JSON (MiB) | Duration (ms) | RSS before → input → norm → scrub (MiB) | RSS peak Δ (MiB) | Heap used Δ (MiB) | Post-GC RSS / Heap (MiB) |
|---|---:|---:|---:|---|---:|---:|---|
| `realistic-5k-5attrs-40B` | `2.06` | `2.06` | `124.8` | `44.84 → 50.08 → 57.98 → 61.24` | **`+16.39`** | `+10.78` (`6.11 → 16.88`) | `62.71 / 12.13` |
| `heavy-5k-15attrs-128B` | `9.74` | `6.27` | `331.3` | `62.75 → 82.57 → 90.09 → 102.07` | **`+39.33`** | `+17.92` (`6.36 → 24.29`) | `100.02 / 21.05` |
| `worst-5k-30attrs-512B` | `68.27` | `7.73`* | `1,087.5` | `100.02 → 263.30 → 196.28 → 205.20` | **`+163.27`** | `+102.69` (`6.36 → 109.05`; `155.54` at input) | `207.53 / 103.36` |

*\*Bounded by the `4 MiB` string-char budget inside `normalizer.ts` / `security-scrubber.ts`; the `+163.27 MiB` RSS spike on the synthetic worst case is dominated by the `68.27 MiB` raw input trace (`heapUsed 155.54 MiB` before normalization), after which normalized + scrubbed output drops to `7.73 MiB` JSON.*

---

## 2. Tail-Promoted & Late Spans (Items 3 & 4)
- **Tail-promoted spans (Item 3):**
  - `TraceAggregator.flushTrace` (`src/tracing/trace-aggregator.ts:700`) skips standalone re-emission when `SamplingEngine.getInstance()?.standaloneSpansDisabled()`.
  - **Deliberate tail-promoted-trace behavior change:** `processTraceDocument` (`src/core/event-pipeline.ts:137-140,956-958`) previously ran head `sampling.shouldSampleTrace(...)` even on `tailSampled: true` documents, silently dropping promoted error/slow traces whenever head `sampling.traces === 0`. Now `tailSampled === true` documents bypass head trace sampling so tail-promoted traces are actually emitted with all promoted spans preserved inside `rootSpan.children` (while standalone spans remain suppressed when `sampling.spans === 0`). This is an intentional behavior change relative to `be13483`/`fix2` whenever `sampling.traces === 0` and tail promotion fires.
- **Late spans (Item 4):**
  - `TraceAggregator.addSpan` returns `'buffered' | 'late' | 'ignored'` (`trace-aggregator.ts:392-452`). When `finalizedTraces.has(traceId)`, it returns `'late'` instead of silently dropping.
  - `AggregatorSpanProcessor.onEnd` passes `isLate` to `exportStandalone(traceEvent, isLate)` (`tracer.ts:174-184,342-345`), which bypasses `standaloneSpansDisabled()`, increments `lateSpansEmitted`, and calls `processFinishedSpan(event, true)` (bypassing `sampling.shouldSampleSpan` in `event-pipeline.ts:954`).
  - **Caveat:** Late spans still require `event.isSampled === true` (head-sampled trace) and do not re-open/resurrect the finalized `TraceDocument`. Backend `writeSpans` handles `/api/v1/spans`.

---

## 3. Code & Test Changes (Items 1–6)
- `src/constants/defaults.ts:84`: `DEFAULT_SAMPLING.spans: 1 → 0`.
- `src/core/event-pipeline.ts`: `bypassSpanSampling` parameter for late standalone spans + tail-promoted `TraceDocument`s.
- `src/tracing/trace-aggregator.ts`: `'late' | 'buffered' | 'ignored'` return from `addSpan`, `lateSpansEmitted` & `truncatedSpans` counters + `getTraceAggregatorCounters()`, skip tail-promoted standalone emit when `standaloneSpansDisabled()`.
- `src/tracing/tracer.ts`: `recordTruncatedSpan()` on `costGovernor` block, `exportStandalone(event, isLate)` with `recordLateSpanEmitted()`.
- `src/processors/normalizer.ts`: `MAX_TRACE_OBJECT_NODES = 250_000`, `MAX_TRACE_STRING_CHARS = 4 MiB`, `truncatedTraceNodes` counter.
- `src/processors/security-scrubber.ts`: trace scrub budget `250,000` nodes / `4 MiB` string chars.
- `tests/integration/public-telemetry-metadata.test.ts:167`: added explicit `spans: 1` (tests `/api/v1/spans` route end-to-end). *(The other 4 listed files — `axios-trace-propagation`, `partial-fix-wire`, `tracing-adversarial-audit`, `db-request-tracing` — already set `spans: 1` explicitly in their fixtures and were left untouched.)*
- `tests/unit/fix3-duplicate-spans.test.ts` (new, 6/6 pass): default `spans=0` + intact route/registry, `2 ev/req` (`spans=0`) vs `5 ev/req` (`spans=1`) with raw TCP client + equal embedded span count, embedded child attribute completeness (`db.*`, `http.*`, `peer.*`, `aiResponse`, status/error, duration, `metadata.serviceName`), 5,000-span + depth-100 + `truncatedSpans`, tail-promoted `TraceDocument` retention, and late span bypass + `lateSpansEmitted`.

### Verification (`sdk-wt/fix3`, Node `v26.15.1`)
- **Build:** `tsc` (ESM) exit `0`, `build-cjs.mjs` exit `0` (`169` files), `tsc -p tsconfig.test.json` exit `0`.
- **Full single-pass test suite (`task-1563`):** **`1,009 / 1,009` PASS** — **`902/902` unit** (`259.6 s`), **`107/107` integration** (`195.6 s`), `0` failed, `0` skipped, `0` todo.
- **Contract / package checks (`task-1557`):** `verify-node-runtime.mjs` exit `0`, `verify-sdk-events.mjs` exit `0` (`9` types), `verify-package.mjs` exit `0` (`338 .js files, ESM + CJS present`).

---

## 4. Benchmark Results — Realistic Config `batchSize: 2000 / flushIntervalMs: 5000` (Items 0 & 8)

Harness: `scratch/diag/run-fix3-bench.mjs` → `scratch/diag/bench-variant.mjs` (`5` alternating ON/OFF pairs × `15 s`, `VERIFY_IDS=1`, empty temp `LOCALAPPDATA`, realistic `CONFIG_OVERRIDE` matching `defaults.ts` — no `100 ms` / `500`-batch stub override). All runs started on AC (`BatteryStatus=2`, `Plan=Balanced`).

*(An earlier `fix3-sr0-500` attempt was discarded because AC unplugged mid-run between run 2 and run 3 — `offCpu` jumped from `141.8–187.6` to `262.6–287.5 us/req`, `onP95` spiked to `346.53 ms`, and `fix3-sr0-1000` immediately aborted with `BatteryStatus=1`. Both `fix3-sr0-500` and `fix3-sr0-1000` below are clean AC reruns with `POST_BATTERY=2` verified.)*

| Variant / Tier | Valid | Host start (`AC / FreeRAM / CPU%`) | ON RPS | Ev/req | Emb / Std per req | POSTs/s (tot) | POSTs / 1k req | Ev / batch | P95 Δ (ms) | CPU Δ (us/req) | RSS Δ (MiB) | `mainElu` | `localFb` | Drops |
|---|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **`fix2` `500` `SPAN_RATE=1`** | 5/5 | `2 / 3.32G / 36.9%` | `499.80` `[499.53..499.80]` | `5.00` | `3.00 / 3.00` | `5.00` `[4.60..5.67]` | `10.01` | `499.67` | `+10.20` `[8.87..10.82]` | `+1,747.0` `[1,664.6..2,137.7]` | `+327.9` `[304.1..344.3]` | `0.70` | `0` | `0` |
| **`fix2` `500` `SPAN_RATE=0`** | 5/5 | `2 / 3.57G / 49.3%` | `499.73` `[498.20..499.93]` | `2.00` | `3.00 / 0.00` | `2.60` `[2.20..2.60]` | `5.20` | `384.56` | `+6.85` `[6.15..7.69]` | `+1,500.0` `[1,469.7..1,625.2]` | `+302.6` `[294.6..322.3]` | `0.64` | `0` | `0` |
| **`fix3` `500` default (`sr=0`)** | 5/5 | `2 / 3.07G / 42.7%` | `499.80` `[499.67..499.87]` | **`2.00`** | **`3.00 / 0.00`** | **`2.20`** `[2.20..2.60]` | **`4.40`** | **`454.36`** | **`+6.04`** `[4.22..6.99]` | **`+1,325.3`** `[733.2..1,338.1]`* | **`+284.4`** `[283.0..315.5]` | **`0.55`** | **`0`** | **`0`** |
| **`fix2` `1k` `SPAN_RATE=1`** | 5/5 | `2 / 3.51G / 38.5%` | `785.80` `[524.67..847.53]` | `5.00` | `3.00 / 3.00` | `8.47` `[5.53..9.20]` | `10.64` | `470.14` | `+436.18` `[417.42..994.84]` | `+1,611.7` `[1,568.1..2,310.9]` | `+399.2` `[372.0..423.8]` | `1.00` | `709` `[359..6,695]` | `0` |
| **`fix2` `1k` `SPAN_RATE=0`** | 5/5 | `2 / 3.39G / 29.6%` | `999.67` `[999.60..999.87]` | `2.00` | `3.00 / 0.00` | `4.27` `[4.27..5.07]` | `4.27` | `468.69` | `+22.64` `[20.08..35.18]` | `+1,125.0` `[1,063.7..1,239.7]` | `+306.0` `[297.0..434.3]` | `0.89` | `0` | `0` |
| **`fix3` `1k` default (`sr=0`)** | 5/5 | `2 / 2.89G / 64.7%` | **`999.40`** `[999.20..999.47]` | **`2.00`** | **`3.00 / 0.00`** | **`4.27`** `[4.27..5.07]` | **`4.27`** | **`468.72`** | `+45.45` `[21.09..50.60]` | **`+1,073.0`** `[1,023.9..1,154.2]` | **`+306.7`** `[300.1..335.1]` | **`0.87`** | **`0`** | **`0`** |

*\*`fix3-sr0-500` run 2 had `offCpu=12.4 us/req` (Windows `process.cpuUsage()` 15.6 ms timer quantization on low-CPU OFF run); runs 3–5 were `1,325.3–1,338.1 us/req`, `r1` was `733.2 us/req`.*

### `sr=0` CPU Measurement Caveat (Windows 15.6 ms Quantization)
On lightly loaded 15 s OFF windows, Windows `process.cpuUsage()` quantizes in `15.625 ms` ticks, causing occasional under-reported `offCpu` values (`offUs/ok` = `cpuTotalUs / ok`) and artificially inflated `Δ = onUs/ok − offUs/ok`. Raw per-run values from `scratch/diag/fix3-bench/*sr0*.json`:

- `fix2-sr0-500` (none quantized): `r1: 175.1/1,675.2/1,500.0`, `r2: 187.7/1,685.7/1,498.0`, `r3: 120.8/1,694.8/1,573.9`, `r4: 216.8/1,842.0/1,625.2`, `r5: 244.1/1,713.8/1,469.7` → all-5 median **`1,500.0 us/req`**.
- `fix3-sr0-500` (`r2` quantized, `offCpu=12.4`, `offMain=4.1 us/req`): `r1: 214.8/948.0/733.2`, **`r2: 12.4/1,325.1/1,312.7`**, `r3: 166.6/1,494.7/1,328.1`, `r4: 191.7/1,529.8/1,338.1`, `r5: 204.4/1,529.7/1,325.3` → excluding `r2` (4 runs): median **`1,326.7 us/req`** `[733.2..1,338.1]` (vs all-5 `1,325.3`; note `r1` had lower `onCpu=948.0`, `r3–r5` tight at `1,325.3–1,338.1`).
- `fix2-sr0-1000` (`r1, r5` quantized/low, `offCpu=46.8, 51.1`): **`r1: 46.8/1,286.6/1,239.7`**, `r2: 91.7/1,252.2/1,160.5`, `r3: 141.8/1,209.5/1,067.7`, `r4: 153.1/1,216.8/1,063.7`, **`r5: 51.1/1,176.1/1,125.0`** → excluding `r1, r5` (3 runs): median **`1,067.7 us/req`** `[1,063.7..1,160.5]` (vs all-5 `1,125.0`).
- `fix3-sr0-1000` (`r4` quantized/low, `offCpu=45.8`): `r1: 117.8/1,269.9/1,152.1`, `r2: 108.4/1,132.3/1,023.9`, `r3: 139.7/1,212.7/1,073.0`, **`r4: 45.8/1,200.1/1,154.2`**, `r5: 95.8/1,136.5/1,040.7` → excluding `r4` (4 runs): median **`1,056.9 us/req`** `[1,023.9..1,152.1]` (vs all-5 `1,073.0`).

*(Note: `fix2-sr1` benchmark runs did not exhibit quantized OFF runs.)*

### Integrity, Tree-Span Parity, Wire Bytes & Queue High-Water Marks
- **Integrity (`5/5` valid on all 6 datasets):** `unpaired=0, invalid=0, badTrace=0`; `missingSpans=0, extraSpans=0` on both `SPAN_RATE=1` runs.
- **Tree-span-count parity (Item 6):**
  - `500 RPS`: `fix3-sr0` `3.0000` embedded/req == `fix2-sr1` `3.0000` embedded/req == `fix2-sr1` `3.0000` standalone/req (`diff = 0.0000`).
  - `1k RPS`: `fix3-sr0` `3.0000` embedded/req == `fix2-sr1` `3.0000` embedded/req == `fix2-sr1` `3.0000` standalone/req (`diff = 0.0000`).
- **Wire / raw bytes per req:**
  - `500`: `8,253.8 → 3,264.0 raw B/req` (`-60.5%`), `653.6 → 307.8 wire B/req` (`-52.9%`).
  - `1k`: `8,254.9 → 3,263.8 raw B/req` (`-60.5%`), `633.4 → 302.2 wire B/req` (`-52.3%`).
- **Queue high-water marks (max across 5 runs, incl. 3 s @ 1k warmup):**
  - `fix2-sr1-500`: `spans=4,598, traces=1,502, requests=1,517` → `fix3-sr0-500`: `spans=0, traces=949, requests=1,520`.
  - `fix2-sr1-1000`: `spans=3,387, traces=1,005, requests=1,978` → `fix3-sr0-1000`: `spans=0, traces=1,240, requests=1,497`.
- **Raw JSONs:** `scratch/diag/fix3-bench/{fix2-sr0-500,fix2-sr1-500,fix2-sr0-1000,fix2-sr1-1000,fix3-sr0-500,fix3-sr0-1000}.json`.

---

## 5. Branch `fix-ci-hygiene` (Item 7) — Two Separate Commits & CI Results
- **Commits on `fix-ci-hygiene` (rebased onto `fix2-reinit-guard` `6eff92f`, pushed to `origin/dev/fix-ci-hygiene` as `d7cd608`):**
  1. `91790ba`: `fix(test): use const for clock in fix1-batching.test.ts` (line 354 `prefer-const`).
  2. `d7cd608`: `chore(deps): hoist picomatch@4.0.7 and nest picomatch@2.3.2 for npm 10 ci` (zero version changes; local `npm@10.9.0 ci` & `npm@11 ci` both exit `0`).
- **CI progression (note: `fix3-duplicate-spans` itself was NOT pushed to CI — only `fix2-reinit-guard` + `fix-ci-hygiene` ran on GitHub Actions):**
  - Run `50591760943` (`6ab7896`, pre-fixes): `Unit tests` failed on `p0-3`, `env-configuration:129`, `single-flight`, `startup-resilience`, and `fix1-batching.test.js:396` (`cancelled 64` on Node `20.19`/`22.12`).
  - Run `50614934767` (`5fff934`, after `8fc6e74`): `env-configuration`, `single-flight`, `startup-resilience`, and `fix1-batching` passed; `p0-3` still saw `2` `GET` spans due to unsuppressed Azure IMDS `fetch` via `UndiciInstrumentation`, and Node `20.19`/`22.12` cancelled 60 tests across 6 files due to `.unref()` on short-lived deadline/delay timers.
  - Run `50617148540` (`6e1c073`, after `2b74afa`): **`Unit tests` 100% PASS on all 4 Node majors**; `Integration tests` passed on `22.12.0` (`107/107`) and failed 1 test (`crash-semantics.test.ts:248` race vs Fix 1 `SIGTERM` `flush(2_000)`) on `20.19.0`, `24.x`, `26.x`.
  - **Latest run `50618182824` (`d7cd608`, after `6eff92f`):**
    - **`npm ci`, `Lint`, `Build (ESM + CJS)`:** **PASS** on `20.19.0`, `22.12.0`, `24.x`, `26.x`.
    - **`Unit tests`:** **PASS** on `20.19.0`, `22.12.0`, `24.x`, `26.x` *(passing step logs not downloaded; `897` unit tests verified in `50614934767` with no tests added/removed since)*.
    - **`Integration tests`:** **PASS** on `20.19.0`, `22.12.0`, `24.x`, `26.x` *(passing step logs not downloaded; `107` integration tests verified in `50617148540` with no tests added/removed since)*.
    - **`Runtime support contract`:** **PASS** on all 6 (`18.19.0`, `20.6.0`, `20.19.0`, `22.12.0`, `24.x`, `26.x`).
    - **`Release endpoints and runtime contract`:** **FAIL** on all 4 — pre-existing `verify-release-config.mjs` failure: `BACKEND_BASE_URL must use a production HTTPS origin without loopback or port 0: 'http://localhost:8000'` (`src/constants/defaults.ts:26`, present since baseline `e720a36`).
    - **`Package integrity (tarball ships runtime code)`:** **SKIPPED** (blocked by `Release endpoints and runtime contract`).

---

## 6. Not Fixed (Out of Scope)
- **Fix 4** (`markFinalized`/`.shift()`, `classifyEvent` caching) — **NOT started**.
- **Pre-existing release-config gate:** `src/constants/defaults.ts:26` sets `BACKEND_BASE_URL = 'http://localhost:8000'`, causing `scripts/verify-release-config.mjs` to fail on all 4 Node majors in CI (`50618182824`) and skip `Package integrity`. Not changed here (owner decision).
- **CI coverage note:** `fix3-duplicate-spans` (`6f73d82`) has NOT yet been pushed to CI (only verified locally on Node `v26.15.1` pre-rebase at `1,009/1,009`).
- **Backend changes required:**
  - Server config must stop sending `sampling.spans: 1` for `DEFAULT_SAMPLING.spans = 0` to apply in production.
  - Backend `writeTraceSpanTree` flattener must map `attributes.aiResponse` → `ai_response` column if AI response rollups are required from `/api/v1/traces`.
- **Other items left as-is:** `buildTree` parent timestamp/duration widening (`trace-aggregator.ts:758-766`), `fix-init-timeout` (`5ebe13e` remains on its separate branch), unsampled late spans (`event.isSampled === false` not emitted standalone), OneDrive folder sync corrupting `node_modules`, and High Performance power plan (host stayed `Balanced`).
- Explicitly out-of-scope items (`eventEmitterPatch`, double-ALS, `assembleWire`, `MAX_GENERAL_JOBS`, lazy imports, OTel replacement).
