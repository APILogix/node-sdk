# Remote Configuration Field Reference Guide

This document provides a comprehensive, field-by-field specification of the LynkTrace / Pulse Remote Configuration payload. In this SDK architecture, **all telemetry policy, routing, limits, sampling, and privacy rules are strictly governed by the remote control plane**.

---

## 1. Top-Level Envelope

```json
{
  "success": true,
  "requestId": "01a17786-572c-7595-b206-ca18d0624144",
  "ingestion": { ... },
  "config": { ... }
}
```

| Field | Type | Description in SDK |
| :--- | :--- | :--- |
| `success` | `boolean` | Indicates whether the control-plane handshake succeeded. If `false`, the SDK aborts initialization or retains its current configuration, transitioning to dormant/recovering state. |
| `requestId` | `string` (UUID) | A unique correlation ID assigned by the backend to this handshake. It is logged in startup diagnostics for tracing and cross-system support auditing. |
| `ingestion` | `object` | Legacy / fallback ingestion route block retained for backward compatibility: |
| `ingestion.endpoint` | `string` (URL) | Fallback telemetry endpoint used when granular route mapping is absent. |
| `ingestion.batchSize` | `number` | Default batch size for fallback event transmission. |
| `ingestion.flushInterval` | `number` (ms) | Periodic flush cadence for the fallback ingestion pipeline. |
| `ingestion.maxQueueSize`| `number` | Maximum in-memory capacity for the fallback ingestion queue. |
| `config` | `object` | The primary configuration object containing all SDK subsystem parameters. |

---

## 2. SDK Identity (`config.sdk`)

Defines the tenant and build context stamped on all telemetry envelopes.

```json
"sdk": {
  "release": "1.0.0",
  "configRevision": 1,
  "projectId": "885f9d07-f05f-4db2-86d2-85bd34705649",
  "environment": "production"
}
```

| Field | Type | Description in SDK |
| :--- | :--- | :--- |
| `release` | `string` | The version or Git release SHA of the deployed service (e.g. `1.0.0`). Stamped on all traces, errors, logs, and metrics (`event.release`). |
| `configRevision` | `number` | Monotonically increasing integer incremented every time the config is regenerated. Used for optimistic locking and cache coherence checks. |
| `projectId` | `string` (UUID) | Unique project/tenant ID. The SDK validates that incoming telemetry matches this project ID before dispatching to backend pipelines. |
| `environment` | `string` | The deployment stage (e.g. `production`, `staging`, `development`). Enables backend filtering, alert suppression, and policy scoping. |

---

## 3. Metadata & Cache Coherence (`config.meta`)

Cryptographic signature and compiler audit info.

```json
"meta": {
  "configHash": "9d23c778ff5b9a82fc05471ab3d7989aa489a1c3efa64c05dda345c14c960f4d",
  "generatedAt": "2026-10-26T09:21:49.823Z",
  "generatedBy": "pulse-config-compiler@1"
}
```

| Field | Type | Description in SDK |
| :--- | :--- | :--- |
| `configHash` | `string` (SHA-256) | Cryptographic hash of the configuration payload. During periodic refreshes or telemetry ACKs (`config_u: true`, `same: true`), if the hash is unchanged, the SDK skips re-applying patches, avoiding unnecessary CPU or GC cycles. |
| `generatedAt` | `string` (ISO 8601) | Timestamp indicating when the control plane compiled this configuration snapshot. |
| `generatedBy` | `string` | The compiler identifier that compiled this rule bundle. |

---

## 4. Limits & Memory Safety (`config.limits`)

Hard ceilings to guarantee that SDK telemetry overhead never exhausts host application resources or triggers Node.js Out-Of-Memory (OOM) fatal crashes.

```json
"limits": {
  "maxMemoryMb": "auto",
  "maxQueueSize": 100000,
  "maxPayloadSize": 4194304,
  "maxSpansPerTrace": 5000,
  "maxSpanAttributes": 200,
  "maxAttributeLength": 8192,
  "tenantGovernance": { ... },
  "persistenceGovernance": { ... }
}
```

