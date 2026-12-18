# Node SDK audit and event reference

Reviewed the working tree on 16 December 2026, with local edits already present. Paths below refer to TypeScript source. Line numbers identify the relevant implementation, not generated CommonJS. "Reviewed" indicates source evidence only. No production deployment, live collector or production workload was used.

## Delivery follow-up on 17 December 2026

The shared-volume, serverless and secondary ingestion changes passed 862 unit and 105 integration tests on Linux with no skips. Three successive containers on one Docker volume verified recovery, acknowledgement and an empty subsequent replay. The packaged README examples passed with a simulated collector. The AWS Node.js 22 Lambda runtime emulator returned 200 on cold and warm calls with a read-only Linux volume and writable temporary storage. Windows bind mounts timed out at startup. No live AWS or EFS deployment was tested.

The local Go receiver accepted SDK fallback traffic with a disposable PostgreSQL PGMQ database. Separate clients verified secondary queue access and recovery after a visibility timeout. Under Windows load a five-second disk write timeout retained acknowledged records for possible duplicate delivery. Keep event IDs stable on retry and deduplicate at the receiver.

## Earlier verification through 17 December 2026

**The final Linux build passed all 963 tests.** The final Windows build and 11 targeted tests passed. A full Windows run before the storage, scheduling and key-budget changes failed. Cross-platform release readiness remains unverified. Counts across reruns overlap.

|Check|Observed result|
|---|---|
|Final Linux checkout with binary view and key-budget regression|860 of 860 unit tests and 103 of 103 integrations passed with zero skips or cancellations. Includes cold-start lag, crash recovery, worker serialization, real driver fixtures, read-only storage, pressure and the five-cycle memory soak. See dist-tests/audit-evidence-20261217/budget-final.log.|
|Windows final targeted verification|11 of 11 passed across storage fallback, budget regressions and inspector serialization. TypeScript, CommonJS, schema verification and git diff --check passed. The final bare CommonJS import took 3.023 s on this host.|
|Linux scheduling checks|All five fresh processes passed 12 of 12 event-loop and recovery checks, including the original p99 limit of 150 ms. The subsequent full unit run passed 859 of 859. The integration run passed 102 of 103. A timestamp marker was redacted in the remaining case. Five isolated repeats passed after the marker fix.|
|Linux after adapter loading changes, before the last scheduling adjustment|859 of 859 unit and 103 of 103 integration tests passed. A separate preliminary run measured 177.60 ms p99. Three of five subsequent cold processes exceeded 150 ms at 176.95, 163.45 and 152.17 ms.|
|ESM, test compilation and CommonJS build|Passed. CommonJS build verified 164 modules.|
|Windows full unit suite after Axios changes, before storage and bootstrap changes|840 of 859 passed, 19 failed, none skipped or cancelled.|
|Windows full integration suite at that revision|54 of 103 passed, 37 failed, 12 cancelled, none skipped.|
|Earlier full unit suite before Axios lifecycle patch|856 of 858 passed, 2 failed, none skipped or cancelled.|
|Earlier full integration suite before Axios lifecycle patch|96 of 103 passed, 7 failed, none skipped or cancelled.|
|Post-patch unit rerun|15 of 15 passed across axios-lifecycle, init-e2e-wiring and trace-error-correlation.|
|Post-patch integration rerun|17 of 17 passed across axios-trace-propagation, error-http-status, full-lifecycle and transport-resilience.|
|Inspector|All nine SDK union members type-checked. The worker round trip matched all nine records. Chrome passed navigation and import checks.|
|Retention|Two runs of 660,000 records passed the queue and interval assertions.|

### Windows failures to recheck

