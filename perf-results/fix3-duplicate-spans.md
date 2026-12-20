# Fix 3 Results — Default `sampling.spans = 0` & Embedded Span Tree Completeness (`fix3-duplicate-spans`)

- **Parent branch / commit:** `fix2-reinit-guard` @ `947b50d` (base: `be13483`).
- **Companion branch:** `fix-ci-hygiene` @ `6ab7896` (commits `f7ea906` + `6ab7896`, pushed to `origin/dev/fix-ci-hygiene`).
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

---

## 2. Tail-Promoted & Late Spans (Items 3 & 4)
- **Tail-promoted spans (Item 3):**
  - `TraceAggregator.flushTrace` (`src/tracing/trace-aggregator.ts:700`) skips standalone re-emission when `SamplingEngine.getInstance()?.standaloneSpansDisabled()`.
  - **Bug found & fixed during testing:** `processTraceDocument` (`src/core/event-pipeline.ts:137-140,956-958`) previously ran head `sampling.shouldSampleTrace(...)` even on `tailSampled: true` documents, dropping promoted traces when head `sampling.traces === 0`. Now `tailPromoted` documents bypass head trace sampling (and retain all promoted spans inside `rootSpan.children`).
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
- **Commits on `fix-ci-hygiene` (branched from `fix2-reinit-guard` `947b50d`, pushed to `origin/dev/fix-ci-hygiene`):**
  1. `f7ea906`: `fix(test): use const for clock in fix1-batching.test.ts` (line 354 `prefer-const`).
  2. `6ab7896`: `chore(deps): hoist picomatch@4.0.7 and nest picomatch@2.3.2 for npm 10 ci` (zero version changes; local `npm@10.9.0 ci` & `npm@11 ci` both exit `0`).
- **GitHub Actions CI run `50591760943`:**
  - **Runtime support contract:** **PASS** on all 6 (`18.19.0`, `20.6.0`, `20.19.0`, `22.12.0`, `24.x`, `26.x`).
  - **`npm ci`, `Lint`, `Build (ESM + CJS)`:** **PASS** on all 4 supported majors (`20.19.0`, `22.12.0`, `24.x`, `26.x`).
  - **`Unit tests` — FAIL on all 4:**
    - `node 20.19.0`: `829/896` pass, `3` `testCodeFailure` (`env-configuration.test.ts:129` `PULSE_ENDPOINT`, `p0-3-otel-provider-collision.test.ts:46` double-patching, `single-flight.test.ts`), `64` cancelled downstream of `fix1-batching.test.js:396:21` (`Promise resolution is still pending`).
    - `node 22.12.0`: `829/896` pass, same `3` failures + `64` cancelled.
    - `node 24.x`: `892/896` pass, `4` failures (`env-configuration.test.ts:129`, `p0-3-otel-provider-collision.test.ts:46`, `single-flight.test.ts`, `startup-resilience.test.ts`), `0` cancelled.
    - `node 26.x`: `892/896` pass, same `4` failures, `0` cancelled.
  - **`Integration tests` & `Package integrity`:** skipped (blocked by `Unit tests`).

---

## 6. Not Fixed (Out of Scope)
- **Fix 4** (`markFinalized`/`.shift()`, `classifyEvent` caching) — **NOT started**.
- **CI-discovered failures on `fix2-reinit-guard` (`dev/fix-ci-hygiene`):**
  - `p0-3-otel-provider-collision.test.ts:46` fails on Linux CI (`Expected 1 HTTP client span, found 2`): `fix2-reinit-guard` replaced `http.request.__wrapped` with SDK-only `Symbol.for('lynktrace.instrumented')`, so pre-existing *host* OTel `HttpInstrumentation` is no longer detected on Linux.
  - `env-configuration.test.ts:129` (`PULSE_ENDPOINT`), `single-flight.test.ts`, `startup-resilience.test.ts`, and `fix1-batching.test.js:396:21` (`Node 20/22` pending promise cancellation).
- **Backend changes required:**
  - Server config must stop sending `sampling.spans: 1` for `DEFAULT_SAMPLING.spans = 0` to apply in production.
  - Backend `writeTraceSpanTree` flattener must map `attributes.aiResponse` → `ai_response` column if AI response rollups are required from `/api/v1/traces`.
- **Other items left as-is:** `buildTree` parent timestamp/duration widening (`trace-aggregator.ts:758-766`), `fix-init-timeout` (`5ebe13e` remains on its separate branch), unsampled late spans (`event.isSampled === false` not emitted standalone), OneDrive folder sync corrupting `node_modules`, and High Performance power plan (host stayed `Balanced`).
- Explicitly out-of-scope items (`eventEmitterPatch`, double-ALS, `assembleWire`, `MAX_GENERAL_JOBS`, lazy imports, OTel replacement).
