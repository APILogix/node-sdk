# Phase 1: Test Inventory (`@lynktrace/node` @ `be13483`, Node `v26.15.1`)

> Generated from `phase1-unit.tap`, `phase1-integration.tap`, and `phase1-tap-summary.json`.
> **Note on per-file counts:** Node 26 `--test-reporter=tap` omits `location:` on passing tests (it only prints `location:` on failures). Exact run totals below come straight from TAP `# tests / # pass / # fail / # skipped / # todo`. The per-file table lists static `it()`/`test()` declaration counts alongside known failure status (`simplified-remote-config.test.ts` confirmed failed via TAP `location:` and isolated re-run).

## Summary Totals (from TAP)

| Suite | Files | Total | Passed | Failed | Skipped | Todo | Duration (s) | Raw TAP |
|-------|------:|------:|-------:|-------:|--------:|-----:|-------------:|---------|
| Unit | 130 | 875 | 874 | 1 | 0 | 0 | 212.4 | `phase1-unit.tap` |
| Integration | 25 | 107 | 107 | 0 | 0 | 0 | 170.7 | `phase1-integration.tap` |
| **Total** | **155** | **982** | **981** | **1** | **0** | **0** | **383.2** | `tests-passed.txt` |

### Discrepancy: `978` vs `982` & `1` Failure on Node `v26.15.1`
- `HTTP_COMMUNICATION_RESULTS.md:78` cited **978** tests from an earlier run before 4 tests were added; `PATCH_LOG.md:8` documents **982** tests (`875` unit + `107` integration) at `26b40e8` and `be13483`. Our TAP run confirms **982** total tests (`875` unit + `107` integration).
- **NEW FINDING:** 1 unit test failed deterministically in BOTH the full suite AND isolation on **Node `v26.15.1`** — in **both** `be13483` AND `26b40e8` (`tests/unit/simplified-remote-config.test.ts:332`, `selectively excludes disabled libraries with { enabled: true, disabled: ["redis", "bullmq"] }`, `AssertionError: HTTP should remain active`; log shows `Auto-instrumentation skipped for http: already instrumented by host`). Prior `982/982` passes ran on `v26.5.0`. This failure is **not** a regression from Patches 02–08.
- **Important distinction:** The four production-readiness failures (throughput, P95, CPU, memory) are **benchmark gates**, not tests among the 982.

## Targeted Check Coverage (Verified by Reading Test Files)
| Targeted Check | Covered By | Verified Evidence |
|----------------|------------|-------------------|
| Worker privacy rotation | `tests/unit/pipeline-dispatch.test.ts` (`reuses stable settings and rotates privacy and metadata without leaking old labels`) + substitute `scratch/diag/cjs-worker-smoke.mjs` | Read lines 19–44; rotated policy redacts `note`/`city`; `payload-check.mjs` is missing from repo/git history (`rotatedNoteRedacted: true` on substitute) |
| Queue restore / retry | `tests/unit/pipeline-dispatch.test.ts`, `tests/unit/transport-event-queue.test.ts`, `tests/unit/sec-07-requeue-performance.test.ts`, `tests/integration/batch-reset-flush.test.ts`, `tests/integration/transport-resilience.test.ts` | Read all 5 test files; cover `restoreEvent`, critical retention, O(n+k) `requeueFront`, packed batch 503/socket-reset retry, and 429/500/400 resilience |
| Full-sampling integrity | `scripts/http-rate-benchmark.mjs` (`VERIFY_IDS=1 SPAN_RATE=1`) | Read lines 27, 37–48, 63–81; asserts `invalid=0`, `badTrace=0`, `unpaired=0`, `missingSpans=0`, `extraSpans=0` |

