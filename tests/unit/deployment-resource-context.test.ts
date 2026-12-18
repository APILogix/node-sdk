import { afterEach, it } from 'node:test'
import assert from 'node:assert/strict'
import { diag, DiagLogLevel } from '@opentelemetry/api'
import { captureResourceOverrides, resolveResourceContext, sanitizeResourceAttributes, removeResourceAuthValue } from '../../src/utils/resource-context.js'
import { detectResources, detectResourcesAsync, detectOtelResource, resetResourceCache } from '../../src/utils/resource-detector.js'
import { sdkInitOptionsSchema } from '../../src/types/config.js'
import { TEST_REMOTE_CONFIG } from '../fixtures/remote-config.js'
import { SecurityScrubber } from '../../src/processors/security-scrubber.js'
import { client } from '../../src/core/client.js'

const environment = { ...process.env }
afterEach(() => { process.env = { ...environment }; resetResourceCache(); SecurityScrubber.reset() })

it('accepts bounded local context without accepting local authentication or transport policy', () => {
  assert.equal(sdkInitOptionsSchema.safeParse({ apiKey: 'key', environment: 'prod', region: 'asia-south1', serverName: 'api-1',
    resourceAttributes: { 'service.name': 'orders', team: 'payments' }, resourceDetection: { cloudMetadata: false } }).success, true)
  for (const options of [{ resourceDetection: { timeoutMs: 301 } }, { resourceAttributes: { nested: {} } }, { projectId: 'forged' },
    { resourceAttributes: Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`key${i}`, true])) }])
    assert.equal(sdkInitOptionsSchema.safeParse({ apiKey: 'key', ...options }).success, false)
})

it('explicit context wins and cannot forge SDK/project identity', () => {
  const local = captureResourceOverrides({ apiKey: 'key', environment: 'prod', region: 'explicit-region', serverName: 'api-1',
    resourceAttributes: { 'cloud.region': 'lower-priority', 'service.name': 'checkout', 'telemetry.sdk.name': 'forged', projectId: 'forged' } })
  const result = resolveResourceContext({ 'cloud.region': 'detected', 'telemetry.sdk.name': '@lynktrace/node',
    'deployment.environment.name': 'otel-stage', 'host.name': 'auto-host' }, local, TEST_REMOTE_CONFIG.sdk)
  assert.equal(result['cloud.region'], 'explicit-region')
  assert.equal(result['deployment.environment.name'], 'prod')
  assert.equal(result['host.name'], 'api-1')
  assert.equal(result['service.name'], 'checkout')
  assert.equal(result['telemetry.sdk.name'], '@lynktrace/node')
  assert.equal(result.projectId, undefined)
  assert.ok(Object.isFrozen(result))
})

it('context removes secrets/command lines/getters and applies privacy to scalar values', () => {
  let getterCalls = 0
  const input = { team: 'payments', 'deployment.environment.name': 'prod', api_key: 'opaque-private-key',
    'process.command_line': 'node app.js --password=private', 'process.env': 'dump',
    'cloud.auth.token': 'private', authorization: 'Bearer private', connection: 'postgres://user:private@db/app',
    encoded: 'postgres%3A%2F%2Fuser%3Aprivate%40db%2Fapp', owner: 'alice@example.com', budget: 3, sampled: true, invalid: Infinity }
  Object.defineProperty(input, 'getter', { enumerable: true, get() { getterCalls++; return 'private' } })
  const result = sanitizeResourceAttributes(input)
  assert.equal(getterCalls, 0)
  assert.equal(result.team, 'payments')
  assert.equal(result.budget, 3)
  assert.equal(result.sampled, true)
  assert.ok(!JSON.stringify(result).includes('private'))
  assert.ok(!JSON.stringify(result).includes('alice@example.com'))
  assert.equal(result.invalid, undefined)
  assert.equal(removeResourceAuthValue({ team: 'actual-sdk-auth-key', other: 'safe' }, 'actual-sdk-auth-key').team, undefined)
})

it('OTel/service/env labels are captured once and SDK-prefixed labels take precedence', () => {
  process.env.NODE_ENV = 'prod'
  process.env.OTEL_SERVICE_NAME = 'checkout'
  process.env.OTEL_RESOURCE_ATTRIBUTES = 'service.name=lower,deployment.environment.name=stage,cloud.region=eu-west-1,host.name=api-otel,api_key=must-not-leak'
  process.env.LYNKTRACE_REGION = 'asia-south1'
  const first = detectResources('test')
  assert.equal(first['service.name'], 'checkout')
  assert.equal(first['deployment.environment.name'], 'stage')
  assert.equal(first['cloud.region'], 'asia-south1')
  assert.equal(first['host.name'], 'api-otel')
  assert.equal(first.api_key, undefined)
  process.env.LYNKTRACE_REGION = 'changed-after-init'
  assert.equal(detectResources('test')['cloud.region'], 'asia-south1')
  resetResourceCache()
  assert.equal(detectResources('test')['cloud.region'], 'changed-after-init')
})