|Severity|Evidence and location|Interpretation and next check|
|---|---|---|
|High|src/core/init.ts:213–259 and 638–646. The Windows unit and integration logs contain 17 and 12 control-plane timeout messages respectively, including tests that deliberately time out.|Some successful configuration responses were followed by dormant mode during activation. Trace propagation, background spans, HTTP errors, reinitialization, profiling and quota recovery failed in this run. Instrument time spent in remote initialization, feature startup and persistence separately on a stable host. Do not assume all downstream failures have a common cause.|
|High|tests/integration/crash-semantics.test.ts and remaining-instrumentation-esm.test.ts. Six child processes exceeded 15 s and the ESM fixture exceeded 20 s.|Crash delivery and process exit are not certified. Check cold import, active handles and shutdown independently. Three no-op Node children took 1,104, 1,027 and 660 ms after this run. The unit import test measured 18,892 ms against its 5,000 ms assertion. This is evidence of variable elapsed time, not a diagnosis.|
|High|src/transport/batch-manager.ts:130–164, tests/unit/transport-router.test.ts: error delivery took 5,765 ms, concurrent flush missed a retry and the steady-state batch assertion failed.|Repeat under controlled disk, CPU and network conditions. The failing run does not distinguish delayed scheduling, persistence latency and transport defects.|
|High|tests/unit/event-loop-safety.test.ts and tests/integration/offline-replay-fairness.test.ts. Startup measured 57,439 ms in the event-loop test. Replay did not complete within its test budget.|Measure bootstrap separately from the post-bootstrap initialization deadline. Preserve crash recovery and the existing deadline while investigating.|

The nine cases that failed in the earlier full run passed when their files were rerun with the original limits. The later full run reproduced failures. No deadline was relaxed and no assertion was removed. The post-patch run still passed the five-cycle high-volume memory soak, the nine-event worker round trip, the cancellation and Axios setup tests, borrowed-provider cleanup, concurrent profiler starts, retry byte limits and tag bounds.

Local evidence is retained under `dist-tests/audit-evidence-20261217/` in the ignored build tree. See `post-unit.log` and `post-integration.log` for complete failure lists and stacks, `axios-latest.log` and `axios-wire.log` for targeted reruns, and `final-retention.json` for the last memory measurements. See linux-adapters.log and lag-repeat.log for the intermediate Linux results. These files are local diagnostics and may be removed by a clean build.

Windows runs used Node 26.5.0, a temporary Node compile cache and a separate LOCALAPPDATA path for test persistence. Linux runs used the unprivileged node user in node:26.5.0-bookworm-slim with a 1,536 MiB memory limit, npm ci --ignore-scripts and serial test files. The original checkout had substantial uncommitted changes. No repository history was reset. The public additions are optional event fields. Overflow behavior and truncation changes are described below.

The [source inventory](SDK_SOURCE_MAP.md) maps the source tree to declarations, selected operations and direct test imports. Its generator also parses tests and fixtures. This is structural coverage. It does not exercise every branch.

## Findings and changes