| Field | Type | Description in SDK |
| :--- | :--- | :--- |
| `maxMemoryMb` | `string \| number` | Memory consumption budget for the SDK. When set to `"auto"`, the SDK inspects `v8.getHeapStatistics()` and automatically pins the limit to 70-80% of max heap to ensure safe operation. |
| `maxQueueSize` | `number` | Maximum number of events retained across in-memory queues before load shedding or backpressure kicks in (`100000`). |
| `maxPayloadSize` | `number` (bytes) | Maximum size of an HTTP transmission batch in bytes (`4194304` = 4 MB). Prevents `HTTP 413 Payload Too Large` responses from backend gateways. |
| `maxSpansPerTrace` | `number` | Hard limit on spans collected for a single trace (`5000`). Prevents infinite recursive loops or deep batch jobs from leaking unbounded spans. |
| `maxSpanAttributes` | `number` | Maximum number of custom attribute keys allowed per span (`200`). Overflow attributes are dropped safely. |
| `maxAttributeLength` | `number` (chars) | Maximum character length of any attribute value (`8192` = 8 KB). Longer strings are safely truncated with `...[truncated]`. |

### Tenant Governance (`limits.tenantGovernance`)
Multi-tenant fair-share queue protection.

| Field | Type | Description in SDK |
| :--- | :--- | :--- |
| `enabled` | `boolean` | When `false`, multi-tenant rate limits are skipped. When `true`, enforces per-tenant fair-share dispatch. |
| `quotaPerWindow` | `number` | Maximum allowed events per individual tenant per time window (`10000`). |
| `criticalReserve` | `number` | Guaranteed reserved buffer slots for critical telemetry (errors/crashes) even when tenant quota is exceeded (`100`). |
| `windowDurationMs` | `number` (ms) | Rolling window length for quota evaluation (`60000` = 1 minute). |
| `maxTenantsTracked`| `number` | Maximum active tenants tracked in the in-memory LRU map (`1000`), preventing memory leaks from cardinality explosion. |

### Persistence Governance (`limits.persistenceGovernance`)
Disk / SQLite spillover governance during prolonged network partitions.

| Field | Type | Description in SDK |
| :--- | :--- | :--- |
| `adaptive` | `boolean` | Enables adaptive disk I/O pacing based on filesystem write latency. |
| `maxPersistPerMinute` | `number` | Upper limit on events saved to disk per minute (`100000`) to prevent disk wear or I/O starvation. |
| `budgetExceededLogIntervalMs` | `number` (ms) | Throttle interval for warnings when the persistence budget is exceeded (`60000` = 1 minute). |

---

## 5. Privacy, Data Scrubbing & PII (`config.privacy`)

Ensures compliance with GDPR, HIPAA, and PCI-DSS by preventing sensitive credentials and personal data from reaching telemetry backends.

```json
"privacy": {
  "capture": {
    "body": false,
    "query": false,
    "cookies": false,
    "headers": false,
    "response": false
  },
  "scrubbing": {
    "enabled": true,
    "fields": [ "password", "secret", "token", "apiKey", ... ],
    "headers": [ "authorization", "proxy-authorization", "cookie", ... ]
  },
  "piiDetection": {
    "enabled": true,
    "maskIPs": true,
    "maskEmails": true,
    "maskPhones": true
  }
}
```

### Data Capture Flags (`privacy.capture`)
| Field | Type | Description in SDK |
| :--- | :--- | :--- |
| `body` | `boolean` | If `false`, HTTP request bodies and SQL/NoSQL query parameters are excluded from spans. |
| `query` | `boolean` | If `false`, URL query strings (e.g. `?token=xyz`) are excluded from span attributes. |
| `cookies` | `boolean` | If `false`, HTTP Cookie headers are omitted from spans. |
| `headers` | `boolean` | If `false`, non-essential HTTP request/response headers are omitted from spans. |
| `response` | `boolean` | If `false`, downstream HTTP response bodies are excluded. |

### Field & Header Scrubbing (`privacy.scrubbing`)
| Field | Type | Description in SDK |
| :--- | :--- | :--- |
| `enabled` | `boolean` | Master toggle for the recursive payload security scrubber. |
| `fields` | `string[]` | Sensitive key names (case-insensitive substring/exact match). Values matched against these keys are replaced with `"[REDACTED]"`. |
| `headers` | `string[]` | HTTP headers automatically redacted from all captured request/response metadata. |

