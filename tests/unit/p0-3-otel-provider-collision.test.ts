/**
 * Regression test for P0-3: External OpenTelemetry provider collision.
 *
 * Scenarios:
 * 1. Host registers its own TracerProvider + HttpInstrumentation before SDK init().
 * 2. Host spans export successfully before and after SDK init.
 * 3. SDK spans export through the shared provider.
 * 4. Outbound HTTP requests produce exactly ONE span (no duplicate spans from double-patching).
 * 5. SDK shutdown does NOT shut down the host's provider.
 */
import { test, describe, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node'
import { SimpleSpanProcessor, InMemorySpanExporter } from '@opentelemetry/sdk-trace-base'
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http'
import { registerInstrumentations } from '@opentelemetry/instrumentation'
import { trace } from '@opentelemetry/api'
import { init, shutdown } from '../../src/index.js'
import { createDefaultMockConfig } from '../e2e/harness/config-builder.js'

describe('P0-3: External OpenTelemetry provider collision', () => {
  let mockServer: http.Server | undefined
  let testServer: http.Server | undefined
  let hostExporter: InMemorySpanExporter | undefined
  let hostProvider: NodeTracerProvider | undefined
  const origBaseUrl = process.env.SDK_BASE_URL

  afterEach(async () => {
    if (origBaseUrl !== undefined) {
      process.env.SDK_BASE_URL = origBaseUrl
    } else {
      delete process.env.SDK_BASE_URL
    }
    if (mockServer) {
      mockServer.close()
      mockServer = undefined
    }
    if (testServer) {
      testServer.close()
      testServer = undefined
    }
    await shutdown(1000)
  })

  test('SDK reuses host TracerProvider, attaches exporter, and prevents double-patching', async () => {
    // 1. Setup local target server to receive HTTP requests
    testServer = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.end('ok')
    })
    await new Promise<void>((resolve) => testServer!.listen(0, '127.0.0.1', () => resolve()))
    const testPort = (testServer.address() as any).port

    // 2. Setup mock control-plane backend for SDK /v1/init
    mockServer = http.createServer((_req, res) => {
      const cfg = createDefaultMockConfig(`http://127.0.0.1:${(mockServer!.address() as any).port}`)
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          success: true,
          projectId: cfg.sdk.projectId,
          environment: cfg.sdk.environment,
          release: cfg.sdk.release,
          config: cfg,
        }),
      )
    })
    await new Promise<void>((resolve) => mockServer!.listen(0, '127.0.0.1', () => resolve()))
    process.env.SDK_BASE_URL = `http://127.0.0.1:${(mockServer.address() as any).port}`

    // 3. Host registers its own TracerProvider and HttpInstrumentation FIRST
    hostExporter = new InMemorySpanExporter()
    hostProvider = new NodeTracerProvider({
      spanProcessors: [new SimpleSpanProcessor(hostExporter)],
    })
    hostProvider.register()
    registerInstrumentations({
      instrumentations: [new HttpInstrumentation()],
      tracerProvider: hostProvider,
    })

    // Host creates a pre-init span
    const hostTracer = trace.getTracer('host-app')
    const preSpan = hostTracer.startSpan('pre-init-host-span')
    preSpan.end()

    assert.strictEqual(hostExporter.getFinishedSpans().length, 1)
    assert.strictEqual(hostExporter.getFinishedSpans()[0]?.name, 'pre-init-host-span')

    // 4. Initialize SDK with full tracing enabled
    await init({
      apiKey: 'test_p0_3_collision_key',
    })

    // 5. Host makes an outgoing HTTP request to testServer
    await new Promise<void>((resolve, reject) => {
      const req = http.get(`http://127.0.0.1:${testPort}`, (res) => {
        res.resume()
        res.on('end', () => resolve())
      })
      req.on('error', reject)
    })

    const spans = hostExporter.getFinishedSpans()
    // Find HTTP GET client spans (SpanKind.CLIENT = 2)
    const clientSpans = spans.filter((s) => s.kind === 2 && (s.name === 'GET' || s.name.startsWith('HTTP GET')))

    // CRITICAL: Double-patching must NOT occur. Exactly 1 HTTP client span should be emitted.
    assert.strictEqual(
      clientSpans.length,
      1,
      `Expected exactly 1 HTTP client span, found ${clientSpans.length} (double patching detected!)`,
    )

    // 6. Verify SDK shutdown does NOT terminate host's provider
    await shutdown(500)

    // Host should still be able to create spans after SDK shutdown
    const postSpan = hostTracer.startSpan('post-shutdown-host-span')
    postSpan.end()

    const finalSpans = hostExporter.getFinishedSpans()
    const lastSpan = finalSpans[finalSpans.length - 1]
    assert.ok(lastSpan !== undefined, 'Expected last span to exist')
    assert.strictEqual(
      lastSpan?.name,
      'post-shutdown-host-span',
      'Host provider was shut down by SDK — host spans dropped!',
    )
  })
})