|Severity|Location|Cause and effect|Change and remaining trade-off|
|---|---|---|---|
|High|src/transport/batch-manager.ts:74, 757–840|Each failing send could retain a separate event array, promise and timer outside the route ring. Evicting attempt IDs did not release payloads.|Cap outstanding backoff work per route at the smaller of 5,000 events and route capacity, plus a separate estimated 16 MiB budget. Overflow follows the existing route_unavailable drop path. Timer expiry and shutdown release accounting.|
|High|src/storage/persistent-storage.ts:1009–1039 and src/storage/config-cache.ts:55–61|Recursive mkdir under /proc kept a Linux worker busy after the SDK timeout. A minimal recursive call failed to exit within 3 s, while a single mkdir returned ENOENT. The first suite needed the stuck test process terminated even after both assertions passed.|Walk missing parents once, create children once and tolerate concurrent creation. The legacy cache needs only one child. The read-only suite exited normally on the next full run.|
|High|src/core/init.ts:158–207 and src/instrumentation/auto-instrument.ts:553–587,1111|Loading every adapter synchronously delayed timers. Linux event-loop p99 reached 877.66 ms and 844.10 ms on two runs. A timed loader probe attributed about 650 ms to the PostgreSQL import graph alone.|Yield between cold adapter loads and reuse the ESM tracer graph. Check startup ownership before continuing or clearing pending state. Explicit preload stays synchronous. For interception during startup use the register entry point or await init before loading application drivers.|
|High|src/core/init.ts:273–280,317–507|Startup could resume after the 3 s deadline reset configuration. A local run logged a tracing registration against uninitialized configuration.|Check cancellation and manager identity after asynchronous activation boundaries. The activation test cancels during router setup and verifies that no feature is registered. The guard does not speed up slow disk I/O or guarantee startup within the deadline.|
|High|src/core/init.ts:404,520 and src/core/killswitch-engine.ts:132|Both the kill switch and remote identity callbacks discarded tracing restart promises. A failed restart could escape error handling and race subsequent changes.|Return or await the promise so both paths observe completion and failures.|
|High|src/metrics/otel-adapter.ts:96,256–308|Borrowed meters had no owned provider, so shutdown returned before clearing the initialized flag or instrument caches. Overlapping shutdown and flush could collect from a stopped reader.|Coalesce shutdown calls, skip flush while stopping and clear local references in finally. Only the owner shuts down the provider. A two-manager regression checks subsequent initialization.|
|High|src/instrumentation/axios.ts:101–120,309|An async loader could finish after teardown and reinstall the wrapper. Repeated setup on the same instance could also wrap the prototype twice.|Share concurrent setup work, skip installation when already patched and invalidate pending setup on teardown. Only restore methods still owned by that instance.|
|High|src/tracing/span-duration.ts:176,205–267|A trace count limit left parent maps and child arrays open-ended. At capacity every new trace scanned up to 10,000 traces.|Limit intervals to 10,000 per trace and 100,000 overall. Reclaim expired entries in insertion order and evict oldest at capacity. Release counts on cleanup and reset. Excess children can make exclusive duration an overestimate.|
|High|src/subsystems/cron-subsystem.ts:34,87–159|Unique starts each allocated a timer until completion or timeout. A config change could also report a different timeout from the one scheduled.|Allow 1,024 local watchdogs, replace repeated slugs, snapshot timeout and environment, and forward overflow starts without local timeout detection. Isolate synchronous emitter failures.|
|Medium|src/transport/queue.ts:162–191,232,364–378|Zero-sized tiers rejected the first event in small queues. Retry admission could exceed both half capacity and total size. Reconfiguration ignored retries.|Validate construction like configure, allow each tier to compete for small capacity, trim retries on resize and prepend, and shed at most one normal event for an eligible retry. Overflow without storage now reports retry_queue_full. This bootstrap API is separate from routed sends.|
|Medium|src/transport/queue.ts:433 and src/transport/transport-event-queue.ts:294|A throwing drop observer could interrupt queue updates.|Contain synchronous exceptions in both queue notification paths. Drop counters remain available on the transport queue.|
|Medium|src/transport/transport-event-queue.ts:340–385|A tiny view can retain a large buffer while exposing very few enumerable keys.|Include the full backing allocation in estimated bytes. Treat failed traversal as oversized. Shared buffers across views can be conservatively counted more than once.|
|Medium|src/core/scope.ts:137|Bulk tags retained strings up to the context limit instead of the single-tag limit.|Apply the same 1,024 UTF-16 unit cap for both setters.|
|Low|src/transport/queue.ts:132|FIFO growth allocated a flat snapshot and a padding array before spreading both into another array.|Allocate one new array and copy the wrapped range once in FIFO order.|
|Medium|src/core/killswitch-engine.ts:63|An already-active switch called shutdown before entering Promise.resolve, allowing a synchronous throw to escape.|Use the same reporting path for immediate throws and asynchronous rejection.|
|Low|src/transport/batch-manager.ts:438–518|Seven diagnostic calls independently mapped and deduplicated the same batch, including with console debugging off.|Compute the list once and share it across diagnostics.|
|High|src/processors/normalizer.ts:39–61,290–312,353,399|Key names bypassed string limits. Enumerating a large Buffer built the numeric keys before the loop could stop at 100.|Skip keys longer than 1,024 code units and budget key text separately across the object. Preserve the truncation indicator. Read the first 100 entries of large typed arrays directly.|
|Medium|src/processors/normalizer.ts:204–236,253–270|BigInt decimal text escaped the string budget. The truncation marker itself could exceed the remaining budget. Primitive fields allocated unused cycle guards.|Apply the shared budget to decimal text and bound the suffix. Allocate cycle guards only when traversing objects in snapshots, log arguments and scope values. BigInt conversion still materializes the initial decimal string.|
|Test|tests/integration/crash-semantics.test.ts:212–230 and src/processors/security-scrubber.ts:665–671|A timestamp used for delivery matching could pass the card checksum. The receiver recorded after-crash-[Redacted] for 1797478276603. The SDK checksum returned true for that exact value.|Use base 36 for this marker. Retain exact backend equality and production privacy checks.|
|Low|src/types/event.ts:156,271 and src/tracing/trace-aggregator.ts:661–673|Public types omitted actual sampling and trace state flags.|Add optional tailSampled on spans and traces, hasError and isSlow on traces. This changes type declarations without changing wire emission.|
|High|src/subsystems/profiling-subsystem.ts:146–183,357–398,480–505|Concurrent inspector starts could pass the empty-slot check before the first await. A pending continuous start could arm a timer after stop.|Reserve CPU and heap slots synchronously. Release failed starts, guard against changed sessions, and invalidate pending continuous starts on stop.|
|Medium|src/subsystems/profiling-subsystem.ts:313|The per-chunk trace ID set retained all unique identifiers before the normalizer discarded the excess.|Keep the first 100 identifiers, at most 256 code units each, matching src/processors/normalizer.ts:155.|
|Medium|src/metrics/otel-adapter.ts:98, src/tracing/tracer.ts:442,512 and src/processors/source-map-resolver.ts:427|Importing the package eagerly loaded tracing, metrics and source-map implementations.|Load these on feature use. Fresh CJS processes loaded 416 cache entries before and 316 after. The observed time varied substantially, so the module count is stronger evidence than a single latency sample. Enabled features pay the deferred cost.|
|Low|src/storage/persistent-storage.ts:683–704,729|Every replay listed the directory twice even if no orphaned file was recovered.|Rescan only when restoration succeeded. Preserve claim recovery and disk ordering.|
|Test|tests/integration/partial-fix-esm.test.ts and remaining-instrumentation-esm.test.ts, child close handlers|Windows directory cleanup raced a killed child and masked the actual timeout with EPERM.|Wait for child close before cleanup and retry transient filesystem errors. The existing 20 s timeout is unchanged.|

