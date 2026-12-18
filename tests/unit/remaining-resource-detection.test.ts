import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { detectResources, detectResourcesAsync, detectContainerIdFromProc, detectCloudProviderFromDmi, resetResourceCache } from '../../src/utils/resource-detector.js'

const originalEnvironment = { ...process.env }
const cloudVariables = ['AWS_REGION', 'AWS_DEFAULT_REGION', 'AWS_EXECUTION_ENV', 'AWS_LAMBDA_FUNCTION_NAME',
  'AWS_CONTAINER_METADATA_URI_V4', 'ECS_CONTAINER_METADATA_URI_V4', 'GOOGLE_CLOUD_PROJECT', 'GCLOUD_PROJECT',
  'GOOGLE_CLOUD_REGION', 'CLOUD_RUN_REGION', 'K_SERVICE', 'K_REVISION', 'FUNCTION_NAME', 'FUNCTION_TARGET',
  'AZURE_REGION', 'REGION_NAME', 'WEBSITE_SITE_NAME', 'FUNCTIONS_WORKER_RUNTIME', 'OTEL_RESOURCE_ATTRIBUTES']

beforeEach(() => {
  for (const variable of cloudVariables) delete process.env[variable]
  resetResourceCache()
})
afterEach(() => { process.env = { ...originalEnvironment }; resetResourceCache() })

