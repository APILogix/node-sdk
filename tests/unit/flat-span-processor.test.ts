import assert from 'node:assert/strict'
import http from 'node:http'
import { once } from 'node:events'
import { it } from 'node:test'
import { gunzipSync } from 'node:zlib'
import { init, withSpan, flush, shutdown } from '../../src/index.js'
import { drainPendingEventProcessing } from '../../src/core/event-pipeline.js'
import { getTraceAggregator } from '../../src/tracing/trace-aggregator.js'
import { isLocalTailSamplingEnabled } from '../../src/tracing/tracer.js'
import { TEST_REMOTE_CONFIG } from '../fixtures/remote-config.js'

it('bypasses TraceAggregator and exports flat sampled spans when tailSampling is false', async () => {
  const config = structuredClone(TEST_REMOTE_CONFIG)
  Object.assign(config.features, { tracing: true, requestCapture: true })
  Object.assign(config.sampling, { traces: 1, requests: 0, spans: 0, routes: { '/api/v1/spans': { traces: 0 } } })
  Object.assign(config.limits, { maxMemoryMb: 1024 })

  const spanEvents: Array<Record<string, unknown>> = []
  const traceEvents: Array<Record<string, unknown>> = []
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(Buffer.from(chunk))
    res.setHeader('Content-Type', 'application/json')
    if (req.url === '/v1/init') {
      res.end(JSON.stringify({ success: true, ...config.sdk, config }))
      return
    }
    const raw = Buffer.concat(chunks)
    const body = JSON.parse((req.headers['content-encoding'] === 'gzip' ? gunzipSync(raw) : raw).toString())
    if (req.url === '/api/v1/spans') spanEvents.push(...(body.events ?? []))
    if (req.url === '/api/v1/traces') traceEvents.push(...(body.events ?? []))
    res.end('{"success":true}')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  for (const [name, route] of Object.entries(config.transport.routes)) {
    Object.assign(route, { url: `${origin}/api/v1/${name}`, flushIntervalMs: 100 })
  }
  const previous = process.env.LYNKTRACE_ENDPOINT
  process.env.LYNKTRACE_ENDPOINT = origin
  try {
    assert.ok(await init({
      apiKey: 'flat-span-test',
      offlineQueue: false,
      tailSampling: false,
      resourceDetection: { cloudMetadata: false },
    }))
    assert.equal(isLocalTailSamplingEnabled(), false)

    await withSpan('flat-root', { attributes: { 'http.method': 'GET', 'http.status_code': 200 } }, async () => {
      await withSpan('flat-child', { attributes: { 'db.system': 'postgresql' } }, async () => {})
    })
    assert.equal(getTraceAggregator().pendingCount, 0, 'TraceAggregator must not buffer spans when tailSampling is false')

    await drainPendingEventProcessing()
    await flush(8000)
    assert.equal(traceEvents.length, 0, 'No client-assembled trace documents should be emitted when tailSampling is false')
    assert.equal(spanEvents.length, 2, 'Sampled flat root + child spans must export to /api/v1/spans')
    const rootAttrs = spanEvents.find(s => s.name === 'flat-root')?.attributes as Record<string, unknown>
    assert.equal(rootAttrs['http.request.method'], 'GET')
    assert.equal(rootAttrs['http.response.status_code'], 200)
  } finally {
    await shutdown()
    if (previous === undefined) delete process.env.LYNKTRACE_ENDPOINT
    else process.env.LYNKTRACE_ENDPOINT = previous
    server.closeAllConnections()
    server.close()
  }
})
