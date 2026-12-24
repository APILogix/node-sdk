import assert from 'node:assert/strict'
import { once } from 'node:events'
import http from 'node:http'
import { it } from 'node:test'
import { gunzipSync } from 'node:zlib'
import { init, captureLog, flush, shutdown } from '../../src/index.js'
import { SecurityScrubber } from '../../src/processors/security-scrubber.js'
import type { ConfigDiff } from '../../src/types/config.js'
import { TEST_REMOTE_CONFIG } from '../fixtures/remote-config.js'

it('exports sanitized structured logs to an OTLP HTTP collector without posting to legacy /api/v1/logs', async () => {
  const config = structuredClone(TEST_REMOTE_CONFIG)
  Object.assign(config.features, { tracing: false, requestCapture: false, metrics: false, errors: false, logging: true })
  Object.assign(config.sampling, { logs: 1 })
  const received: string[] = []
  let legacyLogPosts = 0
  let authorization: string | undefined
  const server = http.createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(Buffer.from(chunk))
    response.setHeader('Content-Type', 'application/json')
    if (request.url === '/v1/init') {
      response.end(JSON.stringify({ success: true, ...config.sdk, config }))
    } else if (request.url === '/v1/logs') {
      authorization = request.headers.authorization
      const bytes = Buffer.concat(chunks)
      received.push((request.headers['content-encoding'] === 'gzip' ? gunzipSync(bytes) : bytes).toString('utf8'))
      response.end('{}')
    } else {
      if (request.url === '/api/v1/logs') legacyLogPosts++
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
    assert.ok(await init({
      apiKey: 'otlp-logs-test-key',
      offlineQueue: false,
      resourceDetection: { cloudMetadata: false },
      otlpLogs: { url: `${origin}/v1/logs`, headers: { authorization: 'Bearer log-collector-key' } },
    }))
    captureLog('info', 'user login password=private-msg-pass', { password: 'private-arg-pass', city: 'private-after-rotation', safe: 'ok' })
    SecurityScrubber.getInstance()?.handleConfigChange({} as ConfigDiff, {
      ...config,
      privacy: {
        ...config.privacy,
        scrubbing: { ...config.privacy.scrubbing, fields: [...config.privacy.scrubbing.fields, 'city'] },
      },
    })
    await flush(8_000)
    assert.equal(legacyLogPosts, 0)
    assert.equal(authorization, 'Bearer log-collector-key')
    assert.ok(received.length > 0)
    const records = received.flatMap(body => JSON.parse(body).resourceLogs)
      .flatMap(resource => resource.scopeLogs).flatMap(scope => scope.logRecords)
    assert.equal(records.length, 1)
    assert.equal(records[0].severityText, 'info')
    assert.ok(!received.join('').includes('private-'))
  } finally {
    await shutdown()
    if (previous === undefined) delete process.env.LYNKTRACE_ENDPOINT
    else process.env.LYNKTRACE_ENDPOINT = previous
    server.closeAllConnections()
    server.close()
  }
})
