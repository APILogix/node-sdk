# Node SDK worker communication benchmark

Throughput improved on average at each offered rate. The SDK missed all three throughput targets and the CPU, memory and latency budgets. The 1,000 RPS reverse pass was slightly slower with the changes. Average peak RSS decreased at 1,000 and 10,000 RPS and increased slightly at 5,000 RPS.

## Comparison

| Offered RPS | Build | Completed RPS | p95 ms | p99 ms | CPU % | Peak RSS MiB | Loop p99 ms |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1000 | No SDK | 999.87 | 2.42 | 5.06 | 43.28 | 80.17 | 6.75 |
| 1000 | Previous | 429.07 | 825.05 | 890.12 | 142.83 | 495.66 | 837.03 |
| 1000 | Updated | 462.00 | 703.70 | 766.22 | 143.91 | 480.53 | 743.18 |
| 5000 | No SDK | 4950.00 | 10.11 | 38.31 | 68.63 | 85.44 | 10.30 |
| 5000 | Previous | 378.27 | 876.76 | 949.80 | 140.36 | 470.54 | 930.35 |
| 5000 | Updated | 424.00 | 844.92 | 918.22 | 143.85 | 472.31 | 883.95 |
| 10000 | No SDK | 8625.87 | 36.49 | 52.82 | 84.09 | 84.60 | 17.07 |
| 10000 | Previous | 349.73 | 905.96 | 965.89 | 140.07 | 484.10 | 939.52 |
| 10000 | Updated | 397.20 | 729.49 | 754.49 | 138.47 | 467.21 | 754.19 |

| Offered RPS | RPS change vs previous % | Loss vs plain % | Extra p95 ms | Extra CPU points | Extra RSS MiB |
| --- | --- | --- | --- | --- | --- |
| 1000 | 7.7 | 53.8 | 701.3 | 100.6 | 400.4 |
| 5000 | 12.1 | 91.4 | 834.8 | 75.2 | 386.9 |
| 10000 | 13.6 | 95.4 | 693.0 | 54.4 | 382.6 |

The budgets relative to plain Express are under 5% throughput loss, 5 ms extra p95, 10 additional CPU percentage points and 50 MiB additional RSS. The app process includes its workers, with 100% CPU equal to one logical core. RSS was sampled every 50 ms. Sampling may miss peaks when the event loop is busy.

## Collector checks

| Build | OK | Unsent | Failed | Requests | Traces | Spans | Embedded span IDs | Missing spans | Extra spans | Unique IDs by window | Invalid IDs | Bad traces | Unpaired |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Previous | 36247 | 443753 | 0 | 36247 | 36247 | 108741 | 108741 | 0 | 0 | 181235 | 0 | 0 | 0 |
| Updated | 39992 | 440008 | 0 | 39992 | 39992 | 119976 | 119976 | 0 | 0 | 199960 | 0 | 0 | 0 |

Every instrumented window was checked individually after flush. Each HTTP success corresponded in aggregate to a request, a trace and three standalone spans. The collector checked event ID uniqueness, paired request and trace IDs, and compared embedded and standalone span ID sets. These tests cover completed requests against a local mock collector. They cannot establish delivery across crashes or outages.

## Per-run data

