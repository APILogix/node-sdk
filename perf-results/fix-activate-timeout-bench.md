# Benchmark Status & Original Gates (`fix-activate-timeout` @ `a4580f1`)

Status: **NOT RUN** — host did not meet the required preconditions (`AC`, `idle`, `High Performance`).

## Recorded Host State (Windows 11, i5-13420H, 16 GiB RAM)

| Check | `BatteryStatus` | Power Plan | Free RAM | CPU % | Eligible? |
|---|---:|---|---:|---:|---|
| Start of session (before Task 1) | `2` (AC online) | `Balanced` (`381b4222-f694-41f0-9685-ff5bb260df2e`) | `4.43 / 15.64 GiB` | `58.06%` | **NO** (not High Performance, not idle, `< 6 GiB` free) |
| Before Task 2D benchmark gate | `2` (AC online) | `Balanced` (`381b4222-f694-41f0-9685-ff5bb260df2e`) | `5.28 / 15.64 GiB` | `32.63%` | **NO** (not High Performance, not idle, `< 6 GiB` free) |

Per task rules, **no** `500 / 1k / 5k` (`SPAN_RATE=0` or `SPAN_RATE=1`) benchmarks were executed on `a4580f1`. All baseline numbers below are **Windows, provisional** and cited directly from `perf-results/root-cause/ROOT_CAUSE_REPORT.md` (`be13483`, prior session).

## Task 2E — Original Gates Table

| Gate | Original Target | Baseline `be13483` (Windows, provisional; source) | Current `fix-activate-timeout` (`a4580f1`) |
|---|---|---|---|
| Throughput capacity loss at saturation | `< 5%` | `90.66%` loss (`1,028.1` vs `11,011.7 RPS`; `perf-results/root-cause/ROOT_CAUSE_REPORT.md:13,43`) | **not measured** (`NOT RUN` — host `Balanced`, not idle) |
| P95 latency delta at `500 RPS` | `< 5 ms` | `+13.38 ms` (`14.83` vs `1.44 ms`; `perf-results/root-cause/ROOT_CAUSE_REPORT.md:14,44`) | **not measured** (`NOT RUN` — host `Balanced`, not idle) |
| CPU overhead (`us/req` & `pp`) | `< 10 pp` (`~100 us/req` @ 1k, `~200 us/req` @ 500) | `500`: `+118.01 pp` (`+2,363.0 us/req`); `1k`: `+141.72 pp` (`+1,457.8 us/req`); `5k`: `+122.04 pp` (`+1,517.6 us/req`) (`perf-results/root-cause/ROOT_CAUSE_REPORT.md:15,45`) | **not measured** (`NOT RUN` — host `Balanced`, not idle) |
| Memory (idle post-init) | `< 50 MiB` | `+51.3 MiB` over plain Express (`perf-results/root-cause/ROOT_CAUSE_REPORT.md:16,46`) | **not measured** (`NOT RUN` — host `Balanced`, not idle) |
| Memory (under load) | `< 50 MiB` | `500`: `+331.82 MiB`; `1k`: `+367.49 MiB`; `5k`: `+408.16 MiB` (`perf-results/root-cause/ROOT_CAUSE_REPORT.md:16,46`) | **not measured** (`NOT RUN` — host `Balanced`, not idle) |
