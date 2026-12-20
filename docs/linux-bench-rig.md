# Linux Benchmark Rig Specification

Status: **Design spec only** (no benchmarks have been executed against this rig).

Purpose: Produce reproducible, coordinated-omission-free latency, CPU, memory, and soak measurements for `@lynktrace/node` against plain Express, bare OpenTelemetry, and peer commercial SDKs on dedicated Linux hardware.

---

## 1. Topology & Host Configuration

### Placement (no shared-host contention)
Run three separate nodes (dedicated VMs or bare-metal slices in the same AZ / low-RTT L2 VLAN, `< 0.5 ms` ping):

| Role | Sizing | Core pinning | Purpose |
|---|---|---|---|
| **Server under test (SUT)** | 4 vCPU, 8 GiB RAM, Ubuntu 24.04 LTS (kernel 6.8+) | Pin Node server process to **2 dedicated cores** (`taskset -c 0,1`), leave cores `2,3` for kernel IRQs/SSH/collector agent | Runs the Express app with one variant active at a time |
| **Load generator** | 4 vCPU, 8 GiB RAM, same OS/AZ | Dedicated VM (never co-located on SUT) | Runs `k6` (`constant-arrival-rate`) or `wrk2` open-loop traffic |
| **Mock collector & DB** | 4 vCPU, 8 GiB RAM, same OS/AZ | Dedicated VM (never co-located on SUT) | Hosts PostgreSQL 16 (seeded fixture) and the telemetry sink HTTP server (`200 OK` / `202 Accepted`, gzip decode + event/ID counter, zero disk write) |

### Runtime & OS Pinning
- **Node.js version:** Single pinned LTS binary across every variant and run (e.g. `v22.12.0` or `v24.x` exact patch recorded via `node -v`). Do not mix majors within a run set.
- **CPU governor & frequency:** Disable turbo/boost where supported and lock governor to `performance`:
  - `sudo cpupower frequency-set -g performance`
  - Record `/sys/devices/system/cpu/cpu*/cpufreq/scaling_governor`, `/proc/cpuinfo` model name, and `lscpu` output.
  - Disable swap (`sudo swapoff -a`) and transparent huge pages jitter (`echo never | sudo tee /sys/kernel/mm/transparent_hugepage/enabled`).
- **Isolation:** Stop unattended upgrades, cron jobs, container daemons not in use, and monitoring agents on all three VMs during measurement windows. Confirm load average `< 0.10` before starting each run.
- **Network tuning:** Confirm loopback/NIC MTU is consistent, record `ss -s` and `ulimit -n` (raise open-file limit to `>= 65536` on SUT and load generator). Use persistent HTTP keep-alive connections from the load generator.
- **Container alternative (if VMs are unavailable):** Separate Docker containers on a dedicated bare-metal Linux host using `--cpuset-cpus="0,1"` (SUT), `--cpuset-cpus="2,3,4,5"` (load gen), `--cpuset-cpus="6,7"` (DB + sink), `--memory=8g --memory-swap=8g`, `--network=host` (or dedicated bridge). Do **not** run on laptops, battery power, or shared CI runners for gate decisions.

---

## 2. Workloads & Load Tiers

### Workload A — Realistic Express Handler (Primary)
An Express app listening on port `3000` with a pooled PostgreSQL client (`pg.Pool`, `max: 20`, idle timeout `30 s`, prepared statements):

- **Route:** `GET /api/orders/:id` (IDs drawn uniformly from a seeded 10,000-row table).
- **Exact handler steps:**
  1. Parse & validate `:id` parameter.
  2. Execute one parameterized DB query:
     `SELECT id, customer_id, status, total_cents, created_at FROM orders WHERE id = $1`
     (expected latency `~1–3 ms` on warm Postgres in same AZ; seeded table fits in `shared_buffers`).
  3. Execute a deterministic `10–20 ms` work simulation representing business logic + serialization (choose one exact constant per run set, e.g., **15 ms total target handler budget**: `await sleep(12)` or `crypto` / JSON work consuming a fixed measured duration — recommend **non-blocking `await setTimeout(12)` + small fixed CPU work (serialize/hash a ~2 KiB order DTO)** so the event loop stays realistic for I/O-bound Node APIs, NOT a pure CPU spin that hides SDK event-loop overhead).
  4. Return `200 OK` JSON (~1–2 KiB payload) with `Content-Type: application/json`.