## Feature matrix

|Feature and implementation|Status|Cost or failure mode|Action or existing protection|
|---|---|---|---|
|Public entry, register, internals, ESM/CJS|Changed|Eager dependencies and dual loaders|Defer provider and source-map dependencies. Keep factory and registration guards.|
|Init, remote snapshots, polling, recovery, feature gates, entitlements, quota and kill switches|Changed|Restart rejection and cold startup deadline|Yield between adapter loads and await tracing restart. Retain deadline, validation and dormant recovery.|
|Request capture, Express, Fastify, NestJS, HTTP, GraphQL, Axios, DNS, gRPC|Changed|Body retention, repeated wrapping, context loss|Fix concurrent Axios installation. Keep request capture limits and context binding. Live framework combinations remain unverified.|
|Postgres, MySQL, MSSQL, SQLite, Cassandra, MongoDB, Mongoose, Prisma, Redis, DynamoDB, Elasticsearch, Sequelize, TypeORM, Knex, MikroORM, Drizzle|Reviewed|Query arguments, duplicated spans and lazy driver loading|Use existing DB span wrappers and opt-in registration. No live database certification.|
|Kafka, BullMQ, AMQP, Pub/Sub, SQS/SNS, Nodemailer|Reviewed|Async handoff across producers and consumers|Keep propagation and safe wrappers. Real broker redelivery remains unverified.|
|Async context, scope, users, sessions, breadcrumbs, EventEmitter, worker context|Changed|Tag growth, listener ownership, async isolation|Bound bulk tags. Preserve existing binding and session logic.|
|Errors, exceptions, stack parsing, fingerprints, source maps, source context, global handlers|Reviewed|Source I/O, stack size, duplicate reporting, process exit|Keep deduplication and source caches. Fatal process behavior requires child-process tests.|
|Messages, custom events, event receipts, processors and plugins|Reviewed|Slow or rejected callbacks, pre-init pressure|Keep pipeline gates and timeouts. Bootstrap capacity fixed.|
|Console, Pino and Winston logs|Reviewed|Flooding and recursive logging|Existing token bucket, message truncation and wrapper restoration.|
|Spans, DB spans, background work, trace propagation, aggregation and sampling|Changed|Interval growth and full-map eviction scans|Bound interval data separately from the aggregator's 10,000 buffered spans.|
|Custom metrics, OTel reader, runtime CPU, memory, storage, GPU and loop lag|Changed|Borrowed meter cleanup, cardinality and periodic polling|Fix provider teardown and retain registry limits. Measure native probes on each target OS.|
|CPU, heap and continuous profiles|Changed|Concurrent starts and retained IDs|Reserve inspector slots and bound correlation ID collection. Large inspector output remains a pre-admission cost.|
|Cron monitoring|Changed|Distinct slug flood|Cap watchdogs while preserving emitted starts and completions.|
|Privacy, normalization, sanitization, resource detection and enrichment|Reviewed|Repeated traversal, identity conflicts, optional cloud metadata lookup|Keep bounded normalizers, scrubbers and batch resource handling.|
|Priority queues, rate limits, tenant isolation, pressure and load shedding|Changed|Combined bootstrap and retry occupancy, binary storage|Enforce combined capacity and account for backing buffers.|
|Routing, HTTP, connection pool, batching, retry, health and compression|Changed|Delayed work bypassed ring limits|Track delayed bytes and event count. No extra size traversal on successful sends.|
|Worker and inline serialization|Reviewed|Structured clone and compression costs|Existing worker pending limit and inline fallback. Safe JSON retries BigInt and cycles, then uses an unserializable sentinel.|
|Disk storage, config cache, offline replay, serverless, shutdown and reinit|Changed|Repeated directory listing, synchronous exit persistence and shutdown races|Avoid a redundant directory scan. Reset delayed counters on cancellation. Verify on realistic disk and process exit paths.|