it('Cloud Run resolves its actual region endpoint, without requesting credentials or inventing a zone', async () => {
  for (const name of ['AWS_REGION','AWS_DEFAULT_REGION','AWS_EXECUTION_ENV','AWS_CONTAINER_METADATA_URI_V4','ECS_CONTAINER_METADATA_URI_V4',
    'GOOGLE_CLOUD_REGION','CLOUD_RUN_REGION','LYNKTRACE_REGION','OTEL_RESOURCE_ATTRIBUTES','AWS_LAMBDA_FUNCTION_NAME','FUNCTIONS_WORKER_RUNTIME','REGION','VERCEL_REGION','FLY_REGION']) delete process.env[name]
  process.env.K_SERVICE = 'cloud-run-api'
  process.env.AWS_REGION = 'us-east-1' // An application may call AWS services from GCP.
  const paths: string[] = []
  const result = await detectResourcesAsync('test', async (url, init) => {
    paths.push(new URL(String(url)).pathname)
    assert.equal(new Headers(init?.headers).get('Metadata-Flavor'), 'Google')
    return new Response('projects/123/regions/asia-south1', { headers: { 'Metadata-Flavor': 'Google' } })
  })
  assert.equal(result['cloud.region'], 'asia-south1')
  assert.equal(result['cloud.provider'], 'gcp')
  assert.equal(result['cloud.platform'], 'gcp_cloud_run')
  assert.equal(result['cloud.availability_zone'], undefined)
  assert.deepEqual(paths, ['/computeMetadata/v1/instance/region'])
  resetResourceCache()
  assert.equal((await detectResourcesAsync('test', async () => { throw new Error('must not call') }, { enabled: false }))['cloud.region'], undefined)
})

it('the optional OTel helper cannot reintroduce raw detector secrets or override explicit identity', () => {
  process.env.OTEL_RESOURCE_ATTRIBUTES = 'service.name=env-service,api_key=private-value,process.command_line=private-command,team=payments'
  const result = detectOtelResource('explicit-service', '2.0.0', 'prod', 'test').attributes
  assert.equal(result['service.name'], 'explicit-service')
  assert.equal(result['deployment.environment.name'], 'prod')
  assert.equal(result.team, 'payments')
  assert.ok(!JSON.stringify(result).includes('private'))
})

it('resource detection never logs raw credentials or command arguments, including malformed OTel input', () => {
  const diagnostics: string[] = []
  const log = (...values: unknown[]) => diagnostics.push(values.map(value => typeof value === 'string' ? value : JSON.stringify(value)).join(' '))
  diag.setLogger({ debug: log, info: log, warn: log, error: log, verbose: log }, DiagLogLevel.DEBUG)
  process.argv.push('--password=diagnostic-command-private')
  try {
    process.env.OTEL_SERVICE_NAME = 'explicit-service'
    process.env.OTEL_RESOURCE_ATTRIBUTES = 'service.instance.id=provided-instance,service.name=lower,team=platform%2Ccore,api_key=diagnostic-private-marker'
    const resource = detectResources('test')
    assert.equal(resource['service.name'], 'explicit-service')
    assert.equal(resource['service.instance.id'], 'provided-instance')
    assert.equal(resource.team, 'platform,core')
    assert.equal(resource.api_key, undefined)
    for (const raw of ['api_key=diagnostic-private-marker=extra,team=ignored', 'team=bad%encoding-diagnostic-private-marker']) {
      process.env.OTEL_RESOURCE_ATTRIBUTES = raw
      resetResourceCache()
      const invalid = detectResources('test')
      assert.equal(invalid.team, undefined)
      assert.equal(invalid['service.name'], 'explicit-service')
    }
    assert.ok(!diagnostics.join('\n').includes('diagnostic-private-marker'))
    assert.ok(!diagnostics.join('\n').includes('diagnostic-command-private'))
  } finally {
    process.argv.pop()
    diag.disable()
  }
})

it('metadata cannot restore an authentication value that resource filtering excluded', () => {
  const apiKey = 'context-private-auth-key'
  client.setOptions({ apiKey })
  try {
    client.applyRemoteIdentity({ ...TEST_REMOTE_CONFIG, sdk: { ...TEST_REMOTE_CONFIG.sdk, service: apiKey } })
    assert.equal(client.resource?.['service.name'], undefined)
    assert.equal(client.metadata.serviceName, undefined)
    assert.ok(!JSON.stringify(client.metadata).includes(apiKey))
  } finally { client.clear() }
})
