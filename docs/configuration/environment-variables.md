# Environment Variables & Discovery

## 1. Pure In-Memory Configuration (Zero Disk I/O)

To avoid synchronous disk I/O during startup, the SDK does not load `.env` files. Configure endpoint overrides in the host process environment. The local development fallback is `http://localhost:8000`; production deployments should set a scoped endpoint override.

---

## 2. Environment Variables Reference

| Variable | Description | Default Fallback |
|---|---|---|
| **`PULSE_API_KEY`** | Pulse APM Project API Key. | None (Required) |
| **`LYNKTRACE_ENDPOINT`** | Control-plane and default ingestion base URL override. | `http://localhost:8000` |
| **`LYNKTRACE_API_URL`**, **`LYNKTRACE_BASE_URL`** | Aliases for `LYNKTRACE_ENDPOINT`. | - |
| **`PULSE_ENDPOINT`** | Pulse control-plane and default ingestion base URL override. | `http://localhost:8000` |
| **`PULSE_API_URL`**, **`PULSE_BASE_URL`** | Aliases for `PULSE_ENDPOINT`. | - |
| **`SDK_ENDPOINT`**, **`API_BASE_URL`** | Scoped aliases for the SDK endpoint. | - |
| **`SDK_BASE_URL`** | Compatibility alias for older SDK integrations. | - |
| **`BACKEND_URL`** | Ignored to avoid inheriting a host application's unrelated backend URL. | - |
| **`PULSE_ENV`** | Environment name (`production`, `staging`, `dev`). | Reads `NODE_ENV` or `'development'` |
| **`NODE_ENV`** | Node.js standard environment identifier. | `'development'` |
| **`PULSE_RELEASE`** | Application deployment version or Git commit SHA. | Auto-detected from Git/package.json |
| **`PULSE_SERVICE_NAME`**| Logical name for the application service. | `package.json#name` |
| **`PULSE_DEBUG`** | Set to `'true'` or `'1'` to enable verbose debug logging. | `false` |
| **`PULSE_LOG_LEVEL`** | Minimum log level (`debug`, `info`, `warn`, `error`). | `'warn'` |

Endpoint overrides are base URLs. A trailing `/api` is normalized away. The SDK uses `/v1/init` and `/v1/sdk-config` for configuration, and `/api/v1/*` for telemetry ingestion.

---

## 3. Special Testing Variables

### `PULSE_TEST_RECOVERY_DELAY_MS`
- **Purpose:** Accelerates the background recovery worker delay during automated unit/integration tests.
- **Production Guard:** **Strictly ignored** when `NODE_ENV=production` or `PULSE_ENV=production`. In production, the SDK always enforces the safe 1,000ms base delay.
- **Clamping:** In non-production environments, values are clamped between `10ms` and `60,000ms`.