## Memory and performance

The final Linux retention probe completed six rounds of 110,000 records. Post-GC heap moved from 6,162,824 to 5,098,880 bytes. RSS increased from 124,796,928 to 137,154,560 bytes. External memory moved from 2,544,015 to 2,541,457 bytes. These values describe one bounded workload. The independent five-cycle integration soak also passed.

A Windows Node 26.5.0 microbenchmark compared the earlier for-in loop stopping at 100 own keys against normalizeContextValue for a 1 MiB Buffer filled with byte 42. After forced GC before each call, immediate heap deltas were 33,630,216 and 18,168 bytes respectively. Elapsed times were 157.75 and 0.74 ms. The serialized prefixes matched exactly. This single comparison isolates enumeration cost and measures transient heap growth. It does not estimate retained heap or application throughput. The snapshot key budget is 128 Ki UTF-16 units in addition to the value budget. Normalization defaults to 512 Ki units for each. Keys are dropped whole to avoid collisions.

On Windows with Node 26.5.0, `node --expose-gc scripts/sdk-retention-check.mjs` exercised 110,000 records per round. Each record entered both queue paths and the interval tracker. All six rounds verified route FIFO order, retry limits, bootstrap occupancy and global interval eviction. CPU time covers the combined synthetic loop before forced collection. This is a post-change sample with concurrent test activity, without a matched baseline.

|Round|CPU ms|Heap after GC, bytes|External bytes|RSS bytes|
|---|---:|---:|---:|---:|
|1|688|6,398,728|2,636,359|124,612,608|
|2|328|6,400,712|2,636,399|149,454,848|
|3|438|6,406,992|2,636,399|149,827,584|
|4|422|6,408,112|2,636,399|150,011,904|
|5|454|6,409,736|2,636,399|149,929,984|
|6|296|6,412,776|2,636,399|149,716,992|

The first-to-last heap increase was 14,048 bytes. RSS rose by about 24 MiB, with most of that change in round two. This short run excludes network, disk, worker and profiling activity and cannot prove long-term heap stability.

A repeat after the Windows Axios build also passed all assertions. For another 660,000 records, post-GC heap moved from 6,404,856 to 6,419,296 bytes (+14,440). RSS moved from 117,542,912 to 139,563,008 bytes and remained between 139.5 and 139.6 million bytes in rounds three through six. External memory increased by 40 bytes.

