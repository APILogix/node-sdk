# Express HTTP stress test, 17 December 2026

The instrumented service missed all three throughput targets in both passes. Use these measurements for the tested configuration only.

## Method

Node 26.5.0, SDK 3.3.4, Linux Docker on an i5-13420H, loopback only. Each case used a fresh single Express process, a separate HTTP generator and a separate synthetic collector. The GET endpoint returned a tiny JSON response. The SDK used Express middleware, tracing, request capture, errors and metrics, with request and trace sampling set to 100% and a 100 ms transport flush interval. The test fixture leaves span sampling at zero.

Each process warmed up for 3 seconds at a target of 1,000 RPS, then ran for 15 seconds. Pass 2 reversed both rate order and SDK order. No cloud network, database, cold-start time or production workload was measured. The Windows setup probe failed to initialize under host contention and is excluded.

## Measurements

|Pass|Target|SDK|RPS|p50 ms|p95 ms|p99 ms|App CPU %|Peak RSS MiB|Loop p99 ms|OK|Errors|Unsent|Request events|Trace events|
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
|1|1000|off|999.87|0.79|1.30|1.55|27.61|80.32|6.13|14999|0|1|0|0|
|1|1000|on|642.93|388.37|457.98|475.59|130.12|463.83|472.12|9900|0|5100|9900|9900|
|1|5000|off|4999.20|0.84|1.80|2.19|41.64|81.21|6.46|74998|0|2|0|0|
|1|5000|on|666.00|373.66|473.91|503.00|129.98|481.81|505.41|10244|0|64756|10244|10244|
|1|10000|off|9962.33|1.28|3.30|16.07|60.09|85.77|7.31|149456|0|544|0|0|
|1|10000|on|679.13|372.14|441.57|469.73|129.72|486.56|457.97|10443|0|139557|10443|10443|
|2|10000|on|654.73|395.06|464.91|519.64|128.75|479.25|515.11|10077|0|139923|10077|10077|
|2|10000|off|9973.93|1.15|2.91|14.20|56.90|84.25|6.62|149628|15|357|0|0|
|2|5000|on|679.07|378.95|448.26|478.65|129.53|473.13|488.90|10441|0|64559|10441|10441|
|2|5000|off|4999.13|0.87|1.84|2.72|43.50|84.06|6.52|74996|0|4|0|0|
|2|1000|on|676.40|370.33|434.95|470.01|129.01|430.19|446.96|10402|0|4598|10402|10402|
|2|1000|off|999.87|0.84|1.24|1.45|28.23|79.90|6.16|14999|0|1|0|0|

RPS counts successful responses inside the timed window. OK includes late completions. Unsent counts scheduled requests skipped at 256 in flight or when the generator ran out of time. Latencies cover issued requests from dispatch to response end. CPU includes application worker threads, with 100% equal to one logical core. CPU and RSS cover the measurement and pending responses, excluding the final SDK flush.

The SDK logged span pipeline overload and telemetry byte budget warnings. Collector counts include the final flush and do not prove unique delivery or durable storage. These are short saturation tests. They cannot establish memory leaks, maximum sustainable capacity or the exact cause of the slowdown.

## Reproduce

After compiling the SDK and tests, run these commands in a Linux shell from the project root with the test dependencies installed.

```sh
node scripts/http-rate-benchmark.mjs
SDK_FIRST=1 RATES=10000,5000,1000 node scripts/http-rate-benchmark.mjs
```