### PII Detection & Masking (`privacy.piiDetection`)
| Field | Type | Description in SDK |
| :--- | :--- | :--- |
| `enabled` | `boolean` | Enables regex-based scanning and redaction of text messages, URLs, and attributes. |
| `maskIPs` | `boolean` | Automatically masks IPv4 and IPv6 addresses (e.g. `192.168.1.1` → `[IP_MASKED]`). |
| `maskEmails` | `boolean` | Automatically masks email addresses (e.g. `john.doe@example.com` → `j***@e*****.com`). |
| `maskPhones` | `boolean` | Automatically masks telephone numbers conforming to E.164 and local formats. |

---

## 6. Runtime & Cache Lifecycle (`config.runtime`)

Controls how long the SDK trusts cached configuration before refreshing from the control plane.

```json
"runtime": {
  "configTtlSeconds": 300,
  "staleWhileRevalidate": true
}
```

| Field | Type | Description in SDK |
| :--- | :--- | :--- |
| `configTtlSeconds` | `number` (s) | TTL in seconds (`300` = 5 minutes). When expired, the SDK schedules an unref background timer to check for remote configuration updates. |
| `staleWhileRevalidate` | `boolean` | When `true`, if a remote refresh is in progress or fails due to network outage, the SDK serves from the existing cached configuration seamlessly without throwing errors. |

---

## 7. Feature Toggles (`config.features`)

Granular switches enabling or disabling individual SDK subsystems.

```json
"features": {
  "crons": true,
  "errors": true,
  "logging": true,
  "metrics": true,
  "tracing": true,
  "profiling": true,
  "gcMonitoring": true,
  "requestCapture": true,
  "runtimeMetrics": true,
  "eventLoopMonitoring": true
}
```

| Field | Type | Description in SDK |
| :--- | :--- | :--- |
| `crons` | `boolean` | Enables Cron job heartbeat monitoring and schedule check-ins (`checkin()`). |
| `errors` | `boolean` | Enables automated and manual error capture (`captureException()`, `captureError()`). |
| `logging` | `boolean` | Enables application log telemetry collection (console interception, Winston, Pino). |
| `metrics` | `boolean` | Enables user-defined metric collection (`recordMetric()`, `count()`, `gauge()`). |
| `tracing` | `boolean` | Enables OpenTelemetry distributed tracing and span creation. |
| `profiling` | `boolean` | Enables V8 CPU and memory heap profile snapshots. |
| `gcMonitoring` | `boolean` | Enables V8 Garbage Collection performance observer tracking GC pause latencies. |
| `requestCapture` | `boolean` | Enables HTTP server incoming request tracking and transaction lifecycle spans. |
| `runtimeMetrics` | `boolean` | Enables periodic reporting of CPU usage, memory heap, and RSS metrics. |
| `eventLoopMonitoring`| `boolean` | Enables `perf_hooks.monitorEventLoopDelay()` tracking event loop lag and saturation. |

---

## 8. Sampling Policies (`config.sampling`)

Head-sampling probabilities ranging from `0.0` (drop all) to `1.0` (keep 100%).

```json
"sampling": {
  "traces": 1,
  "spans": 1,
  "errors": 1,
  "logs": 1,
  "metrics": 1,
  "crons": 1,
  "events": 1,
  "requests": 1,
  "profiles": 1,
  "messages": 1,
  "routes": {}
}
```

| Field | Type | Description in SDK |
| :--- | :--- | :--- |
| `traces` | `number` (`0..1`) | Sampling rate for root traces (`1` = 100%). Evaluated deterministically at trace initiation. |
| `spans` | `number` (`0..1`) | Sampling rate for child spans within an active trace. |
| `errors` | `number` (`0..1`) | Sampling rate for error and exception events. |
| `logs` | `number` (`0..1`) | Sampling rate for application log events. |
| `metrics` | `number` (`0..1`) | Sampling rate for runtime and custom metrics. |
| `crons` | `number` (`0..1`) | Sampling rate for cron check-in events. |
| `events` | `number` (`0..1`) | Sampling rate for custom business lifecycle events. |
| `requests` | `number` (`0..1`) | Sampling rate for HTTP request tracking events. |
| `profiles` | `number` (`0..1`) | Sampling rate for CPU profiling sessions. |
| `messages` | `number` (`0..1`) | Sampling rate for message broker publish/consume spans (Kafka, RabbitMQ, SQS). |
| `routes` | `Record<string, number>` | Per-HTTP route sampling overrides (e.g. `{"/health": 0.001, "/checkout": 1.0}`). |

