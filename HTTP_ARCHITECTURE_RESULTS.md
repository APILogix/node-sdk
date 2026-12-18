# Node SDK full sampling stress test

The updated SDK missed all three offered rates. Telemetry counts below cover completed HTTP requests. The generator never sent the missed slots.

## Performance

| Target RPS | Build | Completed RPS | p95 ms | p99 ms | CPU % | Peak RSS MiB | Loop p99 ms |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1000 | No SDK | 999.87 | 1.71 | 2.16 | 33.92 | 81.12 | 6.46 |
| 1000 | Previous | 361.63 | 808.48 | 917.14 | 118.25 | 414.84 | 817.10 |
| 1000 | Updated | 438.53 | 714.33 | 778.63 | 119.27 | 413.95 | 732.69 |
| 5000 | No SDK | 4951.47 | 2.45 | 4.13 | 48.56 | 81.46 | 6.67 |
| 5000 | Previous | 354.70 | 819.86 | 928.26 | 118.28 | 433.41 | 846.20 |
| 5000 | Updated | 319.03 | 1338.93 | 1430.25 | 126.06 | 417.39 | 1342.44 |
| 10000 | No SDK | 9877.27 | 17.34 | 28.34 | 74.09 | 84.70 | 9.64 |
| 10000 | Previous | 268.77 | 1270.20 | 1343.30 | 123.71 | 403.97 | 1356.33 |
| 10000 | Updated | 419.37 | 720.59 | 762.10 | 119.54 | 415.24 | 756.55 |

Each SDK row averages two separate 15-second trials, including the per-trial percentiles. The plain Express baseline ran once at each rate. The ascending pass ran previous, plain, updated. The descending pass ran updated then previous. The previous build was saved before this optimization pass. Both used the same harness and configuration.

| Target RPS | RPS change vs previous % | Loss vs plain % | Extra p95 ms | Extra CPU points | Extra RSS MiB |
| --- | --- | --- | --- | --- | --- |
| 1000 | 21.3 | 56.1 | 712.6 | 85.3 | 332.8 |
| 5000 | -10.1 | 93.6 | 1336.5 | 77.5 | 335.9 |
| 10000 | 56.0 | 95.8 | 703.2 | 45.4 | 330.5 |

Budgets vs plain Express are under 5% throughput loss, 5 ms additional p95, 10 CPU percentage points and 50 MiB extra RSS. These are comparisons at equal offered load. The SDK completed less work. CPU is for the app process including worker threads, with 100% equal to one logical core. Peak RSS was sampled every 50 ms. A busy event loop can hide peaks.

## Delivery after flush

| Build | HTTP OK | Unsent | HTTP failed | Requests | Traces | Standalone spans | Embedded span IDs | Missing spans | Extra spans | Unique event IDs summed by run | Invalid IDs | Bad traces | Unpaired |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Previous | 31088 | 448912 | 0 | 31088 | 31088 | 93264 | 93264 | 0 | 0 | 155440 | 0 | 0 | 0 |
| Updated | 36842 | 443158 | 0 | 36842 | 36842 | 110526 | 110526 | 0 | 0 | 184210 | 0 | 0 | 0 |

| Pass | Target | HTTP OK | Unsent | Request | Trace | Span | Unpaired | Missing | Extra |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Ascending | 1000 | 7062 | 7938 | 7062 | 7062 | 21186 | 0 | 0 | 0 |
| Ascending | 5000 | 3632 | 71368 | 3632 | 3632 | 10896 | 0 | 0 | 0 |
| Ascending | 10000 | 6368 | 143632 | 6368 | 6368 | 19104 | 0 | 0 | 0 |
| Descending | 10000 | 6724 | 143276 | 6724 | 6724 | 20172 | 0 | 0 | 0 |
| Descending | 5000 | 6451 | 68549 | 6451 | 6451 | 19353 | 0 | 0 | 0 |
| Descending | 1000 | 6605 | 8395 | 6605 | 6605 | 19815 | 0 | 0 | 0 |

The collector checks event IDs for duplicates and missing values, request and trace pairs by trace ID, and standalone vs embedded spans by trace and span IDs. Each served request produces three spans in this workload. This verifies local delivery after flush. It does not establish durability through collector outages or abrupt container replacement.

## Implementation and profiles

- SDK-owned simple spans reuse bounded scalar attributes. Complex spans and public inputs keep defensive normalization. Frozen provider labels can reuse the scrubbed result under the same policy revision and client resource. Extensions retain the full event path.
- Attribute limits copy on change. Dynamic debug flag changes can take up to 250 ms to appear.
- Prepared events use compact serialized queue entries with restoration for retries, inspection, policy changes and hooks. Backpressure on worker capacity falls back to native compression. Prepared batches can reuse a worker. Starting one by default for this path performed poorly in an earlier trial, so startup requires explicit configuration.
- No sampling reduction was used. Adaptive sampling would change the workload.

Two independent seven-second Inspector runs at 1,000 offered RPS sampled allocations at 64 KiB intervals including collected objects. Estimated main-thread allocations went from 788,253,120 bytes across 2,264 successes (340 KiB each) to 724,632,352 across 2,985 (237 KiB each), down about 30%. These estimates include Express. Peak RSS remained high.

The CPU self-sample share of truncateObject fell from 4.8% to 1.3%, and its allocation share from 16.4% to 7.1%. The updated profile attributed 6.6% CPU to rememberScrubbed (JSON serialization and snapshot tracking), 3.0% to scrubValueWithBudget, 2.9% to scrubPiiInString and 4.4% to garbage collection. The updated loop p99 ranged from 733 to 1,342 ms across rate averages. These profiles identify synchronous costs, but cannot isolate the cause of the 5,000 RPS regression. Updated throughput there varied from 225 to 413 RPS. The earlier worker candidate averaged 264, 248 and 276 RPS respectively. It differed in several ways, so the measurements cannot isolate the worker's effect.

## Reproduction

Linux Docker, Node 26.5.0, local Express JSON endpoint, separate generator and mock HTTP collector processes, isolated networking. Run after compiling the SDK with the same dependencies.

`VERIFY_IDS=1 SPAN_RATE=1 RATES=1000,5000,10000 SECONDS_PER_RUN=15 node scripts/http-rate-benchmark.mjs`

Use SDK_ONLY=1 to skip the plain run. For the previous version the imports pointed to the saved compiled tree. Each trial warms for three seconds at 1,000 RPS, flushes and resets counts. The generator caps in-flight requests at 256. Completed RPS excludes late completions. HTTP OK and latency include drain. App CPU and memory include drain and exclude the final explicit flush. Local machine contention and short windows limit precision. See HTTP_ARCHITECTURE_RESULTS.json for individual runs. In comparison data, control and prevrev are previous, after and rev are updated, off is plain, and before and final are profiler runs.

## Validation

All 973 unit and integration tests passed in Docker, including packed queue retry and snapshot tests. The TypeScript, CommonJS, package, and event-schema checks passed. Local profile pairs are in dist-tests/perf-evidence/arch-before.json and arch-after.json, each containing the CPU profile followed by the sampling heap profile.
