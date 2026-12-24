import assert from 'node:assert/strict'
import http from 'node:http'
import { once } from 'node:events'
import { createRequire } from 'node:module'
import { it } from 'node:test'
import { TEST_REMOTE_CONFIG } from '../fixtures/remote-config.js'

it('keeps profiling, source-map, and source-context modules unloaded during default full init', async () => {
  const config = structuredClone(TEST_REMOTE_CONFIG)
  Object.assign(config.features, { tracing: true, requestCapture: false, errors: true, metrics: false, profiling: false })
  Object.assign(config.sampling, { traces: 0.1, errors: 1, spans: 0 })
  const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json')
    if (req.url === '/v1/init') res.end(JSON.stringify({ success: true, ...config.sdk, config }))
    else res.end('{"success":true}')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  for (const [name, route] of Object.entries(config.transport.routes)) Object.assign(route, { url: `${origin}/api/v1/${name}` })
  const prev = process.env.LYNKTRACE_ENDPOINT
  process.env.LYNKTRACE_ENDPOINT = origin
  const req = createRequire(import.meta.url)
  try {
    const sdk = await import('../../src/index.js')
    assert.ok(await sdk.init({ apiKey: 'optional-subpath-check', offlineQueue: false, resourceDetection: { cloudMetadata: false } }))
    await sdk.shutdown()
    const loaded = Object.keys(req.cache)
    const heavyOptional = loaded.filter(k =>
      /profiling-subsystem|source-map-resolver|source-context|source-map-js/.test(k)
    )
    assert.deepEqual(heavyOptional, [])
  } finally {
    if (prev === undefined) delete process.env.LYNKTRACE_ENDPOINT
    else process.env.LYNKTRACE_ENDPOINT = prev
    server.closeAllConnections()
    server.close()
  }
})

it('exposes profiling and source-maps optional subpath entry points cleanly in ESM and CJS', async () => {
  const profiling = await import('../../src/profiling.js')
  assert.equal(typeof profiling.ProfilingSubsystem, 'function')
  assert.equal(typeof profiling.startProfile, 'function')
  assert.equal(typeof profiling.stopProfile, 'function')
  assert.equal(typeof profiling.startHeapProfile, 'function')
  assert.equal(typeof profiling.stopHeapProfile, 'function')

  const sourceMaps = await import('../../src/source-maps.js')
  assert.equal(typeof sourceMaps.sourceMapResolver, 'object')
  assert.equal(typeof sourceMaps.SourceMapResolver, 'function')
  assert.equal(typeof sourceMaps.attachSourceContext, 'function')
  assert.equal(typeof sourceMaps.resetSourceContextCache, 'function')
})
