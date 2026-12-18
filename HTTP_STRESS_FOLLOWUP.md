# Node SDK stress test follow-up

**The SDK still misses the release targets.** The original workload improved. Full standalone export recovered missing spans at the cost of lower throughput in these runs. One saturated window had HTTP failures and duplicate deliveries. Keep that window in the results.

Linux Docker on an Intel i5-13420H, Node 26.5.0, SDK 3.3.4. One Express JSON endpoint, a separate generator and a separate in-memory collector over loopback. Each case warmed for 3 seconds, then ran for 15 seconds. Each rate was measured in ascending and descending passes. CPU includes the app and its worker threads, with 100% equal to one logical core. Peak RSS was sampled every 50 ms. The host was shared and timings varied substantially.

## Before and after

Each value is the average of two windows, including the window with HTTP failures. Latencies average the two p95 measurements. Original refers to [the earlier test](HTTP_STRESS_RESULTS.md) with requests and traces at 100% and standalone spans at 0%. Full adds 100% standalone sampling. Full before used the preserved pre-change compiled SDK. Full after used the final retry correction. The original workload rerun preceded the correction and had no failed batch sends.

|Target|Workload|RPS|p95 ms|CPU %|Peak RSS MiB|
|---:|---|---:|---:|---:|---:|
|1000|Baseline|999.87|1.54|30.94|79.37|
|1000|Original before|659.66|446.47|129.56|447.01|
|1000|Original after|888.60|392.52|125.85|413.58|
|1000|Full before|307.33|1007.82|126.81|443.26|
|1000|Full after|209.63|2655.76|117.30|355.72|
|5000|Baseline|4999.23|2.19|46.44|82.06|
|5000|Original before|672.54|461.09|129.75|477.47|
|5000|Original after|939.97|332.06|126.10|437.69|
|5000|Full before|308.40|983.25|124.96|467.02|
|5000|Full after|271.00|1340.86|118.26|433.77|
|10000|Baseline|9959.73|5.83|63.61|84.84|
|10000|Original before|666.93|453.24|129.24|482.90|
|10000|Original after|895.23|347.67|125.56|433.20|
|10000|Full before|291.60|1027.40|124.84|455.60|
|10000|Full after|277.73|1277.29|118.91|423.77|

The thresholds were less than 5% throughput reduction, 5 ms extra p95 latency, 10 CPU percentage points and 50 MiB extra RSS. Neither configuration met them. At the 10,000 target, full sampling added 55.3 CPU points and 339 MiB while serving far fewer requests. These CPU deltas compare the same offered rate, not equal completed traffic.

## Delivery and retries

- Previously 29,629 of 86,265 span IDs in the received trees lacked a matching standalone span. In the six final full-sampling windows all 73,104 embedded span IDs had a matching standalone ID and none were extra. This cannot detect spans missing from both streams.
- The final six windows had 24,285 HTTP successes, 170 failures and 455,545 requests never issued. One 1,000 RPS window recorded a send timeout, 171 repeated request events and 1,861 traces for 1,778 successful responses. Failed client requests may reach the server. The separate repeat delivered 5,575 request events, 5,575 traces and 16,725 standalone spans without duplicate IDs or HTTP errors. It is excluded from the averages.
- In a preliminary run a socket reset left 54 traces outstanding at flush. The flush loop treated failed events as retry rounds. It now counts failed rounds and respects its deadline and quota backoff. A real socket reset regression test reproduced the failure and verified all 54 IDs on retry. A lost acknowledgement can still cause duplicates.
- Adaptive sampling was off during comparisons. A separate adaptive run at 10,000 offered RPS achieved 291 RPS with 4,614 traces and 13,842 spans. The pressure-state tests exercised reduced rates. This run alone does not show that throttling activated.

## CPU and allocation findings