---

## 9. Transport Pipeline (`config.transport`)

The high-performance network transport engine managing concurrency, batching, backpressure, and isolated route pipelines.

```json
"transport": {
  "keepAlive": true,
  "connections": {
    "acquireTimeoutMs": 5000,
    "maxTotalConnections": 100
  },
  "queue": {
    "maxSize": 100000,
    "criticalReserve": 10000,
    "overflowStrategy": "drop_oldest"
  },
  "retry": {
    "enabled": true,
    "backoff": "exponential",
    "maxRetries": 3,
    "baseDelayMs": 500
  },
  "routes": { ... }
}
```

### Connection Management (`transport.connections` & `keepAlive`)
| Field | Type | Description in SDK |
| :--- | :--- | :--- |
| `keepAlive` | `boolean` | Enables HTTP Keep-Alive connection pooling across telemetry dispatches, reusing sockets and avoiding TLS handshake latency. |
| `acquireTimeoutMs` | `number` (ms) | Maximum time allowed to acquire an idle connection socket before failing (`5000` = 5s). |
| `maxTotalConnections`| `number` | Maximum global pool of concurrent HTTP connections across all routes (`100`). |

### Queue & Overflow Strategy (`transport.queue`)
| Field | Type | Description in SDK |
| :--- | :--- | :--- |
| `maxSize` | `number` | Aggregate buffer limit across in-flight transport batches (`100000`). |
| `criticalReserve` | `number` | Buffer slots reserved exclusively for critical errors, ensuring crash reports are not dropped when high-volume spans fill the queue (`10000`). |
| `overflowStrategy` | `string` | Behavior when queue fills: `"drop_oldest"` (discards oldest normal events to keep newest context) or `"drop_newest"`. |

### Retry Strategy (`transport.retry`)
| Field | Type | Description in SDK |
| :--- | :--- | :--- |
| `enabled` | `boolean` | Enables automatic retries on transient network errors (socket timeouts, 502/503/504). |
| `backoff` | `string` | Backoff curve (`"exponential"` with randomized full-jitter). |
| `maxRetries` | `number` | Maximum retry attempts before an event batch is shed (`3`). |
| `baseDelayMs` | `number` (ms) | Initial retry backoff interval (`500` ms). |

---

### Route-Specific Pipelines (`transport.routes`)

Each telemetry event type has its own dedicated, isolated pipeline to prevent span or log storms from starving error delivery.

```json
"routes": {
  "logs":     { "url": ".../api/v1/logs",     "priority": "normal",   "batchSize": 200,  "timeoutMs": 5000,  "flushIntervalMs": 10000 },
  "crons":    { "url": ".../api/v1/checkins", "priority": "high",     "batchSize": 1,    "timeoutMs": 5000,  "flushIntervalMs": 0 },
  "spans":    { "url": ".../api/v1/spans",    "priority": "normal",   "batchSize": 500,  "timeoutMs": 5000,  "flushIntervalMs": 5000 },
  "errors":   { "url": ".../api/v1/errors",   "priority": "critical", "batchSize": 100,  "timeoutMs": 5000,  "flushIntervalMs": 1000 },
  "events":   { "url": ".../api/v1/events",   "priority": "high",     "batchSize": 100,  "timeoutMs": 5000,  "flushIntervalMs": 2000 },
  "traces":   { "url": ".../api/v1/traces",   "priority": "high",     "batchSize": 500,  "timeoutMs": 5000,  "flushIntervalMs": 5000 },
  "metrics":  { "url": ".../api/v1/metrics",  "priority": "normal",   "batchSize": 1000, "timeoutMs": 5000,  "flushIntervalMs": 10000 },
  "profiles": { "url": ".../api/v1/profiles", "priority": "low",      "batchSize": 5,    "timeoutMs": 15000, "flushIntervalMs": 30000 },
  "requests": { "url": ".../api/v1/requests", "priority": "high",     "batchSize": 500,  "timeoutMs": 5000,  "flushIntervalMs": 5000 }
}
```

