import assert from 'node:assert/strict'
import { once } from 'node:events'
import http from 'node:http'
import { it } from 'node:test'
import { gunzipSync } from 'node:zlib'
import { trace } from '@opentelemetry/api'
import { init, captureException, setGauge, incrementCounter, recordHistogram, flush, shutdown } from '../../src/light.js'
import { otelMetrics } from '../../src/metrics/otel-adapter.js'
import { TEST_REMOTE_CONFIG } from '../fixtures/remote-config.js'

it('light mode delivers error and metric signals without installing OTel providers', async () => {
  const received: Array<{ type: string; metricName?: string }> = []
  const config = structuredClone(TEST_REMOTE_CONFIG)
  Object.assign(config.features, { tracing: true, errors: true, metrics: true, profiling: true })
  Object.assign(config.sampling, { errors: 1, metrics: 1 })
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(Buffer.from(chunk))
    res.setHeader('Content-Type', 'application/json')
    if (req.url === '/v1/init') {
      res.end(JSON.stringify({ success: true, ...config.sdk, config }))
      return
    }
    const bytes = Buffer.concat(chunks)
    const body = JSON.parse((req.headers['content-encoding'] === 'gzip' ? gunzipSync(bytes) : bytes).toString())
    received.push(...(body.events ?? []))
    res.end('{"success":true}')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  for (const [name, route] of Object.entries(config.transport.routes)) Object.assign(route, { url: `${origin}/api/v1/${name}` })
  const previous = process.env.LYNKTRACE_ENDPOINT
  process.env.LYNKTRACE_ENDPOINT = origin
  try {
    assert.ok(await init({ apiKey: 'light-mode-test', resourceDetection: { cloudMetadata: false } }))
    assert.equal(trace.getTracer('light-mode-test').startSpan('test').isRecording(), false)
    assert.equal(otelMetrics.isInitialized(), false)
    captureException(new Error('light-mode-error'))
    setGauge('light.gauge', 5)
    incrementCounter('light.counter', 1)
    recordHistogram('light.histogram', 12)
    await flush(8_000)
    assert.ok(received.some(event => event.type === 'error'))
    for (const name of ['light.gauge', 'light.counter', 'light.histogram']) {
      assert.ok(received.some(event => event.type === 'metric' && event.metricName === name), name)
    }
  } finally {
    await shutdown()
    if (previous === undefined) delete process.env.LYNKTRACE_ENDPOINT
    else process.env.LYNKTRACE_ENDPOINT = previous
    server.closeAllConnections()
    server.close()
  }
})