Six-second inspector profiles at 1,000 offered RPS used the original workload and sampled main-thread allocations every 65,536 bytes including collected objects. Profiling runs are excluded from throughput comparisons. Estimated allocations fell from 743,310,696 bytes for 2,527 successes to 535,765,112 for 3,279, approximately 287 to 160 KiB per success. This is allocation churn, not retained memory.

|Function|Before CPU self samples|After|
|---|---:|---:|
|sanitizeResourceAttributes|7.65%|0.09%|
|scrubValueWithBudget|3.92%|2.38%|
|spanToEvent|2.66%|1.52%|
|truncateObject|2.54%|1.71%|
|rememberScrubbed|0%|2.43%|
|writev|5.56%|6.52%|

Resource labels now reuse sanitized values under the current policy. Assembled traces are normalized once. Immutable JSON snapshots avoid repeat worker copies for eligible small scrubbed events. Privacy refreshes invalidate the snapshots. Public capture retains bounded copying. Express and listener binding avoid redundant context work. These changes leave substantial costs for HTTP I/O, garbage collection, context propagation, sanitization and serialization.

The previous OpenTelemetry processor released up to 512 spans at once in front of a 1,000-event pending limit. The SDK now exports from the aggregation processor and batches at transport. This removes burst pressure but puts more work close to request handling. The earlier build skipped substantial work by losing spans. The measurements cannot isolate how much of the full-sampling slowdown came from each change. Telemetry byte-budget warnings were observed. The collector acknowledged in memory. Production persistence, cloud latency and sustained capacity were not tested.

## Raw measurements

RPS counts successful responses completed inside the window. HTTP OK includes late completions. Unsent includes scheduled requests skipped at 256 in flight or at window end. The pass1 and pass2 rows use original settings. oldspans and oldrev are the preserved full-sampling build. spans and newrev are intermediate checks before the retry correction. fixed and fixedrev are final. check1000 is the extra repeat. Missing, extra and duplicate columns show checks only where enabled. Duplicate counts include absent event IDs if any.