describe('remaining resource detection findings', () => {
  it('retains provider/region types across AWS, GCP, Azure, Lambda, ECS and bare metal', () => {
    const cases = [
      { env: { AWS_REGION: 'us-east-2' }, provider: 'aws', region: 'us-east-2' },
      { env: { AWS_DEFAULT_REGION: 'eu-west-1' }, provider: 'aws', region: 'eu-west-1' },
      { env: { GOOGLE_CLOUD_PROJECT: 'project', GOOGLE_CLOUD_REGION: 'asia-south1' }, provider: 'gcp', region: 'asia-south1' },
      { env: { REGION_NAME: 'centralindia' }, provider: 'azure', region: 'centralindia' },
      { env: { AWS_LAMBDA_FUNCTION_NAME: 'function', AWS_REGION: 'us-west-2' }, provider: 'aws', region: 'us-west-2' },
      { env: { ECS_CONTAINER_METADATA_URI_V4: 'http://169.254.170.2/task/id', AWS_REGION: 'eu-north-1' }, provider: 'aws', region: 'eu-north-1' },
      { env: {}, provider: undefined, region: undefined },
    ]
    for (const entry of cases) {
      for (const variable of cloudVariables) delete process.env[variable]
      Object.assign(process.env, entry.env)
      resetResourceCache()
      const resource = detectResources('test')
      assert.equal(resource['cloud.provider'], entry.provider)
      assert.equal(resource['cloud.region'], entry.region)
      assert.equal(typeof resource['process.pid'], 'number')
      assert.equal(typeof resource['host.total_memory_mb'], 'number')
      assert.equal(typeof resource['os.version'], 'string')
      assert.equal(Object.hasOwn(resource, 'os.release'), false)
      assert.ok(Object.values(resource).every(value => value !== undefined))
    }
  })

  it('uses AWS IMDSv2 token authentication against an injectable real metadata endpoint', async () => {
    const requests: string[] = []
    const server = http.createServer((request, response) => {
      requests.push(request.method + ' ' + request.url)
      if (request.url === '/latest/api/token') {
        assert.equal(request.headers['x-aws-ec2-metadata-token-ttl-seconds'], '21600')
        response.end('test-metadata-token')
      } else {
        assert.equal(request.headers['x-aws-ec2-metadata-token'], 'test-metadata-token')
        response.setHeader('content-type', 'application/json')
        response.end(JSON.stringify({ region: 'ap-south-1', availabilityZone: 'ap-south-1a', accountId: '123', instanceId: 'i-test' }))
      }
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    try {
      const address = server.address() as { port: number }
      const resource = await detectResourcesAsync('test', fetch, { provider: 'aws', metadataBaseUrl: `http://127.0.0.1:${address.port}` })
      assert.equal(resource['cloud.region'], 'ap-south-1')
      assert.equal(resource['cloud.provider'], 'aws')
      assert.equal(resource['cloud.availability_zone'], 'ap-south-1a')
      assert.equal(resource['host.id'], 'i-test')
      assert.deepEqual(requests, ['PUT /latest/api/token', 'GET /latest/dynamic/instance-identity/document'])
    } finally {
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  })

  it('requires the GCP metadata flavor and converts the VM zone into a region', async () => {
    process.env.GOOGLE_CLOUD_PROJECT = 'project'
    const resource = await detectResourcesAsync('test', async (url, init) => {
      assert.equal(String(url), 'http://metadata.google.internal/computeMetadata/v1/instance/zone')
      assert.equal(new Headers(init?.headers).get('Metadata-Flavor'), 'Google')
      assert.equal(init?.redirect, 'error')
      return new Response('projects/123/zones/europe-west3-c', { headers: { 'Metadata-Flavor': 'Google' } })
    })
    assert.equal(resource['cloud.region'], 'europe-west3')
    assert.equal(resource['cloud.availability_zone'], 'europe-west3-c')
    resetResourceCache()
    const untrusted = await detectResourcesAsync('test', async () => new Response('projects/123/zones/europe-west3-c'))
    assert.equal(untrusted['cloud.region'], undefined)
  })

  it('requests Azure compute metadata with the required header and API version', async () => {
    process.env.WEBSITE_SITE_NAME = 'vm-hint'
    const resource = await detectResourcesAsync('test', async (url, init) => {
      const endpoint = new URL(String(url))
      assert.equal(endpoint.pathname, '/metadata/instance/compute')
      assert.equal(endpoint.searchParams.get('api-version'), '2021-02-01')
      assert.equal(new Headers(init?.headers).get('Metadata'), 'true')
      return Response.json({ location: 'eastus2', subscriptionId: 'subscription', vmId: 'vm', zone: '2' })
    })
    assert.equal(resource['cloud.provider'], 'azure')
    assert.equal(resource['cloud.region'], 'eastus2')
    assert.equal(resource['cloud.account.id'], 'subscription')
    assert.equal(resource['host.id'], 'vm')
  })

  it('uses ECS task metadata without an EC2 token exchange', async () => {
    process.env.ECS_CONTAINER_METADATA_URI_V4 = 'http://169.254.170.2/v4/fixture'
    let requests = 0
    const resource = await detectResourcesAsync('test', async url => {
      requests++
      assert.equal(String(url), 'http://169.254.170.2/v4/fixture/task')
      return Response.json({ AvailabilityZone: 'us-west-2a', TaskARN: 'arn:aws:ecs:us-west-2:123:task/cluster/task-id' })
    })
    assert.equal(resource['cloud.region'], 'us-west-2')
    assert.equal(resource['cloud.platform'], 'aws_ecs')
    assert.equal(requests, 1)
  })

  it('makes zero metadata calls for Lambda, Functions and unhinted bare metal', async () => {
    for (const env of [{ AWS_LAMBDA_FUNCTION_NAME: 'fn' }, { FUNCTIONS_WORKER_RUNTIME: 'node' }, { FUNCTION_NAME: 'fn' }, {}]) {
      for (const variable of cloudVariables) delete process.env[variable]
      Object.assign(process.env, env)
      resetResourceCache()
      let calls = 0
      let dmiReads = 0
      await detectResourcesAsync('test', async () => { calls++; throw new Error('Metadata request must be skipped') }, {
        readDmiFile: async () => { dmiReads++; return 'Physical bare-metal server' },
      })
      assert.equal(calls, 0, JSON.stringify(env))
      if (Object.keys(env).length > 0) assert.equal(dmiReads, 0, 'Serverless must skip local provider detection too')
    }
  })

  it('keeps explicit resource attributes and region authoritative without metadata I/O', async () => {
    process.env.REGION_NAME = 'westindia'
    process.env.OTEL_RESOURCE_ATTRIBUTES = 'service.namespace=checkout,host.id=explicit-host,cloud.availability_zone=explicit-zone,custom.key=value'
    const resource = await detectResourcesAsync('test', async () => { throw new Error('explicit region must skip metadata') })
    assert.equal(resource['cloud.region'], 'westindia')
    assert.equal(resource['service.namespace'], 'checkout')
    assert.equal(resource['host.id'], 'explicit-host')
    assert.equal(resource['cloud.availability_zone'], 'explicit-zone')
    assert.equal(resource['custom.key'], 'value')
  })

  it('caps the entire metadata exchange and ignores late results after timeout or reset', async () => {
    let signal: AbortSignal | null | undefined
    const started = performance.now()
    const resource = await detectResourcesAsync('test', async (_url, init) => {
      signal = init?.signal
      return new Promise<Response>(() => {})
    }, { provider: 'aws', timeoutMs: 30 })
    assert.equal(resource['cloud.region'], undefined)
    assert.ok(performance.now() - started < 500)
    assert.equal(signal?.aborted, true)

    let complete!: (response: Response) => void
    const operation = detectResourcesAsync('test', async () => new Promise<Response>(resolve => { complete = resolve }), { provider: 'gcp' })
    resetResourceCache()
    complete(new Response('projects/123/zones/us-central1-a', { headers: { 'Metadata-Flavor': 'Google' } }))
    assert.equal((await operation)['cloud.region'], undefined)
    assert.equal(detectResources('test')['cloud.region'], undefined)
  })

  it('rejects oversized metadata before parsing or cache mutation', async () => {
    process.env.GOOGLE_CLOUD_PROJECT = 'project'
    const resource = await detectResourcesAsync('test', async () => new Response('x'.repeat(1025), { headers: { 'Metadata-Flavor': 'Google' } }))
    assert.equal(resource['cloud.region'], undefined)
  })

  it('finds container IDs in cgroup-v1, systemd cgroup-v2 and mountinfo fallbacks', () => {
    const id = 'abc123de'.repeat(8)
    assert.equal(detectContainerIdFromProc(`12:devices:/docker/${id}`), id)
    assert.equal(detectContainerIdFromProc(`0::/system.slice/cri-containerd-${id}.scope`), id)
    assert.equal(detectContainerIdFromProc('0::/', `123 45 0:12 /var/lib/docker/containers/${id}/hostname /etc/hostname rw - ext4 /dev/sda rw`), id)
    assert.equal(detectContainerIdFromProc('0::/system.slice/docker-abc123def456.scope'), 'abc123def456')
    assert.equal(detectContainerIdFromProc('0::/', '123 45 / / rw - ext4 /dev/sda rw'), undefined)
  })

  it('detects cloud VMs from local firmware without guessing that arbitrary Hyper-V is Azure', () => {
    assert.equal(detectCloudProviderFromDmi('Amazon EC2', 'c7g.large', ''), 'aws')
    assert.equal(detectCloudProviderFromDmi('Google', 'Google Compute Engine', ''), 'gcp')
    assert.equal(detectCloudProviderFromDmi('Microsoft Corporation', 'Virtual Machine', '7783-7084-3265-9085-8269-3286-77\n'), 'azure')
    assert.equal(detectCloudProviderFromDmi('Microsoft Corporation', 'Virtual Machine', ''), undefined)
    assert.equal(detectCloudProviderFromDmi('Google', 'Pixel Chromebook', ''), undefined)
    assert.equal(detectCloudProviderFromDmi('Physical vendor', 'Physical server', ''), undefined)
  })

  it('uses DMI for the default VM metadata path and includes local reads in the same deadline', async () => {
    const resource = await detectResourcesAsync('test', async () => new Response('projects/123/zones/asia-south1-c', { headers: { 'Metadata-Flavor': 'Google' } }), {
      readDmiFile: async filename => filename.endsWith('product_name') ? 'Google Compute Engine' : '',
    })
    assert.equal(resource['cloud.provider'], 'gcp')
    assert.equal(resource['cloud.region'], 'asia-south1')
    resetResourceCache()
    let requests = 0
    const started = performance.now()
    const fallback = await detectResourcesAsync('test', async () => { requests++; return new Response('') }, {
      readDmiFile: async () => new Promise<string>(() => {}), timeoutMs: 30,
    })
    assert.equal(requests, 0)
    assert.equal(fallback['cloud.region'], undefined)
    assert.ok(performance.now() - started < 500)
  })
})