The route ring estimates up to 1 MiB per event and 16 MiB per route. Delayed work now has an independent 16 MiB ceiling per route. Neither estimate is an RSS limit. The pipeline admits up to 1,000 pending operations. Pre-init snapshots use 128 Ki characters and 1,000 nodes (50,000 for traces). Active sends, bootstrapping, native inspector data, gzip, worker heaps, mapped files and persistent storage are separate. A bootstrap count cap does not guarantee a byte cap. Exact byte retention for arbitrary application objects, hidden properties and closures remains unproven.

For a repeatable comparison, use the same Node version and app with SDK disabled, enabled with capture off, and enabled at the target sample rate. Warm up for five minutes. Exercise steady traffic for one hour, ten minutes of 503 and 429 responses, recovery, then 100 init/shutdown cycles. Record post-GC heap, external memory, array buffers, RSS, CPU per request, event-loop p99, request p99, queue occupancy, drops, active handles and delivery IDs each minute. Repeat with large nested errors, binary views, long traces and high-cardinality cron slugs. Investigate a rising post-GC floor or listeners left after shutdown. Compare on the same host before asserting a speedup.

## Offline inspector

Open [sdk-events.html](sdk-events.html) directly. Open JSON accepts a single event, an array or an uncompressed batch with events. The example is synthetic and combines routes for inspection. The UI keeps the batch fields separate, renders text locally and has no network dependency. Inputs are limited to 4 MB and 1,000 records. Use node scripts/verify-sdk-events.mjs to compile the embedded samples against src/types/event.ts and check union coverage. File import checks event kinds only. It is not a full runtime validator.

|Type and source line in src/types/event.ts|Route from src/transport/route-registry.ts|Primary rendering|
|---|---|---|
|request 43|requests|method, url, statusCode, latency, responseSize|
|error 69|errors|message, name, severity, handled, stack frames|
|message 103|events|message, severity, timestamp|
|metric 118|metrics|metricName, value, unit, metricType|
|span 156|spans|name, kind, duration, status|
|log 191|logs|message, level, logger, severityNumber|
|profile 211|profiles|profileType, duration, sampleRateHz, activeTraceIds, raw profile and optional V8 node hit counts|
|cron_checkin 231|crons|monitorSlug, status, duration, environment|
|trace 271|traces|rootSpan.children waterfall, totalDuration, spanCount, isPartial, tailSampled, hasError, isSlow|

Every record exposes its complete JSON. Related buttons use the first matching nonempty spanId, traceId or requestId, then check continuous profile activeTraceIds. A trace's nested children have their own shape. Waterfall rows link to standalone spans when both traceId and spanId match. A standalone span with an events array opens as one span. There is no separate replay or session member of SDKEvent. BatchManager attaches route, timestamp and resource at the envelope level. A record's metadata and resource are distinct from this envelope.

The [wire regression](tests/integration/inspector-wire.test.ts) reads the HTML itself. It resolves each route, snapshots and normalizes each sample, then passes it through a real serialization worker with the test privacy configuration. All nine returned records matched the embedded JSON exactly. This checks serialization fidelity for the examples. Optional fields can vary by feature, configuration, and runtime context.

Schema recommendations: document clock units for every duration and timestamp, define versioned shapes for profile and metric buckets (currently unknown), add a run identifier for overlapping cron starts, document optional eventId and trace timestamps, and specify how to associate profile activeTraceIds and metric exemplars. Do not infer correlation from proximity in time.

## Reproduction

Run from the package root after installing the repository dependencies. Build the standard outputs before the suites because child-process tests import dist and dist-tests explicitly. The CommonJS build replaces dist/cjs.

```powershell
node node_modules/typescript/bin/tsc
node node_modules/typescript/bin/tsc -p tsconfig.test.json
node scripts/build-cjs.mjs
node scripts/sdk-source-map.mjs
node scripts/verify-sdk-events.mjs
node --expose-gc scripts/sdk-retention-check.mjs
node --test --test-concurrency=1 "dist-tests/tests/unit/*.test.js"
node --expose-gc --test --test-concurrency=1 "dist-tests/tests/integration/*.test.js"
```

Chrome headless verified all nine example views, selection of multiple records of one type, literal rendering of markup in log messages, raw JSON, profile sample display, related navigation, waterfall navigation, batch loading and standalone span loading. No hosted service is needed.