|Run|Rate|SDK|RPS|p95 ms|p99 ms|CPU %|RSS MiB|OK|Failed|Unsent|Requests|Traces|Spans|Missing|Extra|Duplicate|
|---|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
|adaptive|10000|on|290.53|1033.60|1057.68|118.17|434.19|4614|0|145386|4614|4614|13842|0|0|0|
|check1000|1000|off|999.87|2.58|5.39|38.75|78.61|14998|0|2|0|0|0|0|0|0|
|check1000|1000|on|354.60|907.16|984.21|117.48|405.90|5575|0|9425|5575|5575|16725|0|0|0|
|finalprofile|1000|on|504.17|621.94|642.09|135.64|332.17|3279|0|2721|3279|3279|0|-|-|0|
|fixed|1000|on|317.80|1297.07|1479.88|118.30|412.95|5022|0|9978|5022|5022|15066|0|0|0|
|fixed|5000|on|324.20|943.95|962.83|117.59|432.54|5118|0|69882|5118|5118|15354|0|0|0|
|fixed|10000|on|269.47|1335.84|1542.28|118.25|417.02|4298|0|145702|4298|4298|12894|0|0|0|
|fixedrev|10000|on|286.00|1218.74|1317.00|119.57|430.53|4546|0|145454|4546|4546|13638|0|0|0|
|fixedrev|5000|on|217.80|1737.77|2021.37|118.93|435.00|3523|0|71477|3523|3523|10569|0|0|0|
|fixedrev|1000|on|101.47|4014.46|6108.80|116.30|298.48|1778|170|13052|2032|1861|5583|0|0|171|
|newrev|10000|on|325.80|898.63|924.79|118.96|435.82|5142|0|144858|5142|5088|15426|0|162|0|
|newrev|5000|on|298.07|1041.32|1083.35|118.57|438.12|4727|0|70273|4727|4727|14181|0|0|0|
|newrev|1000|on|335.60|925.20|969.44|117.89|407.96|5290|0|9710|5290|5290|15870|0|0|0|
|oldrev|10000|on|289.00|1058.45|1107.04|125.09|452.54|4591|0|145409|4591|4591|9235|4538|0|0|
|oldrev|5000|on|344.67|871.13|902.51|127.29|467.79|5426|0|69574|5426|5426|10628|5650|0|0|
|oldrev|1000|on|336.87|923.88|971.39|128.36|441.74|5309|0|9691|5309|5309|10351|5576|0|0|
|oldspans|1000|on|277.80|1091.76|1175.34|125.26|444.78|4422|0|10578|4422|4422|8912|4354|0|0|
|oldspans|5000|on|272.13|1095.38|1136.34|122.63|466.25|4338|0|70662|4338|4338|8558|4456|0|0|
|oldspans|10000|on|294.20|996.36|1048.58|124.59|458.65|4669|0|145331|4669|4669|8952|5055|0|0|
|pass1|1000|off|999.87|1.75|2.25|32.30|78.94|14999|0|1|0|0|0|-|-|-|
|pass1|1000|on|839.93|462.83|534.46|124.87|411.30|12701|0|2299|12701|12701|0|-|-|-|
|pass1|5000|off|4998.93|2.39|4.30|47.82|82.98|74994|0|6|0|0|0|-|-|-|
|pass1|5000|on|945.93|332.91|377.10|125.91|437.95|14445|0|60555|14445|14445|0|-|-|-|
|pass1|10000|off|9966.53|4.98|17.23|63.51|84.63|149537|0|463|0|0|0|-|-|-|
|pass1|10000|on|890.73|357.32|415.92|125.39|436.31|13616|0|136384|13616|13616|0|-|-|-|
|pass2|10000|on|899.73|338.03|374.28|125.73|430.09|13752|0|136248|13752|13752|0|-|-|-|
|pass2|10000|off|9952.93|6.69|19.46|63.71|85.05|149303|0|697|0|0|0|-|-|-|
|pass2|5000|on|934.00|331.21|362.94|126.30|437.43|14266|0|60734|14266|14266|0|-|-|-|
|pass2|5000|off|4999.53|2.00|2.75|45.07|81.14|74993|0|7|0|0|0|-|-|-|
|pass2|1000|on|937.27|322.20|346.00|126.84|415.86|14191|0|809|14191|14191|0|-|-|-|
|pass2|1000|off|999.87|1.34|1.58|29.59|79.79|14999|0|1|0|0|0|-|-|-|
|spans|1000|on|468.13|619.21|702.41|120.16|489.51|7277|0|7723|7277|7277|21831|0|0|0|
|spans|5000|on|243.20|1263.93|1350.15|117.28|436.16|3904|0|71096|3904|3904|11712|0|0|0|
|spans|10000|on|268.13|1240.87|1277.33|117.57|431.84|4278|0|145722|4278|4278|12834|0|0|0|

## Reproduce on Linux

Use installed development dependencies and run each command separately in the SDK checkout.

```sh
node node_modules/typescript/bin/tsc
node node_modules/typescript/bin/tsc -p tsconfig.test.json
node scripts/http-rate-benchmark.mjs
SDK_FIRST=1 RATES=10000,5000,1000 node scripts/http-rate-benchmark.mjs
SDK_ONLY=1 SPAN_RATE=1 VERIFY_IDS=1 node scripts/http-rate-benchmark.mjs
SDK_ONLY=1 SPAN_RATE=1 VERIFY_IDS=1 RATES=10000,5000,1000 node scripts/http-rate-benchmark.mjs
SDK_ONLY=1 SPAN_RATE=1 VERIFY_IDS=1 ADAPTIVE=1 RATES=10000 node scripts/http-rate-benchmark.mjs
PROFILE=sample SDK_ONLY=1 RATES=1000 SECONDS_PER_RUN=6 VERIFY_IDS=1 node scripts/http-rate-benchmark.mjs
```
