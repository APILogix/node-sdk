# Release Notes Draft (`integration/all-fixes`)

Plain-language summary of customer-visible behavior changes on `integration/all-fixes` relative to `be13483`.

---

### 1. Batching, Clamps, and Rate Limiter (`fix1-batching`)
- **What changed:**
  - `MIN_BATCH_SIZE` no longer triggers flushes; batches flush only on max event count (`batchSize`), max uncompressed bytes (`maxBatchBytes`, floor `1 MiB` / `1,048,576 B`), flush timer (`flushIntervalMs`), shutdown, or immediate routes (`errors`, `crons`).
  - `BatchManager.firstQueuedAt` now resets after drains so `hasMaxWaitElapsed()` does not keep firing micro-batches.
  - Default `batchSize` for `traces`, `spans`, and `requests` increased from `500` to `2,000` (`flushIntervalMs` stays `5,000 ms`).
  - Client-side clamps prevent remote config from setting micro-batch storms: non-immediate routes clamp `flushIntervalMs >= 1,000 ms` and enforce per-route `batchSize` floors (`events: 10`, `logs: 50`, `traces/spans/metrics/requests: 100`, ceiling `5,000`).
  - Non-configurable local rate limiter enforces `10 MiB/s` uncompressed per transport, plus safety ceilings of `20 POSTs/s` per route and `50 POSTs/s` global. When deferred by the limiter, batches grow up to `5,000` events / `maxBatchBytes` instead of dropping.
  - Non-fatal errors batch on `flushIntervalMs` (unless `batchSize === 1` or `flushIntervalMs === 0`); fatal errors flush immediately and bypass the per-route limiter with a separate `5 POSTs / 10 s` cap.
  - `costGovernor` warnings are rate-limited to one log per window with a suppressed count.
- **Who is affected / opt-out:** All customers (especially any backend expecting small/frequent POSTs or immediate delivery of non-fatal errors); immediate flush remains for `crons` and fatal errors, and `errors` can still flush immediately if remote config sets `batchSize: 1` or `flushIntervalMs: 0`. No opt-out for client-side clamps or the local rate limiter.

### 2. Standalone Spans Default Off, Late Spans, and Tail-Promoted Traces (`fix3-duplicate-spans`)
- **What changed:**
  - `DEFAULT_SAMPLING.spans` changed from `1` to `0` (standalone `/api/v1/spans` events are now opt-in; full span trees remain embedded in `TraceDocument.rootSpan.children` on `/api/v1/traces`). The `/api/v1/spans` route, schema, and registry remain intact.
  - This default takes effect in production only after the remote config server stops sending `sampling.spans: 1`.
  - Late spans (arriving after trace finalization for head-sampled traces) are still emitted standalone even when `sampling.spans === 0` and counted in `lateSpansEmitted`.
  - Tail-promoted traces (`tailSampled: true`) now bypass head `sampling.traces` checks so promoted error/slow traces are actually emitted with their children even when `sampling.traces === 0` (previously they could be dropped by head sampling).
- **Who is affected / opt-out:** Customers or dashboards querying standalone `/api/v1/spans` events directly or setting `sampling.traces: 0` expecting tail-promoted traces to be dropped; opt back into standalone spans by configuring `sampling.spans: 1` in remote config (no opt-out flag for tail-promoted trace bypass or late-span emission on sampled traces).

### 3. Signal Handling and `beforeExit` Flush (`fix1-batching`, `fix2-reinit-guard`)
- **What changed:**
  - Added a once-guarded `beforeExit` flush with a `2 s` timeout.
  - On `SIGTERM` / `SIGINT`: if other listeners are registered, the SDK flushes (`2 s`), removes its own listener, and does **not** call `process.exit()` or alter host listeners. If the SDK is the sole listener, it flushes, removes its listener, and re-raises the signal via `process.kill(process.pid, signal)` (POSIX exit code `143` for `SIGTERM`; on Windows libuv exits with code `1` via `TerminateProcess`).
  - Sync `process.on('exit')` spool persistence is unchanged.
- **Who is affected / opt-out:** Services relying on `SIGTERM` / `SIGINT` termination behavior or short-lived CLI/batch scripts that exit naturally; pass `handleSignals: false` to `init()` to disable SDK signal handlers.