- **Optional secondary query variant (if testing deeper trees):** `GET /api/orders/:id/detail` issuing 2 sequential DB queries + 1 loopback HTTP call to the mock dependency service (~3–4 child spans total). Keep `GET /api/orders/:id` as the primary headline workload.

### Workload B — Hello-World Control (Overhead Amplifier)
- **Route:** `GET /healthz` returning `200 OK` with plain text `"ok"` (zero DB, zero async wait, zero JSON work).
- Purpose: Isolates fixed per-request SDK/OTel overhead without handler time masking CPU or event-loop queueing.

### Load Tiers (Open-Loop Only)
Use an **open-loop** load generator so response latency stalls never slow down request arrival rate (avoids coordinated omission):

- **Preferred tool:** `k6` with `executor: 'constant-arrival-rate'` (`preAllocatedVUs` and `maxVUs` sized generously so VU starvation never turns open-loop into closed-loop; monitor `dropped_iterations` and require `0` for valid fixed-rate windows).
- **Alternative:** `wrk2` (`-R <rps> -t 4 -c 200 -d <duration>s --latency`).

| Tier | Offered Rate | Purpose |
|---|---|---|
| **Low** | `100 RPS` | Idle/steady-state baseline, memory floor, batch timer behavior |
| **Moderate** | `500 RPS` | Typical single-process production API load |
| **Target** | `1,000 RPS` | High single-process load (valid only if achieved RPS >= 98% of offered and `dropped_iterations == 0`) |
| **Saturation** | Ramped / binary-searched step-up until P99 exceeds 500 ms, error rate > 0.1%, or achieved RPS plateaus | Reported separately as **max sustainable RPS per pinned core** (`sustainable_rps / 2`) |

---

## 3. Variants Under Test

Run every variant on the exact same Express app code, Node binary, DB seed, and pinned cores. Disable sampling bias by configuring **identical effective sampling (100% traces + requests, standalone spans off if that is the product default — record exact config for every variant)** and identical batch/flush intervals:

| Variant | Description | Config Parity Rules |
|---|---|---|
| **`plain`** | Express app + `pg`, zero telemetry SDK or OTel packages imported | Control baseline |
| **`otel-bare`** | Upstream `@opentelemetry/sdk-trace-node` + `@opentelemetry/instrumentation-http` + `@opentelemetry/instrumentation-express` (`@opentelemetry/instrumentation-pg` if measuring DB spans) exporting via OTLP/HTTP gzip on the same batch size / flush interval | Same sampling rate, same collector endpoint, same batch interval |
| **`lynktrace-sdk`** | `@lynktrace/node` at the exact git SHA under test (`dist/` build), pointed at the mock collector via `LYNKTRACE_ENDPOINT` / `PULSE_BASE_URL` | Log full resolved SDK config (sampling, batchSize, flushIntervalMs, clamps, privacy rules, worker count) |
| **`dd-trace`** *(optional, if licensing allows)* | `dd-trace` latest pinned version, exporting to a local mock Datadog Agent HTTP sink | Same sampling (100%), same flush interval, same instrumentation scope (HTTP + Express + pg) |
| **`sentry`** *(optional, if licensing allows)* | `@sentry/node` latest pinned version, exporting to a local mock Sentry envelope sink | Same `tracesSampleRate: 1.0`, same instrumentation scope, same flush interval |

---

## 4. Execution Method

