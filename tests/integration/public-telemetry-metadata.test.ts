import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import { gunzipSync } from 'node:zlib'

import {
  captureCronCheckIn,
  captureException,
  captureEvent,
  captureLog,
  captureMessage,
  captureMetric,
  captureRequest,
  flushTracer,
  incrementCounter,
  init,
  shutdown,
  startSpan,
} from '../../src/index.js'
import { SDK_NAME, SDK_VERSION } from '../../src/constants/version.js'
import { MIN_COMPRESSION_BYTES } from '../../src/utils/compression.js'
import { TEST_REMOTE_CONFIG as BAKED_IN_REMOTE_CONFIG } from '../fixtures/remote-config.js'

interface SerializedEvent {
  type: string
  metadata?: Record<string, unknown>
  [key: string]: unknown
}

interface ReceivedRequest {
  path: string
  contentEncoding: string | undefined
  decodedBytes: number
  body: unknown
}

interface MockBackend {
  url: string
  requests: ReceivedRequest[]
  close(): Promise<void>
}

const ROUTE_PATHS = {
  errors: '/api/v1/errors',
  events: '/api/v1/events',
  traces: '/api/v1/traces',
  spans: '/api/v1/spans',
  requests: '/api/v1/requests',
  metrics: '/api/v1/metrics',
  logs: '/api/v1/logs',
  crons: '/api/v1/checkins',
} as const

async function startMockBackend(): Promise<MockBackend> {
  const requests: ReceivedRequest[] = []
  let origin = ''

  const server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', chunk => chunks.push(Buffer.from(chunk)))
    req.on('end', () => {
      const raw = Buffer.concat(chunks)
      const encoding = req.headers['content-encoding']
      const decoded = encoding === 'gzip' ? gunzipSync(raw).toString('utf8') : raw.toString('utf8')
      const body: unknown = decoded ? JSON.parse(decoded) : null
      const path = req.url ?? ''
      requests.push({ path, contentEncoding: encoding, decodedBytes: Buffer.byteLength(decoded, 'utf8'), body })

      res.writeHead(200, { 'content-type': 'application/json' })
      if (path.includes('init')) {
        res.end(JSON.stringify({
          success: true,
          projectId: 'integration-project',
          environment: 'integration',
          release: 'remote-release',
          config: {
            ...BAKED_IN_REMOTE_CONFIG,
            sdk: { projectId: 'integration-project', service: 'public-telemetry-test', environment: 'integration', release: 'remote-release' },
            features: {
              ...BAKED_IN_REMOTE_CONFIG.features,
              tracing: true,
              requestCapture: true,
              errors: true,
              metrics: true,
              logging: true,
              crons: true,
            },
            sampling: {
              ...BAKED_IN_REMOTE_CONFIG.sampling,
              traces: 1,
              spans: 1,
              requests: 1,
              errors: 1,
              messages: 1,
              events: 1,
              logs: 1,
              crons: 1,
              metrics: 1,
            },
            killswitches: { ...BAKED_IN_REMOTE_CONFIG.killswitches, disableTransport: false },
            transport: {
              ...BAKED_IN_REMOTE_CONFIG.transport,
              retry: { ...BAKED_IN_REMOTE_CONFIG.transport.retry, enabled: false, maxRetries: 0 },
              routes: Object.fromEntries(
                Object.entries(BAKED_IN_REMOTE_CONFIG.transport.routes).map(([name, route]) => [
                  name,
                  {
                    ...route,
                    url: `${origin}${ROUTE_PATHS[name as keyof typeof ROUTE_PATHS]}`,
                    batchSize: name === 'crons' ? 1 : 50,
                    flushIntervalMs: 100,
                    timeoutMs: 2_000,
                  },
                ]),
              ),
            },
            meta: { generatedAt: new Date().toISOString(), generatedBy: 'public-telemetry-init-test' },
            entitlements: {
              ...BAKED_IN_REMOTE_CONFIG.entitlements,
              customSpans: true,
              customMetrics: true,
              logging: true,
              crons: true,
              errors: true,
              tracing: true,
              metrics: true,
              requestCapture: true,
            },
          },
        }))
        return
      }

      if (path.includes('sdk-config')) {
        const routes = Object.fromEntries(
          Object.entries(BAKED_IN_REMOTE_CONFIG.transport.routes).map(([name, route]) => [
            name,
            {
              ...route,
              url: `${origin}${ROUTE_PATHS[name as keyof typeof ROUTE_PATHS]}`,
              batchSize: name === 'crons' ? 1 : 50,
              flushIntervalMs: 100,
              timeoutMs: 2_000,
            },
          ]),
        )
        res.end(JSON.stringify({
          ...BAKED_IN_REMOTE_CONFIG,
          sdk: { projectId: 'integration-project', service: 'public-telemetry-test', environment: 'integration', release: 'remote-release' },
          features: {
            ...BAKED_IN_REMOTE_CONFIG.features,
            tracing: true,
            requestCapture: true,
            errors: true,
            metrics: true,
            logging: true,
            crons: true,
          },
          sampling: {
            ...BAKED_IN_REMOTE_CONFIG.sampling,
            traces: 1,
            spans: 1,
            requests: 1,
            errors: 1,
            metrics: 1,
          },
          killswitches: {
            ...BAKED_IN_REMOTE_CONFIG.killswitches,
            disableTransport: false,
          },
          transport: {
            ...BAKED_IN_REMOTE_CONFIG.transport,
            retry: { ...BAKED_IN_REMOTE_CONFIG.transport.retry, enabled: false, maxRetries: 0 },
            routes,
          },
          meta: {
            generatedAt: new Date().toISOString(),
            generatedBy: 'public-telemetry-integration-test',
            configHash: 'public-telemetry-integration-test',
          },
        }))
        return
      }

      res.end(JSON.stringify({ ok: true }))
    })
  })

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  origin = `http://127.0.0.1:${address.port}`
  process.env.SDK_BASE_URL = origin

  return {
    url: origin,
    requests,
    async close() {
      delete process.env.SDK_BASE_URL
      closeServerConnections(server)
      await new Promise<void>(resolve => server.close(() => resolve()))
    },
  }
}