## Timing- and Memory-Sensitive Tests (Optimization Constraints)
- `tests/integration/final-adversarial-audit.test.ts:236` (`Adversarial Test #6`): strict `< 40 MB` `heapUsed` growth across 20,000 events during outage **without** calling `global.gc()` first (sensitive to V8 dictionary mode / GC threshold timing; previously broke Patches 04 and 05).
- `tests/integration/final-adversarial-audit.test.ts:159-163`: 10K enqueue `< 15s`, mean lag `< 400 ms` (win32), P99 `< 1000 ms` (win32).
- `tests/integration/load.test.ts:8`: asserts `>= 5,000 events/s` capture throughput and bounded heap `< 5x` baseline.
- `tests/unit/p0-1-import-side-effects.test.ts` (4.47s in TAP) & `init()` 3 s default timeout tests (`full-lifecycle`, `transport-resilience`, `esm-instrumentation`, `tracing-adversarial-audit`, `init-e2e-wiring` — timed out in Patch 09/10 under host CPU throttling).
- `tests/integration/http-load-benchmark.test.ts` & `tests/integration/full-lifecycle.test.ts` (`6.42s`, asserts overhead delta `< 10%` / `< 5ms`).
- `tests/integration/resource-wire-audit.test.ts` (`4.54s`, 5 soak cycles + post-GC heap stabilization).
- `tests/unit/sec-07-requeue-performance.test.ts` (`requeueFront` latency bound on 2,000-slot queue).

## Per-File Inventory (Static Declaration Counts; TAP Failed/Skipped Verified)
Static `it()/test()` declarations: unit=844 (TAP executed 875), integration=107 (TAP executed 107). Differences reflect loops/dynamic tests.

