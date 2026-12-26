import { before, after, afterEach, it } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { gunzipSync } from 'node:zlib'
import { init, shutdown, flush, captureMessage, captureLog, captureException, captureMetric, withSpan, getResourceContext } from '../../src/index.js'
import { flushTracer } from '../../src/tracing/tracer.js'
import { TEST_REMOTE_CONFIG } from '../fixtures/remote-config.js'
import { SerializationPool } from '../../src/transport/serialization-pool.js'
import { DEFAULT_PRIVACY } from '../../src/constants/defaults.js'

const originalEnv = { ...process.env }
const apiKey = 'resource-private-auth-key'
let server: http.Server
let baseUrl = ''
const batches: any[] = []
function config(): any {
  return { ...TEST_REMOTE_CONFIG,
    sdk: { ...TEST_REMOTE_CONFIG.sdk, projectId: 'backend-project', environment: 'backend-stage', service: 'backend-service' },
    features: { ...TEST_REMOTE_CONFIG.features, tracing: true, errors: true, metrics: true, logging: true, requestCapture: true },
    sampling: { ...TEST_REMOTE_CONFIG.sampling, errors: 1, traces: 1, spans: 1, logs: 1, metrics: 1, messages: 1, events: 1, requests: 1 },
    transport: { ...TEST_REMOTE_CONFIG.transport, routes: Object.fromEntries(Object.entries(TEST_REMOTE_CONFIG.transport.routes)
      .map(([name, route]) => [name, { ...route, url: `${baseUrl}/v1/${name}`, batchSize: 50, flushIntervalMs: 10_000 }])) },
  }
}
before(async () => {
  server = http.createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', chunk => chunks.push(Buffer.from(chunk)))
    request.on('end', () => {
      response.setHeader('content-type', 'application/json')
      if (request.url === '/v1/init') response.end(JSON.stringify({ success: true, ...config().sdk, config: config() }))
      else {
        const buffer = Buffer.concat(chunks)
        const json = request.headers['content-encoding'] === 'gzip' ? gunzipSync(buffer).toString('utf8') : buffer.toString('utf8')
        batches.push(JSON.parse(json))
        response.end('{"ok":true}')
      }
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`
})
afterEach(async () => { await shutdown(5000); await SerializationPool.reset(); batches.length = 0; process.env = { ...originalEnv } })
after(async () => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())) })
async function start(options: any = {}): Promise<void> {
  process.env.SDK_BASE_URL = baseUrl
  assert.ok(await init({ apiKey, handleSignals: false, offlineQueue: false, initTimeoutMs: 15_000,
    resourceDetection: { cloudMetadata: false }, ...options }))
}
const events = () => batches.flatMap(batch => batch.events)

it('all signals carry one safe deployment snapshot, including environment, region, host and OTel service name', async () => {
  process.env.NODE_ENV = 'prod'
  process.env.LYNKTRACE_REGION = 'asia-south1'
  process.env.LYNKTRACE_SERVER_NAME = 'api-prod-1'
  process.env.OTEL_SERVICE_NAME = 'checkout'
  process.env.OTEL_RESOURCE_ATTRIBUTES = 'service.namespace=payments,team=core,api_key=env-resource-secret,process.command_line=private-command'
  process.env.AWS_SECRET_ACCESS_KEY = 'never-copy-whole-env'
  await start()
  const snapshot = getResourceContext()
  assert.ok(Object.isFrozen(snapshot))
  assert.equal(snapshot['cloud.region'], 'asia-south1')
  const changedRegion = `changed-mid-flight-${Date.now()}`
  process.env.LYNKTRACE_REGION = changedRegion
  captureMessage('context-message')
  captureLog('info', 'context-log')
  captureException(new Error('context-error'))
  captureMetric('context.counter', 1, 'counter')
  await withSpan('context-root', async () => {})
  await flushTracer()
  await flush(5000)
  assert.equal(getResourceContext()['cloud.region'], 'asia-south1')
  for (const type of ['message', 'log', 'error', 'metric']) assert.ok(events().some(event => event.type === type), type)
  assert.ok(events().some(event => event.type === 'span' || event.type === 'trace'))
  for (const batch of batches) {
    assert.equal(batch.resource['deployment.environment.name'], 'prod')
    assert.equal(batch.resource['cloud.region'], 'asia-south1')
    assert.equal(batch.resource['host.name'], 'api-prod-1')
    assert.equal(batch.resource['service.name'], 'checkout')
    assert.equal(batch.resource['service.namespace'], 'payments')
    for (const event of batch.events) {
      if (event.metadata !== undefined) {
        assert.equal(event.metadata.projectId, 'backend-project')
        assert.equal(event.metadata.environment, 'prod')
        assert.equal(event.metadata.region, 'asia-south1')
        assert.equal(event.metadata.serverName, 'api-prod-1')
        assert.equal(event.metadata.serviceName, 'checkout')
      }
    }
  }
  const json = JSON.stringify(batches)
  for (const secret of ['never-copy-whole-env','env-resource-secret','private-command',apiKey,changedRegion]) assert.ok(!json.includes(secret), secret)
})

it('explicit context wins, is immutable until shutdown, and cannot change project/routing identity', async () => {
  process.env.NODE_ENV = 'prod'
  process.env.OTEL_RESOURCE_ATTRIBUTES = 'cloud.region=env-region,host.name=env-server'
  await start({ environment: 'staging', region: 'eu-west-2', serverName: 'api-explicit',
    resourceAttributes: { 'service.name': 'orders', 'cloud.region': 'lower', projectId: 'forged', 'telemetry.sdk.name': 'forged', innocent: apiKey } })
  captureMessage('first-direct')
  await flush()
  await assert.rejects(() => init({ apiKey, environment: 'changed' }), { code: 'SDK_ALREADY_INITIALIZED' })
  for (let i = 0; i < 12; i++) captureMessage(`worker-batch-${i}`)
  await flush()
  assert.ok(batches.some(batch => batch.events.length > 5))
  for (const batch of batches) {
    assert.equal(batch.resource['cloud.region'], 'eu-west-2')
    assert.equal(batch.resource['host.name'], 'api-explicit')
    assert.equal(batch.resource['deployment.environment.name'], 'staging')
    assert.equal(batch.resource['service.name'], 'orders')
    assert.equal(batch.resource['telemetry.sdk.name'], '@lynktrace/node')
  }
  assert.ok(!JSON.stringify(batches).includes('forged'))
  assert.ok(!JSON.stringify(batches).includes(apiKey))
  await shutdown()
  assert.deepEqual(getResourceContext(), {})
  process.env.OTEL_RESOURCE_ATTRIBUTES = 'cloud.region=after-reinit,host.name=new-server'
  await start()
  captureMessage('fresh')
  await flush()
  assert.equal(batches.at(-1).resource['cloud.region'], 'after-reinit')
  assert.equal(batches.at(-1).resource['host.name'], 'new-server')
})

it('worker and fallback serialization enforce privacy on resource-level attributes', async () => {
  SerializationPool.initialize(1)
  const pool = SerializationPool.getInstance()!
  const privacy = { ...DEFAULT_PRIVACY, scrubbing: { ...DEFAULT_PRIVACY.scrubbing, fields: [...DEFAULT_PRIVACY.scrubbing.fields, 'team'] } }
  const options: any = { events: [{ type: 'message', message: 'x'.repeat(100_000), timestamp: Date.now() }],
    route: 'events', compression: 'none', maxPayloadBytes: 1_000_000, privacyConfig: privacy,
    resource: { 'cloud.region': 'asia-south1', team: 'private-team', 'service.name': 'checkout', password: 'private-password',
      'process.command_line': 'private-command', owner: 'alice@example.com' } }
  const worker = await pool.serializeBatch(options)
  const fallback = await (pool as any).fallbackSerializeBatch(options)
  for (const result of [worker, fallback]) {
    const json = result.buffer.toString('utf8')
    assert.ok(!json.includes('private-password'))
    assert.ok(!json.includes('private-command'))
    assert.ok(!json.includes('private-team'))
    assert.ok(!json.includes('alice@example.com'))
    assert.equal(JSON.parse(json).resource['cloud.region'], 'asia-south1')
  }
})
