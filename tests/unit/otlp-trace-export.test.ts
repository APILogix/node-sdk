import assert from 'node:assert/strict'
import { once } from 'node:events'
import http from 'node:http'
import { it } from 'node:test'
import { gunzipSync } from 'node:zlib'
import { trace } from '@opentelemetry/api'
import { init, flush, shutdown, incrementCounter } from '../../src/index.js'
import { runtimeModules } from '../../src/core/runtime-modules.js'
import { getTraceAggregator } from '../../src/tracing/trace-aggregator.js'
import { SecurityScrubber } from '../../src/processors/security-scrubber.js'
import type { ConfigDiff } from '../../src/types/config.js'
import { TEST_REMOTE_CONFIG } from '../fixtures/remote-config.js'

it('exports sanitized flat spans to a standard OTLP collector without retaining a trace tree', async () => {
  const config = structuredClone(TEST_REMOTE_CONFIG)
  Object.assign(config.features, { tracing: true, requestCapture: false, metrics: true, profiling: false })
  Object.assign(config.sampling, { traces: 1, spans: 0, metrics: 1 })
  const received: string[] = []
  const receivedMetrics: string[] = []
  let legacyTracePosts = 0
  let authorization: string | undefined
  const server = http.createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(Buffer.from(chunk))
    response.setHeader('Content-Type', 'application/json')
    if (request.url === '/v1/init') {
      response.end(JSON.stringify({ success: true, ...config.sdk, config }))
    } else if (request.url === '/v1/traces') {
      authorization = request.headers.authorization
      const bytes = Buffer.concat(chunks)
      received.push((request.headers['content-encoding'] === 'gzip' ? gunzipSync(bytes) : bytes).toString())
      response.end('{}')
    } else if (request.url === '/v1/metrics') {
      const bytes = Buffer.concat(chunks)
      receivedMetrics.push((request.headers['content-encoding'] === 'gzip' ? gunzipSync(bytes) : bytes).toString())
      response.end('{}')
    } else {
      if (request.url === '/api/v1/traces') legacyTracePosts++
      response.end('{"success":true}')
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  for (const [name, route] of Object.entries(config.transport.routes)) Object.assign(route, { url: `${origin}/api/v1/${name}` })
  const previous = process.env.LYNKTRACE_ENDPOINT
  process.env.LYNKTRACE_ENDPOINT = origin
  try {
    assert.ok(await init({ apiKey: 'otlp-test-key', offlineQueue: false, resourceDetection: { cloudMetadata: false },
      otlpTraces: { url: `${origin}/v1/traces`, headers: { authorization: 'Bearer collector-key' } },
      otlpMetrics: { url: `${origin}/v1/metrics` } }))
    assert.equal(runtimeModules.profiling, undefined)
    incrementCounter('checkout.count', 2, { token: 'private-metric-token', route: '/checkout' })
    const tracer = trace.getTracer('otlp-test')
    let parentId = '', childId = '', traceId = ''
    tracer.startActiveSpan('parent-operation', span => {
      parentId = span.spanContext().spanId
      traceId = span.spanContext().traceId
      span.setAttributes({ password: 'private-password', 'http.request.header.authorization': 'private-header',
        'url.full': 'https://example.test/path?token=private-query', 'url.query': 'token=private-query&ok=1',
        'http.target': '/api/users?token=private-target&page=2',
        'http.method': 'GET', 'db.system': 'postgresql', city: 'private-after-policy-change' })
      const child = tracer.startSpan('child-operation')
      childId = child.spanContext().spanId
      child.addEvent('child-event', { token: 'private-event-token' })
      child.end()
      span.end()
    })
    assert.equal(getTraceAggregator().pendingCount, 0)
    SecurityScrubber.getInstance()?.handleConfigChange({} as ConfigDiff, {
      ...config, privacy: { ...config.privacy, scrubbing: { ...config.privacy.scrubbing,
        fields: [...config.privacy.scrubbing.fields, 'city'] } },
    })
    await flush(8_000)
    assert.equal(legacyTracePosts, 0)
    assert.equal(authorization, 'Bearer collector-key')
    assert.ok(received.length > 0)
    const spans = received.flatMap(body => JSON.parse(body).resourceSpans)
      .flatMap(resource => resource.scopeSpans).flatMap(scope => scope.spans)
    assert.equal(spans.length, 2)
    const parent = spans.find(span => span.name === 'parent-operation')
    const child = spans.find(span => span.name === 'child-operation')
    assert.equal(parent.spanId, parentId)
    assert.equal(child.spanId, childId)
    assert.equal(child.parentSpanId, parentId)
    assert.equal(child.traceId, traceId)
    assert.ok(parent.attributes.some((attribute: { key: string }) => attribute.key === 'http.request.method'))
    assert.ok(parent.attributes.some((attribute: { key: string }) => attribute.key === 'db.system.name'))
    assert.ok(!received.join('').includes('private-'))
    const metricsBody = receivedMetrics.join('')
    assert.match(metricsBody, /resourceMetrics/)
    assert.match(metricsBody, /checkout\.count/)
    assert.ok(!metricsBody.includes('private-metric-token'))
  } finally {
    await shutdown()
    if (previous === undefined) delete process.env.LYNKTRACE_ENDPOINT
    else process.env.LYNKTRACE_ENDPOINT = previous
    server.closeAllConnections()
    server.close()
  }
})

it('preserves relative and protocol-relative URL shapes when scrubbing query parameters', async () => {
  const config = structuredClone(TEST_REMOTE_CONFIG)
  Object.assign(config.features, { tracing: true, requestCapture: false, metrics: false })
  Object.assign(config.sampling, { traces: 1, spans: 0 })
  Object.assign(config.privacy.capture, { query: true })
  const received: string[] = []
  const server = http.createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(Buffer.from(chunk))
    response.setHeader('Content-Type', 'application/json')
    if (request.url === '/v1/init') {
      response.end(JSON.stringify({ success: true, ...config.sdk, config }))
    } else if (request.url === '/v1/traces') {
      const bytes = Buffer.concat(chunks)
      received.push((request.headers['content-encoding'] === 'gzip' ? gunzipSync(bytes) : bytes).toString())
      response.end('{}')
    } else {
      response.end('{"success":true}')
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  for (const [name, route] of Object.entries(config.transport.routes)) Object.assign(route, { url: `${origin}/api/v1/${name}` })
  const previous = process.env.LYNKTRACE_ENDPOINT
  process.env.LYNKTRACE_ENDPOINT = origin
  try {
    assert.ok(await init({ apiKey: 'otlp-url-test-key', offlineQueue: false, resourceDetection: { cloudMetadata: false },
      otlpTraces: { url: `${origin}/v1/traces` } }))
    const scrubber = SecurityScrubber.getInstance()!
    assert.equal(scrubber.scrubUrlString('/api/users?token=secret&ok=1#frag'), '/api/users?token=[Redacted]&ok=1#frag')
    assert.equal(scrubber.scrubUrlString('//example.test/api?token=secret#frag'), '//example.test/api?token=[Redacted]#frag')
    assert.equal(scrubber.scrubUrlString('?token=secret&ok=1'), '?token=[Redacted]&ok=1')
    assert.equal(scrubber.scrubUrlString('https://user:pass@example.test/a?token=secret'), 'https://[Redacted]:[Redacted]@example.test/a?token=[Redacted]')
    const scrubbedReq = scrubber.scrub({ type: 'request', url: '/orders?token=secret&page=2' } as never) as unknown as { url: string }
    assert.equal(scrubbedReq.url, '/orders?token=[Redacted]&page=2')

    const tracer = trace.getTracer('otlp-url-test')
    tracer.startActiveSpan('url-operation', span => {
      span.setAttributes({
        'url.full': 'https://example.test/path?token=private-full&ok=1',
        'url.query': 'token=private-query&ok=1',
        'http.query': '?token=private-http-query&ok=2',
        'http.target': '/api/users?token=private-target&page=2',
      })
      span.end()
    })
    await flush(8_000)
    const spans = received.flatMap(body => JSON.parse(body).resourceSpans)
      .flatMap(resource => resource.scopeSpans).flatMap(scope => scope.spans)
    const span = spans.find(entry => entry.name === 'url-operation')
    assert.ok(span)
    const attrMap = Object.fromEntries(span.attributes.map((a: { key: string; value: { stringValue?: string } }) => [a.key, a.value.stringValue]))
    assert.equal(attrMap['url.full'], 'https://example.test/path?token=[Redacted]&ok=1')
    assert.equal(attrMap['url.query'], 'token=[Redacted]&ok=1')
    assert.equal(attrMap['http.query'], '?token=[Redacted]&ok=2')
    assert.equal(attrMap['http.target'], '/api/users?token=[Redacted]&page=2')
    assert.equal(attrMap['url.path'], '/api/users?token=[Redacted]&page=2')
  } finally {
    await shutdown()
    if (previous === undefined) delete process.env.LYNKTRACE_ENDPOINT
    else process.env.LYNKTRACE_ENDPOINT = previous
    server.closeAllConnections()
    server.close()
  }
})