function closeServerConnections(server: Server): void {
  server.closeIdleConnections()
  server.closeAllConnections()
}

function fnv1a32(input: string): number {
  let hash = 0x811c9dc5
  for (let index = 0; index < input.length; index++) {
    hash ^= input.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

function deterministicProfileId(): string {
  for (let index = 0; index < 10_000; index++) {
    const candidate = `integration-profile-${index}`
    if (fnv1a32(candidate) / 0x100000000 < 0.02) return candidate
  }
  throw new Error('Unable to find a deterministic profile ID')
}

function telemetryRequests(requests: ReceivedRequest[]): ReceivedRequest[] {
  return requests.filter(request => Object.values(ROUTE_PATHS).includes(request.path as never))
}

function eventsFrom(request: ReceivedRequest): SerializedEvent[] {
  assert.ok(request.body && typeof request.body === 'object')
  const events = (request.body as { events?: unknown }).events
  assert.ok(Array.isArray(events), `${request.path} should receive an events envelope`)
  return events as SerializedEvent[]
}

test('public telemetry adapters serialize authoritative application and SDK metadata', { timeout: 30_000 }, async () => {
  const backend = await startMockBackend()
  let initialized = false
  const initialize = () => init({
    apiKey: 'integration-api-key',
    applicationName: 'integration-app-override',
    applicationVersion: '9.8.7-test',
    debug: false,
  })

  try {
    await initialize()
    initialized = true

    captureException(new Error('integration error'), 'error')
    captureMessage('integration message', 'info', { adapter: 'captureMessage' })

    // captureEvent has no separate custom discriminator/route. A custom event
    // therefore uses a supported wire type and carries custom data in context.
    const customReceipt = captureEvent({
      type: 'message',
      message: 'integration custom event',
      severity: 'info',
      timestamp: Date.now(),
      context: { customEventName: 'checkout.completed' },
    })
    assert.equal(customReceipt.accepted, true)
    assert.equal(await customReceipt.processed, true)

    captureRequest({
      type: 'request',
      requestId: 'integration-request',
      url: '/integration',
      method: 'POST',
      statusCode: 201,
      latency: 12,
      timestamp: Date.now(),
    })
    captureMetric('integration.direct.gauge', 42, 'gauge', { tags: { source: 'captureMetric' } })
    incrementCounter('integration.helper.counter', 3, { source: 'incrementCounter' })
    // Registry metrics flush on their own interval. Use the canonical public
    // event API for a deterministic metric wire event in this bounded test.
    const metricReceipt = captureEvent({
      type: 'metric',
      metricName: 'integration.wire.metric',
      metricType: 'gauge',
      value: 42,
      timestamp: Date.now(),
    })
    assert.equal(metricReceipt.accepted, true)
    assert.equal(await metricReceipt.processed, true)
    captureLog('info', 'integration log', { adapter: 'captureLog' })
    captureCronCheckIn('integration-cron', 'ok', { duration: 7, environment: 'integration' })

    const span = startSpan('integration-manual-span', { attributes: { adapter: 'startSpan' } })
    span.setStatus('ok')
    span.end()
    await flushTracer()

    const shutdownResult = await shutdown(10_000)
    initialized = false
    assert.equal(shutdownResult.timedOut, false)

    const received = telemetryRequests(backend.requests)
    assert.ok(received.length > 0, 'mock backend should receive telemetry')
    for (const request of received) {
      if (request.path === '/api/v1/checkins') {
        assert.equal(request.contentEncoding, undefined, `${request.path} compression should be disabled`)
      } else if (request.decodedBytes >= MIN_COMPRESSION_BYTES) {
        assert.equal(request.contentEncoding, 'gzip', `${request.path} compression should follow remote config when uncompressed payload (${request.decodedBytes}B) >= ${MIN_COMPRESSION_BYTES} bytes`)
      } else {
        // After wire compaction, single-event batches below MIN_COMPRESSION_BYTES skip gzip.
        assert.equal(request.contentEncoding, undefined, `${request.path} small payload (${request.decodedBytes}B uncompressed) skips gzip`)
      }
    }

    const routedEvents = received.flatMap(request =>
      eventsFrom(request).map(event => ({
        path: request.path,
        resource: (request.body as { resource?: Record<string, unknown> }).resource ?? {},
        event,
      })),
    )
    assert.ok(routedEvents.length > 0)

    const expectedMetadata = {
      applicationName: 'integration-app-override',
      applicationVersion: '9.8.7-test',
      sdkName: SDK_NAME,
      sdkVersion: SDK_VERSION,
      projectId: 'integration-project',
    }
    for (const { path, resource, event } of routedEvents) {
      if (event.metadata) {
        for (const [field, expected] of Object.entries(expectedMetadata)) {
          assert.equal(event.metadata[field], expected, `${event.type} metadata.${field}`)
        }
      } else {
        // Compacted wire events carry shared identity losslessly in the envelope resource.
        assert.equal(resource['service.name'], 'public-telemetry-test', `${event.type} on ${path} resource.service.name`)
        assert.equal(resource['application.name'], 'integration-app-override', `${event.type} on ${path} resource.application.name`)
        assert.equal(resource['application.version'], '9.8.7-test', `${event.type} on ${path} resource.application.version`)
        assert.equal(resource['telemetry.sdk.name'], SDK_NAME, `${event.type} on ${path} resource.telemetry.sdk.name`)
        assert.equal(resource['telemetry.sdk.version'], SDK_VERSION, `${event.type} on ${path} resource.telemetry.sdk.version`)
      }
    }

    const expectedRoutes: Record<string, string> = {
      error: '/api/v1/errors',
      message: '/api/v1/events',
      request: '/api/v1/requests',
      metric: '/api/v1/metrics',
      log: '/api/v1/logs',
      cron_checkin: '/api/v1/checkins',
      span: '/api/v1/spans',
      trace: '/api/v1/traces',
    }
    for (const [type, path] of Object.entries(expectedRoutes)) {
      assert.ok(
        routedEvents.some(receivedEvent => receivedEvent.event.type === type && receivedEvent.path === path),
        `expected ${type} on ${path}`,
      )
    }

    const metricNames = routedEvents
      .filter(({ event }) => event.type === 'metric')
      .map(({ event }) => event.metricName)
    assert.ok(metricNames.includes('integration.wire.metric'))
    assert.ok(metricNames.includes('integration.direct.gauge'), 'captureMetric aggregate should flush during shutdown')
    assert.ok(metricNames.includes('integration.helper.counter'), 'incrementCounter aggregate should flush during shutdown')
    assert.equal(received.some(request => request.path === '/api/v1/events'), true)
  } finally {
    if (initialized) await shutdown(10_000)
    await backend.close()
  }
})
