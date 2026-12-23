import assert from 'node:assert/strict'
import http from 'node:http'
import { once } from 'node:events'
import { afterEach, describe, it } from 'node:test'
import { RemoteConfigClient } from '../../src/core/remote-config-client.js'
import { nodeHttpFetch } from '../../src/transport/node-http-client.js'
import { detectResourcesAsync, resetResourceCache } from '../../src/utils/resource-detector.js'
import { TEST_REMOTE_CONFIG } from '../fixtures/remote-config.js'

const origFetch = globalThis.fetch

describe('P0-2 node:http fetch adapter for /v1/init and cloud metadata probe', () => {
  afterEach(() => {
    globalThis.fetch = origFetch
    resetResourceCache()
  })

  it('sends RemoteConfigClient POST /v1/init via node:http without invoking globalThis.fetch', async () => {
    const server = http.createServer(async (req, res) => {
      assert.equal(req.method, 'POST')
      assert.equal(req.url, '/v1/init')
      for await (const _chunk of req) { /* drain */ }
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({
        success: true,
        ...TEST_REMOTE_CONFIG.sdk,
        config: TEST_REMOTE_CONFIG,
      }))
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const { port } = server.address() as { port: number }

    try {
      const client = new RemoteConfigClient({
        apiKey: 'test-api-key-1234567890abcdef',
        baseUrl: `http://127.0.0.1:${port}`,
        initRetries: 0,
      })
      const initRes = await client.initialize()
      assert.equal(initRes.success, true)
      assert.equal(initRes.projectId, TEST_REMOTE_CONFIG.sdk.projectId)
    } finally {
      server.closeAllConnections()
      server.close()
    }
  })

  it('omits Content-Length on GET/HEAD, rejects redirects when redirect=error, and honors AbortSignal', async () => {
    const seen: Array<{ method: string; url: string; contentLength: string | undefined }> = []
    const server = http.createServer((req, res) => {
      seen.push({
        method: req.method ?? '',
        url: req.url ?? '',
        contentLength: req.headers['content-length'],
      })
      if (req.url === '/redirect') {
        res.writeHead(302, { Location: 'http://127.0.0.1:1/never' })
        res.end()
        return
      }
      if (req.url === '/slow') {
        setTimeout(() => { if (!res.destroyed) res.end('late') }, 500).unref()
        return
      }
      if (req.url === '/latest/api/token') {
        assert.equal(req.method, 'PUT')
        res.writeHead(200)
        res.end('imds-token')
        return
      }
      if (req.url === '/latest/dynamic/instance-identity/document') {
        assert.equal(req.method, 'GET')
        assert.equal(req.headers['x-aws-ec2-metadata-token'], 'imds-token')
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ region: 'ap-south-1', availabilityZone: 'ap-south-1b', accountId: '123', instanceId: 'i-abc' }))
        return
      }
      res.writeHead(200)
      res.end('ok')
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const { port } = server.address() as { port: number }
    const base = `http://127.0.0.1:${port}`

    try {
      const getRes = await nodeHttpFetch(`${base}/ping`, { method: 'GET' })
      assert.equal(getRes.status, 200)
      assert.equal(await getRes.text(), 'ok')
      const headRes = await nodeHttpFetch(`${base}/ping`, { method: 'HEAD' })
      assert.equal(headRes.status, 200)
      assert.equal(seen[0]?.contentLength, undefined)
      assert.equal(seen[1]?.contentLength, undefined)

      await assert.rejects(
        nodeHttpFetch(`${base}/redirect`, { method: 'GET', redirect: 'error' }),
        TypeError,
      )

      const ac = new AbortController()
      setTimeout(() => ac.abort(new Error('probe abort')), 30).unref()
      await assert.rejects(
        nodeHttpFetch(`${base}/slow`, { method: 'GET', signal: ac.signal }),
        /probe abort/,
      )

      const resource = await detectResourcesAsync('test', undefined, {
        provider: 'aws',
        metadataBaseUrl: base,
      })
      assert.equal(resource['cloud.region'], 'ap-south-1')
      assert.equal(resource['cloud.availability_zone'], 'ap-south-1b')
      assert.equal(resource['host.id'], 'i-abc')
    } finally {
      server.closeAllConnections()
      server.close()
    }
  })
})