### 4. Re-Init Guard Markers, Third-Party OTel Detection, and IMDS Probe (`fix2-reinit-guard`)
- **What changed:**
  - Replaced private shimmer `__wrapped` and `diagnostics_channel('undici:request:create').hasSubscribers` checks with an SDK-owned marker (`Symbol.for('lynktrace.instrumented')`), set on instrumentation and cleared on `resetAutoInstrumentations()`.
  - Preserves detection of pre-existing third-party OTel `HttpInstrumentation` wrappers so the SDK avoids double-wrapping `http` client spans when a host already installs OTel.
  - Azure IMDS resource-detection `fetch` probes during `init()` now run inside `suppressTracing(...)` so they are no longer emitted as stray HTTP client spans.
- **Who is affected / opt-out:** Applications that reset/re-initialize the SDK (including hot reload), apps running their own OpenTelemetry `HttpInstrumentation`, and Azure-hosted workloads that previously saw IMDS probe spans; no opt-out needed for the guard fixes, and cloud metadata detection can be disabled via `resourceDetection: { cloudMetadata: false }`.

### 5. Raised Normalizer and Scrubber Budgets for Traces (`fix3-duplicate-spans`)
- **What changed:**
  - Trace traversal budgets in `src/processors/normalizer.ts` and `src/processors/security-scrubber.ts` increased from `50,000` nodes to `250,000` nodes and from `512 KiB` (`512 * 1024`) to `4 MiB` (`4 * 1024 * 1024`) total string chars so 5,000-span traces are not silently truncated.
  - Added `truncatedTraceNodes` (`getNormalizationStats()`) and `truncatedSpans` (`getTraceAggregatorCounters()`) diagnostics.
  - Non-trace events keep their existing smaller budgets (`2,000` nodes / `512 KiB`).
- **Who is affected / opt-out:** Services emitting very large traces (up to `5,000` spans) now preserve full attributes at higher peak memory for those traces; no runtime opt-out flag beyond lowering `limits.maxSpansPerTrace` in remote config.

### 6. Removed `.unref()` on Bounded Timers (`fix2-reinit-guard`, `fix-timers-and-ingest-origin`)
- **What changed:**
  - Removed `.unref()` from bounded deadline/delay timers in `src/core/init.ts` (`overallTimeoutMs`), `src/core/lifecycle.ts` (flush deadline), `src/core/remote-config-client.ts` (`post()` timeout and retry backoff delay), and `src/transport/connection-manager.ts` (`Semaphore.acquire`).
  - Added explicit cleanup on completion, error, early return, and `AbortSignal` abort so timers do not keep processes alive once their awaited work finishes.
- **Who is affected / opt-out:** Processes running `init()`, `flush()`, or `Semaphore.acquire()` near shutdown (prevents premature event-loop exit before bounded cleanup settles, especially on Node 20.19 / 22.12); no opt-out flag.

### 7. Load-Shedding Classification Caching and Trade-Offs (`fix4-cheap-cpu`)
- **What changed:**
  - `loadShedder.classifyEvent` is cached per event from admission through routing, and invalidated when extensions/hooks (`plugin.processEvent`, `eventProcessors`, `beforeSend`, `plugin.beforeSend`), `normalizeEvent` changing `log.level`, or `enrichFromContext` changing `traceId`/`requestId` mutate priority-relevant fields.
  - When reclassification changes priority, `routeProcessed` re-runs `loadShedder.shouldShed(event, priority)` so downgraded events are shed under pressure.
  - Two explicit behaviors remain: (1) early admission shedding runs **before** `beforeSend`, so an event upgraded in `beforeSend` can already have been shed under `'PRESSURED'`; (2) already-queued events are not retroactively reclassified when another event marks the same correlation group as errored in `groupTracker`.
- **Who is affected / opt-out:** Customers using `beforeSend` / `eventProcessors` to upgrade event priority under `'PRESSURED'` load, or relying on late cross-event error promotion for already-queued events; no opt-out flag.

### 8. Init Timeout Scoped Strictly to `/v1/init` (`fix-init-timeout`)
- **What changed:**
  - `initTimeoutMs` now covers **only** the `/v1/init` control-plane HTTP request (including its bounded retries), not local `activateSDK()` setup (module imports, plugin `setup()`, disk replay, auto-instrumentation registration, inspector connect).
  - `timeoutTimer` is cleared immediately once `/v1/init` resolves. `activateSDK()` has no single overall timeout wrapper; individual local steps keep their own bounds (e.g., `resourceDetection.timeoutMs` default `300 ms`, persistent-storage init `5,000 ms`).
- **Who is affected / opt-out:** Applications with slow local plugin `setup()` or slow cold-start imports/disk replay no longer enter dormant mode with `"Control-plane request timed out"` after `/v1/init` succeeds; no opt-out flag (callers needing an outer cap on local plugins must bound their own `setup()`).

---

Ingest origin / release config: pending, handled separately.
