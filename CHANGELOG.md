# Changelog

All notable changes to `@lynktrace/node` are documented in this file.

## 3.4.0-beta.1 (2026-12-26)

### Breaking / Requirements
- Dropped Node 20 engine support; `engines.node` is now `>=22.12.0`.
- `PRODUCTION_INGEST_ORIGIN` remains intentionally unset in source control until configured by the release pipeline; `scripts/verify-release-config.mjs` blocks publishing without a valid HTTPS origin.

### Added
- **Resource identity:** Default `service.name` resolves from `resourceAttributes['service.name']`, `OTEL_SERVICE_NAME` / `OTEL_RESOURCE_ATTRIBUTES`, non-UUID remote `sdk.service`, `package.json` `name`, then `'unknown_service'` (no longer falls back to `projectId`).
- **Cron metadata:** `captureCronCheckIn()` accepts optional `monitorName`, `startedAt`, `finishedAt`, `checkinType`, and `scheduleType`, and automatically derives `startedAt`, `finishedAt`, and `duration` from in-flight monitors.
- **Request metadata:** Express middleware now attaches `framework: 'express'` on captured request events.
- **Bounded pressure aggregation:** `PressureMetricAggregator` merges counters, histograms, and gauges under pressure with bounded series capacity and flushes at a fixed interval and on shutdown.

### Changed
- **Wire compaction:** `compactEventForWire()` strips duplicated per-event `metadata`/`resource` already carried by the batch envelope, reducing `/api/v1/metrics` and `/api/v1/logs` payload sizes.
- **Adaptive pressure & load shedding:** Metrics and cron check-ins are never dropped by `LoadShedder` (subject only to hard queue/memory limits). Info logs are deterministically sampled once by `eventId` under pressure (`PRESSURED`: 25%, `CRITICAL`: 5%). Empty `EventLoopLagMonitor` histograms return `null` ("unknown") rather than fabricating `0` or stale stats.
- **Quiet terminal logging:** Single ready line on startup, rate-limited actionable warnings/errors thereafter, internal telemetry/pressure/quota diagnostics moved to `LYNKTRACE_LOG_LEVEL=debug`, and clearer invalid API key diagnostics.
- **Killswitch & memory safety:** `maxMemoryMb` governs a shared byte budget across SDK queues/buffers; `disableSDK` and `disableTransport` purge queued events immediately and recover automatically via TTL refresh.
- **Package contents:** Removed missing `SDK_NODE_BUG_STATUS.md` from `package.json` `"files"`.

### Fixed
- Preserved explicit `err.statusCode`/`err.status` over Express's default `res.statusCode = 200` in `captureException()`.
- Preserved explicit `event.sessionId` / `ctx.sessionId` in `enrichFromContext()`.
- Fixed `normalizer.ts` circular-reference tracking (`finally { seen?.delete(value) }`) so span links are preserved instead of replaced with `"[circular]"`, and fixed `normalizeMetricBuckets()` to retain up to 512 finite bucket values.
- Released `EventEmitter` bound context/span immediately on `span.end()` (M3).
- Redacted partial card prefixes straddling truncation boundaries and matched `card`/`pan` fields strictly without redacting `cardId`, `cardType`, or `panEnabled`.
- Fixed misleading shutdown warning that claimed unsent events were saved locally when `offlineQueue` was disabled; it now accurately reports they were dropped.
- Reset `pipeline-dispatch` cold-worker backoff (`retryAt`) on explicit `closePipelineWorker()` calls while preserving the 30s backoff on worker crashes and timeouts.
- Updated `zod` to `4.6.7`, `brace-expansion` to `5.1.6`, and `semver` to `7.8.6` to resolve all critical/high production dependency advisories (remaining: 2 moderate advisories in `@fastify/otel` / transitive `minimatch`, awaiting semver-major `1.0.3`).