| Route Parameter | Type | Description |
| :--- | :--- | :--- |
| `url` | `string` | The HTTP ingestion endpoint dedicated to this specific event type. |
| `priority` | `string` | Internal queue scheduling priority: `"critical"`, `"high"`, `"normal"`, or `"low"`. Critical routes (like `errors`) are dispatched ahead of normal routes. |
| `batchSize` | `number` | Number of events accumulated before an automatic HTTP dispatch is triggered. Notice `crons` has `batchSize: 1` and `flushIntervalMs: 0` for instant transmission. |
| `timeoutMs` | `number` (ms) | HTTP request deadline for sending this route's payload. |
| `flushIntervalMs` | `number` (ms) | Maximum duration an incomplete batch sits in memory before an automatic flush is triggered. |

---

## 10. Account Entitlements (`config.entitlements`)

Server-enforced subscription tier gating. Even if a feature is locally requested or enabled in `features`, the SDK's `EntitlementGate` checks these flags first.

```json
"entitlements": {
  "crons": true,
  "errors": true,
  "logging": true,
  "metrics": true,
  "tracing": true,
  "profiling": true,
  "customSpans": true,
  "customMetrics": true,
  "requestCapture": true
}
```

| Field | Type | Description in SDK |
| :--- | :--- | :--- |
| `crons` | `boolean` | Allows cron heartbeat ingestion on the customer plan. |
| `errors` | `boolean` | Allows error and exception tracking. |
| `logging` | `boolean` | Allows application log streaming. |
| `metrics` | `boolean` | Allows automated runtime metrics. |
| `tracing` | `boolean` | Allows OpenTelemetry distributed tracing. |
| `profiling` | `boolean` | Allows CPU and heap profiler snapshot streaming. |
| `customSpans` | `boolean` | Allows manual spans created via `startSpan()` or `tracer.startActiveSpan()`. |
| `customMetrics` | `boolean` | Allows developer-defined counters, gauges, and histograms. |
| `requestCapture` | `boolean` | Allows HTTP server transaction lifecycle capture. |

---

## 11. Remote Killswitches (`config.killswitches`)

Highest-priority circuit breakers used for emergency mitigation during incident response.

```json
"killswitches": {
  "disableSDK": false,
  "disableLogs": false,
  "disableErrors": false,
  "disableMetrics": false,
  "disableTracing": false,
  "disableProfiling": false,
  "disableTransport": false
}
```

| Field | Type | Description in SDK |
| :--- | :--- | :--- |
| `disableSDK` | `boolean` | **Master emergency switch**. When `true`, immediately shuts down all SDK tracing, unregisters hooks, clears all memory queues, and renders all SDK calls no-ops. |
| `disableLogs` | `boolean` | Immediately ceases log capture without affecting traces or errors. |
| `disableErrors` | `boolean` | Immediately stops error handlers from capturing or dispatching exceptions. |
| `disableMetrics` | `boolean` | Stops metric collection and timer pollers. |
| `disableTracing` | `boolean` | Disables OpenTelemetry span recording. |
| `disableProfiling` | `boolean` | Halts any active V8 CPU profilers immediately. |
| `disableTransport` | `boolean` | Disables all outbound HTTP telemetry transmission while continuing local execution. |

---

## 12. Auto-Instrumentation Master Toggle (`config.instrumentation`)

```json
"instrumentation": true
```

| Type | Description in SDK |
| :--- | :--- |
| `boolean` | When set to `true`, enables auto-instrumentation for all 34 supported frameworks and libraries (Express, Fastify, HTTP, Prisma, MongoDB, PostgreSQL, MySQL, Redis, BullMQ, Kafka, etc.) using safe defaults. When `false`, auto-instrumentation is disabled. |
| `object` | Can also be provided as a granular configuration object (e.g. `{"http": true, "pg": { "captureQueries": true }}`) to customize or disable specific third-party libraries. |

