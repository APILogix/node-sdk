# SDK event processing worker

At 5,000 offered RPS throughput improved on both passes. None of the three rates was sustained. The worker used additional CPU and memory. The shared host sped up significantly during the reverse pass, so differences between runs should be interpreted cautiously.

## Before and after

| Target RPS | Build | Completed RPS | p95 ms | p99 ms | CPU % | Peak RSS MiB | Loop p99 ms |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1000 | No SDK | 999.53 | 5.91 | 16.98 | 46.47 | 82.20 | 8.32 |
| 1000 | Previous | 561.77 | 711.78 | 800.43 | 124.40 | 431.36 | 729.42 |
| 1000 | Updated | 626.80 | 587.54 | 640.57 | 151.96 | 539.41 | 599.92 |
| 5000 | No SDK | 4891.00 | 26.91 | 74.76 | 63.54 | 84.87 | 13.96 |
| 5000 | Previous | 516.30 | 721.32 | 779.94 | 122.24 | 428.83 | 754.97 |
| 5000 | Updated | 646.40 | 503.55 | 555.44 | 149.20 | 528.83 | 518.65 |
| 10000 | No SDK | 6697.27 | 63.69 | 102.11 | 79.03 | 84.88 | 38.37 |
| 10000 | Previous | 490.83 | 949.76 | 1167.53 | 123.39 | 443.75 | 1178.86 |
| 10000 | Updated | 579.80 | 581.49 | 640.71 | 146.39 | 524.22 | 647.23 |

| Target | RPS change vs previous % | Loss vs plain % | Extra p95 ms | Extra CPU points | Extra RSS MiB |
| --- | --- | --- | --- | --- | --- |
| 1000 | 11.6 | 37.3 | 581.6 | 105.5 | 457.2 |
| 5000 | 25.2 | 86.8 | 476.6 | 85.7 | 444.0 |
| 10000 | 18.1 | 91.3 | 517.8 | 67.4 | 439.3 |

SDK values average two 15-second trials including per-trial percentiles. Plain Express was measured once for each rate. The first pass ran plain and previous in ascending order followed by updated in ascending order. The second pass paired updated and previous at each descending rate. The previous build was saved from the SDK workspace before this change. Confirmation used the final build after replacing the worker-specific privacy getter with the existing equivalent policy accessor. It is reported separately.

## Individual runs and delivery

| Run | Target | RPS | p95 ms | CPU % | RSS MiB | OK | Unsent | Failed | Requests | Traces | Spans | Worker done | Local fallback |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| plain | 1000 | 999.5 | 5.9 | 46.5 | 82.2 | 14993 | 3 | 4 | 0 | 0 | 0 | - | - |
| control | 1000 | 379.7 | 907.8 | 120.5 | 415.5 | 5952 | 9048 | 0 | 5952 | 5952 | 17856 | - | - |
| plain | 5000 | 4891.0 | 26.9 | 63.5 | 84.9 | 73365 | 1635 | 0 | 0 | 0 | 0 | - | - |
| control | 5000 | 363.0 | 866.4 | 119.5 | 405.3 | 5701 | 69299 | 0 | 5701 | 5701 | 17103 | - | - |
| plain | 10000 | 6697.3 | 63.7 | 79.0 | 84.9 | 100688 | 49312 | 0 | 0 | 0 | 0 | - | - |
| control | 10000 | 329.3 | 1337.1 | 121.4 | 424.0 | 5196 | 144804 | 0 | 5196 | 5196 | 15588 | - | - |
| after | 1000 | 507.8 | 682.4 | 146.6 | 558.7 | 7873 | 7127 | 0 | 7873 | 7873 | 23619 | 31105 | 7710 |
| after | 5000 | 552.5 | 536.0 | 141.2 | 511.4 | 8544 | 66456 | 0 | 8544 | 8544 | 25632 | 33607 | 8614 |
| after | 10000 | 504.5 | 617.9 | 146.4 | 532.4 | 7823 | 142177 | 0 | 7823 | 7823 | 23469 | 30917 | 7624 |
| rev | 10000 | 655.1 | 545.1 | 146.3 | 516.0 | 10082 | 139918 | 0 | 10082 | 10082 | 30246 | 39862 | 10325 |
| rev | 5000 | 740.3 | 471.1 | 157.2 | 546.2 | 11360 | 63640 | 0 | 11360 | 11360 | 34080 | 44802 | 11406 |
| rev | 1000 | 745.8 | 492.7 | 157.3 | 520.1 | 11341 | 3659 | 0 | 11341 | 11341 | 34023 | 48773 | 7472 |
| prevrev | 10000 | 652.3 | 562.4 | 125.3 | 463.5 | 10040 | 139960 | 0 | 10040 | 10040 | 30120 | - | - |
| prevrev | 5000 | 669.6 | 576.2 | 125.0 | 452.4 | 10300 | 64700 | 0 | 10300 | 10300 | 30900 | - | - |
| prevrev | 1000 | 743.8 | 515.8 | 128.3 | 447.2 | 11413 | 3587 | 0 | 11413 | 11413 | 34239 | - | - |
| confirm | 1000 | 895.0 | 405.0 | 161.1 | 599.6 | 13592 | 1408 | 0 | 13592 | 13592 | 40776 | 64619 | 3013 |
| confirm | 5000 | 863.7 | 475.0 | 151.9 | 561.6 | 13212 | 61788 | 0 | 13212 | 13212 | 39636 | 52238 | 13633 |
| confirm | 10000 | 896.2 | 437.4 | 159.0 | 567.5 | 13699 | 136301 | 0 | 13699 | 13699 | 41097 | 54017 | 13851 |