1. **Warmup (discarded):** `60 s` at the target tier RPS (for saturation, `60 s` at `500 RPS` before ramping) so V8 JIT, hidden classes, DB pools, keep-alive sockets, and telemetry batching reach steady state.
2. **Measurement window:** `180 s` (3 minutes) per run at fixed-rate tiers.
3. **Repetitions:** Minimum **5 runs per variant per tier** (more if range exceeds 15% of median).
4. **Order alternation:** Rotate variant order across rounds to cancel thermal drift, cloud noisy-neighbor bias, and time-of-day variance (e.g., round 1: `A, B, C, D, E`; round 2: `B, C, D, E, A`; ...). Restart the SUT server process cleanly between every run (no leftover heap, timers, or queued events).
5. **No silent discarding:** Never drop a run silently. Compute and report:
   - **Median** and **full `[min..max]` range** across all runs.
   - **Outlier flagging rule:** Flag any run where host load average at start `> 0.25`, `dropped_iterations > 0`, integrity error count `> 0`, or metric deviates `> 3× MAD` from the round median; report both all-runs and flagged-excluded summaries side by side with the reason for each flag.
6. **Pre-run host-state snapshot (recorded before every run):**
   - UTC timestamp, git SHA, Node version, variant name, tier
   - `/proc/loadavg`, `/proc/meminfo` (`MemTotal`, `MemAvailable`), `scaling_governor`, CPU frequency snapshot (`MHz`), active swap (`0`), kernel version
   - Disk free space and network RTT (`ping -c 5` to DB/collector VM)

---

## 5. Metrics & Collection Formulas

Collect every metric from the **SUT server process only** (exclude load generator, DB, and collector processes):

| Metric | Unit | Collection Source & Formula |
|---|---|---|
| **Latency P50 / P95 / P99** | ms (absolute) | Open-loop load generator (`k6` `http_req_duration` or `wrk2` histogram) — report **absolute ms** per variant and delta vs `plain` |
| **Throughput** | RPS | Completed `2xx` responses divided by exact measurement window seconds (`achieved_rps / offered_rps` recorded) |
| **Process CPU per request** | us/req | Read `/proc/<pid>/stat` fields `utime` (14) + `stime` (15) at end of warmup and end of measurement window: `((Δutime + Δstime) / CLK_TCK * 1e6) / completed_requests`. Includes main thread, worker threads, libuv threadpool, and GC threads. **Do not use wall-clock sampling.** Also record per-thread split from `/proc/<pid>/task/<tid>/stat` if available |
| **RSS (after warmup & end)** | MiB | `VmRSS` from `/proc/<pid>/status` sampled every `1 s`; report `rss_post_warmup`, `rss_end`, and `rss_peak` |
| **Heap used / total (after warmup & end)** | MiB | `process.memoryUsage().heapUsed`, `heapTotal`, `external`, `arrayBuffers` emitted from a lightweight in-process metrics hook over a control port or `SIGUSR2` (sampled every `5 s`, never on the hot path) |
| **Outbound POSTs/s** | POSTs/s | Counted at mock collector (`total_posts / window_seconds`), broken down by route |
| **Events/req** | events/req | Counted at mock collector (`total_events / completed_requests`), broken down by event type |
| **Drops** | count | SDK internal drop counters (queue overflow, pipeline overload, rate limiter, truncated spans) collected at end of run via control hook before shutdown |
| **`localFallback`** | count | Worker-starvation fallback counter collected at end of run (verify `0` below saturation) |
| **GC time & pause counts** | ms (and `%` of window), count | `perf_hooks.PerformanceObserver` observing `entryTypes: ['gc']` (lightweight aggregate sum + count by kind: scavenge, mark-compact, incremental), or `--trace-gc` in a separate diagnostic-only pass (do not leave `--trace-gc` stderr logging on during latency runs) |
| **Integrity** | count | Non-zero `invalid`, `badTrace`, `unpaired`, `missingSpans`, `extraSpans` flags the run |

---

## 6. Soak Test (Memory Leak & Stability)

