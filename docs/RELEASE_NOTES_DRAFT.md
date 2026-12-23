# Release Notes Draft (`release-candidate/all-fixes`)

> **Draft only — NOT ready for production release.** `PRODUCTION_INGEST_ORIGIN` remains intentionally unset, and all P0 performance/architecture blockers remain open (see `docs/FIX_STATUS.md`).

## Changes Included (P1 / P2 / P3)

### Bug Fixes
- **Load shedding under event-loop overload (#15, `e15e447`):**
  - Tightened `AdaptivePressureMonitor` event-loop lag scoring (`>= 150 ms` p99 lag now scores `85` and enters `CRITICAL` pressure instead of staying `ELEVATED`).
  - Added `LoadShedder.shouldShedEarlySpan(traceId, isErrorSpan)` in `AggregatorSpanProcessor.onEnd` so non-error spans outside the deterministic keep sample fail open before `convertSpanEvent`, `generateId`, and pipeline allocation under `CRITICAL` pressure. Error spans and traces with an error span remain protected.
  - Added an `fmix32` avalanche finalizer to `hashToUnitInterval` so sequential trace/request IDs sharing a prefix distribute evenly during pressure sampling (fixes a clustering bug where `trace-early-0..399` retained `0/400` samples).
- **Present-only `axios` auto-instrumentation (#6, `2c2a675`):**
  - Gated both Case 1 upgrade and Case 2 standalone `axios` instrumentation behind `isTargetPackagePresent(BOOTSTRAP_TARGETS.axios)` so apps without `axios` installed no longer load the `axios` adapter unnecessarily. Explicit `axios: false` overrides continue to win.
- **Shared bounded compression concurrency (#9, `bcaa35a`):**
  - `compressBrotli` now shares the existing 2-slot FIFO libuv queue (`MAX_CONCURRENT_COMPRESSIONS = 2`) with `compressGzip`, deferring excess calls without dropping payloads or starving `UV_THREADPOOL_SIZE=4`.
- **UUIDv7 CSPRNG fallback & clock guard (#18, `eff69dc`):**
  - Added `fillEntropyWithFallback()` (`crypto.randomFillSync` → `globalThis.crypto.getRandomValues` → fail-open `Math.random()` for non-cryptographic observability IDs) and clamped non-finite/negative `Date.now()` values to `0`.

### Diagnostics & Observability
- **Transport clamp diagnostics (#14, `f481a28`):**
  - Added a one-time rate-limited debug log whenever requested vs resolved `batchSize` or `flushIntervalMs` differ per route, and exposed `clampedRoutes` in `TransportRouter.getDebugState()`. Fix 1 clamps are unchanged.
  - Confirmed actual batch P50 (~250–329 for requests, 92 for traces) is governed by `maxBatchBytes` (`0.9 × maxPayloadSize`), not batch scaling.

### Verification Tests Added (No Code Change Needed)
- **`import-in-the-middle` direct dependency & strict `pnpm` ESM loader check (#16, `6f9b086`):** Confirmed already declared in `package.json:81` (`^3.4.0`); verified in isolated `pnpm@10.34.10`.
- **Zero span-overload warnings when `sampling.spans=0` (#17, `8480910`):** Confirmed already gated by `standaloneSpansDisabled()`.

### Diagnostic-Only Closures
- **`set toTemporalInstant` (#7):** Confirmed as V8/Node 26 C++ builtin mis-symbolization of `Object.defineProperty` (renders as `set locks` on Node `v26.15.1`); SDK has `0` hits.
- **`writev` attribution (#8):** On Windows at 500 RPS, SDK `writev` is `0.18%` (`2.45 µs/req`), 100% outbound collector HTTP POSTs (`onSocketNT` / `afterConnect`).
- **Heap & worker profiling (#10):** Captured main-thread heap/alloc profiles (`SPAN_RATE=0`, 0 workers) and forced worker profiles (`pipeline-worker` ~`10.85 MiB` heap / `98.58%` idle, `serialization-worker` ~`11.37 MiB` heap / `94.58%` idle, `writeSync` gzip `3.42%`).

## Default Configuration Changes

**None.** Item J (#12) 5-round feature ablation showed no measurable gain outside run-to-run noise for disabling `profiling`, `runtimeMetrics`, `eventLoopMonitoring`, `gcMonitoring`, `metrics`, `logging`, or all of them together (`only-tracing+requests`). `sessionReplay` does not exist in `src/`. Disabling core `requestCapture` reduced median CPU by ~20% and P99 by ~41% (with overlapping ranges and higher `heapUsed`); because `requestCapture` is core P0 #1 request telemetry, its default was intentionally left enabled.

## Known Remaining Limitations
- All P0 blockers (per-request SDK pipeline, RSS/heap bloat, `postMessage`/worker architecture, `EventEmitter` patch, `TraceAggregator`) remain open and unchanged.
- Linux CI matrix (`20.19`, `22.12`, `24`, `26`), Linux 10× flake loop, and isolated Docker benchmarks remain pending (see `docs/FIX_STATUS.md`).