| File | Static Tests | Failed | Skipped | Flags |
|------|-------------:|-------:|--------:|-------|
| `tests/unit/activation-cancellation.test.ts` | 1 | 0 | 0 | - |
| `tests/unit/adaptive-pressure-state-machine.test.ts` | 5 | 0 | 0 | memory |
| `tests/unit/adaptive-sampling.test.ts` | 4 | 0 | 0 | - |
| `tests/unit/advanced-instrumentation-databases.test.ts` | 13 | 0 | 0 | timing |
| `tests/unit/advanced-instrumentation-fail-open.test.ts` | 6 | 0 | 0 | - |
| `tests/unit/advanced-instrumentation-messaging.test.ts` | 12 | 0 | 0 | - |
| `tests/unit/adversarial-pii-scrubber.test.ts` | 12 | 0 | 0 | - |
| `tests/unit/application-metadata.test.ts` | 3 | 0 | 0 | - |
| `tests/unit/auto-bootstrap.test.ts` | 1 | 0 | 0 | timing |
| `tests/unit/axios-lifecycle.test.ts` | 1 | 0 | 0 | - |
| `tests/unit/batch-manager.test.ts` | 5 | 0 | 0 | - |
| `tests/unit/bootstrap-module-ordering.test.ts` | 3 | 0 | 0 | - |
| `tests/unit/comprehensive-subsystems-edge-cases.test.ts` | 34 | 0 | 0 | timing, memory |
| `tests/unit/config-applier.test.ts` | 3 | 0 | 0 | - |
| `tests/unit/config-differ.test.ts` | 29 | 0 | 0 | timing, memory |
| `tests/unit/config-validator.test.ts` | 48 | 0 | 0 | - |
| `tests/unit/continuous-profiling.test.ts` | 5 | 0 | 0 | timing |
| `tests/unit/correlation-group-admission.test.ts` | 5 | 0 | 0 | - |
| `tests/unit/custom-event-routing.test.ts` | 3 | 0 | 0 | - |
| `tests/unit/db-autoinstrumentation-e2e.test.ts` | 2 | 0 | 0 | memory |
| `tests/unit/db-request-tracing.test.ts` | 8 | 0 | 0 | timing |
| `tests/unit/deployment-resource-context.test.ts` | 8 | 0 | 0 | - |
| `tests/unit/enterprise-cpu-monitor.test.ts` | 2 | 0 | 0 | - |
| `tests/unit/enterprise-hardening.test.ts` | 5 | 0 | 0 | - |
| `tests/unit/env-configuration.test.ts` | 6 | 0 | 0 | - |
| `tests/unit/error-classifier.test.ts` | 13 | 0 | 0 | - |
| `tests/unit/event-emitter-patch.test.ts` | 4 | 0 | 0 | - |
| `tests/unit/event-loop-safety.test.ts` | 12 | 0 | 0 | timing, memory |
| `tests/unit/express-middleware-timing.test.ts` | 5 | 0 | 0 | timing |
| `tests/unit/feature-controller.test.ts` | 8 | 0 | 0 | timing |
| `tests/unit/final-audit-contracts.test.ts` | 5 | 0 | 0 | timing |
| `tests/unit/final-init-recovery.test.ts` | 19 | 0 | 0 | timing |
| `tests/unit/global-errors.test.ts` | 4 | 0 | 0 | timing |
| `tests/unit/gpu-monitor.test.ts` | 2 | 0 | 0 | - |
| `tests/unit/hostile-input-safety.test.ts` | 2 | 0 | 0 | - |
| `tests/unit/init-e2e-wiring.test.ts` | 7 | 0 | 0 | - |
| `tests/unit/init-options.test.ts` | 5 | 0 | 0 | timing |
| `tests/unit/killswitch-engine.test.ts` | 9 | 0 | 0 | - |
| `tests/unit/lifecycle-state-machine.test.ts` | 6 | 0 | 0 | timing |
| `tests/unit/lifecycle.shutdown.test.ts` | 9 | 0 | 0 | timing |
| `tests/unit/limits-engine.test.ts` | 8 | 0 | 0 | memory |
| `tests/unit/load-shedder.test.ts` | 3 | 0 | 0 | - |
| `tests/unit/logging-enterprise.test.ts` | 17 | 0 | 0 | timing, memory |
| `tests/unit/memory-detector.test.ts` | 14 | 0 | 0 | memory |
| `tests/unit/metric-provider-cleanup.test.ts` | 1 | 0 | 0 | - |
| `tests/unit/mongodb-startup-filter.test.ts` | 2 | 0 | 0 | memory |
| `tests/unit/mongoose-trace-instrumentation.test.ts` | 7 | 0 | 0 | timing, memory |
| `tests/unit/naming-standards-compatibility.test.ts` | 27 | 0 | 0 | - |
| `tests/unit/nodemailer-instrumentation.test.ts` | 3 | 0 | 0 | memory |
| `tests/unit/otel-error-classifier.test.ts` | 8 | 0 | 0 | - |
| `tests/unit/otel-ownership.test.ts` | 3 | 0 | 0 | - |
| `tests/unit/p0-1-import-side-effects.test.ts` | 4 | 0 | 0 | - |
| `tests/unit/p0-2-init-deadline.test.ts` | 5 | 0 | 0 | timing |
| `tests/unit/p0-3-otel-provider-collision.test.ts` | 1 | 0 | 0 | memory |
| `tests/unit/p0-5-header-leakage.test.ts` | 3 | 0 | 0 | timing |
| `tests/unit/p0-6-nestjs-instrumentation.test.ts` | 3 | 0 | 0 | - |
| `tests/unit/p0-7-privacy-floor.test.ts` | 4 | 0 | 0 | - |
| `tests/unit/p0-8-brand-naming.test.ts` | 4 | 0 | 0 | - |
| `tests/unit/p1-1-crash-durability.test.ts` | 2 | 0 | 0 | - |
| `tests/unit/p1-2-signal-handlers.test.ts` | 2 | 0 | 0 | timing |
| `tests/unit/p1-3-timer-unref.test.ts` | 1 | 0 | 0 | timing |
| `tests/unit/p1-4-console-reentrancy.test.ts` | 1 | 0 | 0 | - |
| `tests/unit/p1-5-scrubber-false-positives.test.ts` | 3 | 0 | 0 | - |
| `tests/unit/p1-7-cron-timestamp.test.ts` | 2 | 0 | 0 | timing |
| `tests/unit/p1-8-readonly-storage.test.ts` | 2 | 0 | 0 | memory |
| `tests/unit/part4-5-bugfixes.test.ts` | 19 | 0 | 0 | timing, memory |
| `tests/unit/partial-fix-regressions.test.ts` | 17 | 0 | 0 | - |
| `tests/unit/persistence-governor.test.ts` | 2 | 0 | 0 | memory |
| `tests/unit/pg-pool-timing.test.ts` | 3 | 0 | 0 | timing, memory |
| `tests/unit/pipeline-dispatch.test.ts` | 6 | 0 | 0 | - |
| `tests/unit/prisma-instrumentation.test.ts` | 3 | 0 | 0 | memory |
| `tests/unit/profile-serialization-fallback.test.ts` | 3 | 0 | 0 | - |
| `tests/unit/profiling-subsystem.test.ts` | 5 | 0 | 0 | - |
| `tests/unit/quota-controller.test.ts` | 7 | 0 | 0 | timing, memory |
| `tests/unit/redis-key-policy.test.ts` | 6 | 0 | 0 | - |
| `tests/unit/register-entrypoint.test.ts` | 1 | 0 | 0 | - |
| `tests/unit/remaining-instrumentation.test.ts` | 10 | 0 | 0 | timing, memory |
| `tests/unit/remaining-resource-detection.test.ts` | 12 | 0 | 0 | timing, memory |
| `tests/unit/remaining-source-map-security.test.ts` | 9 | 0 | 0 | timing |
| `tests/unit/remote-config-runtime.test.ts` | 17 | 0 | 0 | timing |
| `tests/unit/remote-config.integration.test.ts` | 7 | 0 | 0 | timing |
| `tests/unit/resource-capture-audit.test.ts` | 16 | 0 | 0 | timing |
| `tests/unit/retry-classifier.test.ts` | 6 | 0 | 0 | - |
| `tests/unit/retry-lru-eviction.test.ts` | 3 | 0 | 0 | - |
| `tests/unit/runtime-cleanup-regressions.test.ts` | 14 | 0 | 0 | timing, memory |
| `tests/unit/runtime-metrics-subsystem.test.ts` | 4 | 0 | 0 | timing, memory |
| `tests/unit/sampling-architecture.test.ts` | 6 | 0 | 0 | timing, memory |
| `tests/unit/sampling-engine.test.ts` | 14 | 0 | 0 | - |
| `tests/unit/scrubber-latency.test.ts` | 2 | 0 | 0 | timing |
| `tests/unit/sdk-budget.test.ts` | 8 | 0 | 0 | - |
| `tests/unit/sec-01-signal-safety.test.ts` | 3 | 0 | 0 | timing |
| `tests/unit/sec-02-api-key-safety.test.ts` | 9 | 0 | 0 | timing |
| `tests/unit/sec-03-express-safety.test.ts` | 5 | 0 | 0 | - |
| `tests/unit/sec-04-bigint-serialization.test.ts` | 4 | 0 | 0 | - |
| `tests/unit/sec-05-event-loop-latency.test.ts` | 1 | 0 | 0 | timing |
| `tests/unit/sec-06-metric-serialization.test.ts` | 2 | 0 | 0 | timing |
| `tests/unit/sec-07-requeue-performance.test.ts` | 3 | 0 | 0 | timing |
| `tests/unit/sec-08-bootstrap-safety.test.ts` | 4 | 0 | 0 | timing |
| `tests/unit/sec-09-logging-noise.test.ts` | 2 | 0 | 0 | - |
| `tests/unit/sec-11-stack-trace-limit.test.ts` | 3 | 0 | 0 | - |
| `tests/unit/sec-12-commonjs-compatibility.test.ts` | 3 | 0 | 0 | - |
| `tests/unit/sec-13-rate-limiter-audit.test.ts` | 2 | 0 | 0 | - |
| `tests/unit/security-scrubber.test.ts` | 21 | 0 | 0 | - |
| `tests/unit/sensitive-data-redaction-e2e.test.ts` | 4 | 0 | 0 | - |
| `tests/unit/serverless-resilience.test.ts` | 13 | 0 | 0 | memory |
| `tests/unit/serverless-volume.test.ts` | 2 | 0 | 0 | - |
| `tests/unit/simplified-remote-config.test.ts` | 11 | 1 (Node v26.15.1) | 0 | timing, memory |
| `tests/unit/single-flight.test.ts` | 3 | 0 | 0 | timing |
| `tests/unit/slow-query-tagging.test.ts` | 5 | 0 | 0 | timing |
| `tests/unit/source-context.test.ts` | 3 | 0 | 0 | - |
| `tests/unit/startup-resilience.test.ts` | 4 | 0 | 0 | timing |
| `tests/unit/storage-detector.test.ts` | 2 | 0 | 0 | - |
| `tests/unit/storage-remediation.test.ts` | 4 | 0 | 0 | memory |
| `tests/unit/storage-replay-durability.test.ts` | 3 | 0 | 0 | - |
| `tests/unit/tenant-isolation.test.ts` | 3 | 0 | 0 | - |
| `tests/unit/trace-aggregator.test.ts` | 6 | 0 | 0 | timing |
| `tests/unit/trace-deduplication.test.ts` | 2 | 0 | 0 | timing |
| `tests/unit/trace-error-correlation.test.ts` | 7 | 0 | 0 | timing |
| `tests/unit/trace-invariants-and-clamping.test.ts` | 2 | 0 | 0 | timing |
| `tests/unit/trace-lifecycle.test.ts` | 1 | 0 | 0 | - |
| `tests/unit/trace-shutdown-reinit.test.ts` | 1 | 0 | 0 | - |
| `tests/unit/trace-span.test.ts` | 5 | 0 | 0 | - |
| `tests/unit/trace-wrap.test.ts` | 7 | 0 | 0 | - |
| `tests/unit/transport-event-queue.test.ts` | 5 | 0 | 0 | - |
| `tests/unit/transport-router.test.ts` | 6 | 0 | 0 | timing |
| `tests/unit/uuid-edge-cases.test.ts` | 7 | 0 | 0 | - |
| `tests/unit/uuidv7-verification.test.ts` | 5 | 0 | 0 | - |
| `tests/unit/version-policy.test.ts` | 1 | 0 | 0 | - |
| `tests/unit/wire-snapshot.test.ts` | 4 | 0 | 0 | timing |
| `tests/unit/worker-serialization-clone.test.ts` | 2 | 0 | 0 | - |
| `tests/integration/axios-trace-propagation.test.ts` | 4 | 0 | 0 | timing |
| `tests/integration/background-trace.test.ts` | 9 | 0 | 0 | timing |
| `tests/integration/batch-reset-flush.test.ts` | 2 | 0 | 0 | - |
| `tests/integration/crash-semantics.test.ts` | 10 | 0 | 0 | timing |
| `tests/integration/database-drivers.test.ts` | 3 | 0 | 0 | - |
| `tests/integration/deployment-resource-wire.test.ts` | 3 | 0 | 0 | timing |
| `tests/integration/error-classification.test.ts` | 5 | 0 | 0 | timing |
| `tests/integration/error-http-status.test.ts` | 9 | 0 | 0 | timing |
| `tests/integration/esm-instrumentation.test.ts` | 2 | 0 | 0 | timing |
| `tests/integration/final-adversarial-audit.test.ts` | 10 | 0 | 0 | timing, memory |
| `tests/integration/full-lifecycle.test.ts` | 2 | 0 | 0 | timing, memory |
| `tests/integration/http-load-benchmark.test.ts` | 2 | 0 | 0 | timing |
| `tests/integration/ingest-failover.test.ts` | 2 | 0 | 0 | timing |
| `tests/integration/inspector-wire.test.ts` | 1 | 0 | 0 | - |
| `tests/integration/load.test.ts` | 3 | 0 | 0 | timing, memory |
| `tests/integration/natural-batch-processing.test.ts` | 1 | 0 | 0 | timing |
| `tests/integration/offline-replay-fairness.test.ts` | 1 | 0 | 0 | timing |
| `tests/integration/partial-fix-esm.test.ts` | 1 | 0 | 0 | timing, memory |
| `tests/integration/partial-fix-wire.test.ts` | 19 | 0 | 0 | timing |
| `tests/integration/public-telemetry-metadata.test.ts` | 1 | 0 | 0 | - |
| `tests/integration/remaining-instrumentation-esm.test.ts` | 1 | 0 | 0 | timing, memory |
| `tests/integration/resource-wire-audit.test.ts` | 2 | 0 | 0 | timing |
| `tests/integration/soak-stability.test.ts` | 1 | 0 | 0 | timing, memory |
| `tests/integration/tracing-adversarial-audit.test.ts` | 11 | 0 | 0 | timing, memory |
| `tests/integration/transport-resilience.test.ts` | 2 | 0 | 0 | timing |