- **Duration:** `12–24 hours` continuously after a `30-minute` discarded warmup.
- **Load:** Fixed rate at **60–75% of the measured `lynktrace-sdk` saturation RPS** (so queue growth/backpressure is not confused with a leak; confirm `localFallback == 0` and queue depth flat).
- **Sampling:** Record `VmRSS` (`/proc/<pid>/status`), `heapUsed`, `heapTotal`, `external`, `arrayBuffers`, queue high-water mark, `POSTs/s`, `drops`, and `GC pause sum` every **60 seconds**.
- **Leak analysis:**
  - Fit an ordinary least-squares **linear regression slope** (`MiB / hour` and `R²`) over the **post-warmup** window for both `VmRSS` and `heapUsed`.
  - Capture two V8 heap snapshots via `inspector` (`HeapProfiler.takeHeapSnapshot`, off-window before and after measurement so snapshot pauses do not pollute latency):
    - `snapshot-start.heapsnapshot`: immediately after the 30-min warmup + explicit GC (`--expose-gc` or inspector `collectGarbage`).
    - `snapshot-end.heapsnapshot`: after the 12–24 h window drains + explicit GC.
  - Diff retained object counts and shallow/retained sizes by constructor and retainer path; flag any monotonically growing class or closure.

---

## 7. Production Gates (Thresholds Left Blank Intentionally)

Do **not** invent thresholds before competitor baselines exist on this exact rig.

| Gate | Workload / Tier | Metric | Threshold |
|---|---|---|---|
| Throughput capacity loss at saturation | Workload A, saturation | `1 - (sdk_rps_per_core / plain_rps_per_core)` | *(blank — derive below)* |
| Latency overhead (absolute & delta) | Workload A, 100 / 500 / 1k RPS | P50 / P95 / P99 ms | *(blank — derive below)* |
| CPU cost per request | Workload A & B, 500 / 1k RPS | `/proc` CPU us/req (delta vs `plain`) | *(blank — derive below)* |
| Memory footprint | Workload A, 500 / 1k RPS | `rss_end - plain_rss_end` (MiB) | *(blank — derive below)* |
| Soak memory growth | Workload A, 12–24 h fixed RPS | OLS slope (`MiB/hour`) over post-warmup | *(blank — derive below)* |
| Overload resilience | Workload A, above saturation | Host throughput ratio vs `plain`, error rate, drop accounting, post-overload recovery | *(blank — derive below)* |
| Telemetry integrity | All fixed-rate tiers | `invalid`, `badTrace`, `unpaired`, `drops`, `localFallback` | *(blank — derive below)* |

### Procedure to Derive & Freeze Gates
1. Run `plain`, `otel-bare`, and (if licensed) `dd-trace` and `sentry` on **this exact rig** with identical workloads, configs, and sampling.
2. Compute each competitor's median overhead above `plain` (and `otel-bare`'s overhead as the irreducible OpenTelemetry platform floor).
3. Set each gate threshold relative to the observed peer envelope (e.g. explicitly stating whether the target matches `otel-bare + X%`, median of commercial peers, or a chosen SLA budget — owner decision).
4. **Commit the filled-in gate table to git BEFORE measuring `@lynktrace/node` for pass/fail sign-off.** Any later threshold change requires a separate PR with rationale; never adjust gates retroactively after seeing SDK results.

---

## 8. Artifacts & Retention

Keep output minimal and flat — **one results file per run set, no audit-artifact trees**:

- Path convention: `perf-results/linux-rig/<YYYY-MM-DD>-<workload>-<git-sha>.json` (or `.md` summary paired with one `.json` data file).
- Required fields inside that single file:
  - `meta`: git SHA, Node version, kernel, CPU model, pinned cores, `scaling_governor`, load-gen tool + exact command line, DB seed hash, collector mode.
  - `resolvedConfigs`: exact resolved runtime config per variant (for `@lynktrace/node`: sampling rates, route `batchSize`, `flushIntervalMs`, clamps, `maxBatchBytes`, worker count, privacy/scrubbing settings).
  - `runs[]`: every run's start/end host state, raw metrics, `flaggedOutlier` boolean + reason string.
  - `summary`: per-variant, per-tier median, min, max (both all runs and outlier-flagged-excluded).
  - `soak` (when run): per-minute time series, OLS slope + `R²`, and heap-snapshot diff summary (store large `.heapsnapshot` binaries outside git, referenced by SHA-256 hash only).
- Do **not** commit per-run directories, flamegraph dumps, raw stdout/stderr logs, or generated report trees into the repository.