| Run | Target | RPS | p95 ms | CPU % | RSS MiB | OK | Unsent | Failed | Worker done | Local fallback |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| plain | 1000 | 999.9 | 2.4 | 43.3 | 80.2 | 14998 | 2 | 0 | - | - |
| control | 1000 | 359.0 | 830.3 | 137.7 | 471.4 | 5641 | 9359 | 0 | 22482 | 5529 |
| plain | 5000 | 4950.0 | 10.1 | 68.6 | 85.4 | 74281 | 719 | 0 | - | - |
| control | 5000 | 345.8 | 859.5 | 135.5 | 473.2 | 5442 | 69558 | 0 | 21667 | 5455 |
| plain | 10000 | 8625.9 | 36.5 | 84.1 | 84.6 | 129644 | 20356 | 0 | - | - |
| control | 10000 | 327.5 | 914.8 | 137.5 | 500.3 | 5168 | 144832 | 0 | 20639 | 4883 |
| after | 1000 | 432.2 | 664.3 | 137.8 | 462.5 | 6739 | 8261 | 0 | 27035 | 6191 |
| after | 5000 | 365.8 | 936.0 | 139.4 | 464.8 | 5742 | 69258 | 0 | 22975 | 5284 |
| after | 10000 | 384.2 | 760.4 | 137.8 | 464.1 | 6019 | 143981 | 0 | 24102 | 5708 |
| rev | 10000 | 410.2 | 698.6 | 139.1 | 470.3 | 6409 | 143591 | 0 | 25590 | 5928 |
| rev | 5000 | 482.2 | 753.8 | 148.4 | 479.8 | 7488 | 67512 | 0 | 29909 | 7202 |
| rev | 1000 | 491.8 | 743.1 | 150.0 | 498.5 | 7595 | 7405 | 0 | 30770 | 6773 |
| prevrev | 10000 | 372.0 | 897.1 | 142.6 | 467.9 | 5836 | 144164 | 0 | 22837 | 5815 |
| prevrev | 5000 | 410.7 | 894.0 | 145.2 | 467.9 | 6417 | 68583 | 0 | 25141 | 6428 |
| prevrev | 1000 | 499.1 | 819.8 | 147.9 | 519.9 | 7743 | 7257 | 0 | 30820 | 7505 |

Control and prevrev used the prior compiled worker SDK. After and rev used the updated build. Plain and control ran in ascending order at each rate, followed by after in ascending order. The descending pass paired rev then prevrev at each rate. Averages cover two 15-second windows per SDK build, including the per-window percentiles. Plain ran once per rate. Worker counters stop before final flush. Fallback keeps processing local when the worker cannot accept work. Machine speed varied, and the plain server itself could not sustain 10,000 RPS.

## Changes

- Reuse the isolated scrubber and frozen SDK metadata on the worker until the policy, revision or metadata changes. Send configuration on the first batch of every worker lifetime.
- Send parallel event and label arrays in groups of up to 64 instead of allocating a wrapper for each message. Keep completion callbacks in the dispatch map and cancel scheduled sends when a group fills. The async pipeline still retains bounded inputs for local fallback.
- Hand eligible serialized events directly to the private queue representation after rechecking privacy and client identity. Reconstruct full objects on inspection, retries and policy refresh. Oversized output uses the standard transport path. Structured cloning still transfers event data and result strings.

## Allocation profile

Separate 7-second Inspector runs at 5,000 offered RPS sampled main-thread allocations, including collected objects, at 64 KiB intervals. Before, 674,883,912 estimated bytes over 3,231 responses gave 204 KiB per response. After, 605,024,000 over 3,030 gave 195 KiB, a 4.4% decrease. These estimates include Express and exclude worker heap allocations. The profiled run itself was slower after the change (425 to 396 RPS). It is separate from the unprofiled comparison.

The main-thread CPU self-sample share for processAdmitted fell from 4.9% to 2.1%. Its share of sampled allocations fell from 9.7% to 5.3%. postMessage fell from 2.1% to 1.9% CPU and garbage collection from 6.3% to 5.5%. These short profiles do not establish a single dominant bottleneck. Local profile pairs are saved in dist-tests/perf-evidence/msg-original.json and msg-optimized.json.

## Reproduction

Linux Docker, Node 26.5.0, isolated networking, separate loopback Express, generator and collector processes. The SDK used 100% request, trace and standalone span sampling. Each case warmed at 1,000 RPS for three seconds. The generator skips slots at 256 in flight. Completed RPS excludes late responses. HTTP successes and latency include drain. Final explicit flush is outside CPU measurements.

Build the SDK and test fixtures, then run `PIPE_STATS=1 VERIFY_IDS=1 SPAN_RATE=1 SECONDS_PER_RUN=15 RATES=1000,5000,10000 node scripts/http-rate-benchmark.mjs`. Use SDK_ONLY=1 for instrumented-only runs. The comparison harness imported the preserved pre-change build. HTTP_COMMUNICATION_RESULTS.json contains all raw windows.

## Verification

978 unit and integration tests passed with no skips. New tests cover policy and metadata rotation, label isolation, packed event restoration and oversized worker output. Both builds, package checks, event schema checks and a CommonJS worker smoke test passed.