Control and prevrev are the previous build. After and rev are the worker build. Confirm is the final build. Counters for worker completions and local fallback stop before the final flush, count dispatch attempts and exclude ineligible events. They should not be used as delivery counts.

In the two primary passes, the previous build served 48602 requests and the worker build served 57023. Across all nine worker windows including confirmation, the collector received 97526 requests, 97526 traces and 292578 standalone spans, totalling 487630 unique event IDs summed by window. HTTP successes totalled 97526, failed requests 0 and unsent slots 622474. No duplicate or missing event IDs, unpaired request/trace IDs or mismatched standalone vs embedded span IDs were observed in these windows. This is a local post-flush check for completed requests. It does not establish durability across outages or crashes.

## How it works

- Main-thread admission, feature checks, sampling, limits, correlation, request context and bounded input checks remain. Simple internal spans and small trace trees defer normalization. Public requests still take a bounded snapshot. Complex inputs can require synchronous normalization.
- A lazy Node worker processes groups of up to 48. It normalizes, applies an isolated copy of the privacy policy and serializes the scrubbed event. The main thread parses the returned JSON for routing and reuses the encoded string for eligible wire snapshots. Transport still owns batching, compression and retries.
- Up to 1,024 jobs can be outstanding in addition to the existing admission limit. Worker saturation, unavailable workers, cloning failures and stale policy revisions use local processing. Hooks retain the existing local path. Flush waits on the original event receipt. Reset terminates the worker.
- A busy worker and time spent transferring objects remain costs. Increasing the queue alone would not demonstrate higher sustainable throughput.

## Test conditions

Node 26.5.0 on Linux Docker with isolated networking, separate Express server, loopback mock collector and generator. Request, trace and standalone span sampling were 100%. Each window warms for three seconds at 1,000 RPS. At 256 concurrent requests the generator skips scheduled slots. RPS counts in-window completions. HTTP successes and latency include late completions. CPU covers the app process including its threads with 100% equal to one logical core. Peak RSS was sampled every 50 ms. The final flush is outside app resource measurement.

After compiling the SDK and test fixtures, run in a POSIX shell with `VERIFY_IDS=1 SPAN_RATE=1 PIPE_STATS=1 SDK_ONLY=1 RATES=1000,5000,10000 SECONDS_PER_RUN=15 node scripts/http-rate-benchmark.mjs`. Omit SDK_ONLY for the plain run and PIPE_STATS for older builds. See HTTP_WORKER_RESULTS.json for raw measurements.

## Validation

The combined unit and integration run passed 975 of 976 tests. The remaining test failed with ENOENT because the Docker copy lacked sdk-events.html. After copying the fixture, that test and all three new dispatch tests passed together. TypeScript, package, schema and CommonJS worker checks passed. The temporary test container was removed.
