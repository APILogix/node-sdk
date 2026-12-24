import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { brotliDecompressSync, gunzipSync } from 'node:zlib'
import { compressBrotli, compressGzip, getGzipConcurrencyState } from '../../src/utils/compression.js'

describe('Item F (#9): bounded compression concurrency, ordering, and zero drops', () => {
  it('bounds concurrent compressBrotli calls to 2, preserves FIFO ordering, and drops nothing', async () => {
    const inputs = Array.from({ length: 8 }, (_, i) =>
      Buffer.from(`brotli-batch-${i}-` + 'y'.repeat(24_000), 'utf8'),
    )
    const promises = inputs.map(buf => compressBrotli(buf))
    const mid = getGzipConcurrencyState()
    assert.equal(mid.max, 2)
    assert.equal(mid.active, 2)
    assert.equal(mid.queued, 6)

    const results = await Promise.all(promises)
    const after = getGzipConcurrencyState()
    assert.equal(after.active, 0)
    assert.equal(after.queued, 0)

    assert.equal(results.length, inputs.length)
    for (let i = 0; i < inputs.length; i++) {
      assert.deepEqual(brotliDecompressSync(results[i]!), inputs[i])
    }
  })

  it('shares the 2-slot bound across mixed gzip and brotli calls without drops or corruption', async () => {
    const payloads = Array.from({ length: 6 }, (_, i) =>
      Buffer.from(`mixed-${i}-` + 'z'.repeat(20_000), 'utf8'),
    )
    const tasks = payloads.map((buf, i) =>
      i % 2 === 0
        ? compressGzip(buf).then(out => ({ kind: 'gzip' as const, i, out }))
        : compressBrotli(buf).then(out => ({ kind: 'brotli' as const, i, out })),
    )
    const mid = getGzipConcurrencyState()
    assert.equal(mid.active, 2)
    assert.equal(mid.queued, 4)

    const results = await Promise.all(tasks)
    const after = getGzipConcurrencyState()
    assert.equal(after.active, 0)
    assert.equal(after.queued, 0)

    for (const r of results) {
      const decoded = r.kind === 'gzip' ? gunzipSync(r.out) : brotliDecompressSync(r.out)
      assert.deepEqual(decoded, payloads[r.i])
    }
  })

  it('dispatches queued compression jobs in strict FIFO order without exceeding max concurrency', () => {
    const compressionUrl = new URL('../../src/utils/compression.js', import.meta.url).href
    const script = [
      "import zlib from 'node:zlib'",
      "import { syncBuiltinESMExports } from 'node:module'",
      'const order = []',
      'let active = 0, maxActive = 0',
      'const origGzip = zlib.gzip',
      'zlib.gzip = function (buf, opts, cb) {',
      '  const id = Number(buf.toString().split(":")[0])',
      '  order.push(id)',
      '  active++',
      '  if (active > maxActive) maxActive = active',
      '  setTimeout(() => { active--; origGzip(buf, opts, cb) }, 5)',
      '}',
      'syncBuiltinESMExports()',
      `const { compressGzip } = await import(${JSON.stringify(compressionUrl)})`,
      'const inputs = Array.from({ length: 6 }, (_, i) => Buffer.from(i + ":" + "a".repeat(256)))',
      'const outs = await Promise.all(inputs.map(b => compressGzip(b)))',
      'const decoded = outs.map(o => zlib.gunzipSync(o).toString())',
      'const exact = decoded.every((s, i) => s === inputs[i].toString())',
      'console.log(JSON.stringify({ order, maxActive, exact, count: outs.length }))',
    ].join('\n')
    const raw = execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' })
    const parsed = JSON.parse(raw.trim()) as { order: number[]; maxActive: number; exact: boolean; count: number }
    assert.deepEqual(parsed.order, [0, 1, 2, 3, 4, 5])
    assert.equal(parsed.maxActive, 2)
    assert.equal(parsed.exact, true)
    assert.equal(parsed.count, 6)
  })

  it('skips compression below MIN_COMPRESSION_BYTES and keeps HTTP Content-Encoding accurate', async () => {
    const { BatchManager } = await import('../../src/transport/batch-manager.js')
    const { TransportEventQueue } = await import('../../src/transport/transport-event-queue.js')
    const { ConnectionManager } = await import('../../src/transport/connection-manager.js')
    const { HealthMonitor } = await import('../../src/transport/health-monitor.js')
    const { SecurityScrubber } = await import('../../src/processors/security-scrubber.js')
    const { SerializationPool } = await import('../../src/transport/serialization-pool.js')
    const { client } = await import('../../src/core/client.js')
    const { TEST_REMOTE_CONFIG } = await import('../fixtures/remote-config.js')

    SecurityScrubber.initialize(TEST_REMOTE_CONFIG.privacy)
    const prevResource = client.resource
    Object.defineProperty(client, 'resource', { value: Object.freeze({}), configurable: true })
    const queue = new TransportEventQueue({
      route: 'logs', maxSize: 10, criticalReserve: 0, priority: 'normal', overflowStrategy: 'drop_oldest',
    })
    const connectionManager = new ConnectionManager({
      maxTotalConnections: 4,
      maxConnectionsPerRoute: { errors: 2, events: 2, traces: 2, spans: 2, metrics: 2, logs: 2, profiles: 2, crons: 2, requests: 2 },
      connectionTimeoutMs: 1000,
      socketTimeoutMs: 1000,
      connectionTTLMs: 10_000,
      idleConnectionTimeoutMs: 5000,
    })
    const healthMonitor = new HealthMonitor(['logs'])
    const seen: Array<{ encoding: string | undefined; rawBytes: number; wireBytes: number }> = []
    const manager = new BatchManager({
      route: 'logs',
      definition: { url: 'http://127.0.0.1:1/api/v1/logs', method: 'POST', contentType: 'application/json' } as never,
      apiKey: 'comp-threshold-test',
      queue,
      connectionManager,
      healthMonitor,
      maxBatchSize: 10,
      maxWaitTimeMs: 1000,
      maxPayloadBytes: 256_000,
      compression: 'gzip',
      keepAlive: true,
      socketTimeoutMs: 1000,
      retry: { enabled: false, maxRetries: 0, backoff: 'exponential', baseDelayMs: 100 },
      fetchImpl: async (_url, init) => {
        const hdrs = (init?.headers ?? {}) as Record<string, string>
        const body = Buffer.from(init?.body as Uint8Array)
        const encoding = hdrs['Content-Encoding']
        const decoded = encoding === 'gzip' ? gunzipSync(body) : body
        JSON.parse(decoded.toString('utf8'))
        seen.push({ encoding, rawBytes: decoded.length, wireBytes: body.length })
        return new Response('{"success":true}', { status: 200 })
      },
    })
    const pool = new SerializationPool(1)
    try {
      queue.enqueue({ type: 'log', eventId: 'tiny-1', level: 'info', message: 'tiny', timestamp: 1 } as never)
      await manager.flush(2000)
      assert.equal(seen.length, 1)
      assert.ok(seen[0]!.rawBytes < 1024, `expected < 1024B raw, got ${seen[0]!.rawBytes}`)
      assert.equal(seen[0]!.encoding, undefined)

      queue.enqueue({ type: 'log', eventId: 'big-1', level: 'info', message: 'A'.repeat(4000), timestamp: 2 } as never)
      await manager.flush(2000)
      assert.equal(seen.length, 2)
      assert.ok(seen[1]!.rawBytes >= 1024)
      assert.equal(seen[1]!.encoding, 'gzip')

      const smallPool = await pool.serializeBatch({
        events: [{ type: 'log', eventId: 'p1', level: 'info', message: 'tiny', timestamp: 1 } as never],
        route: 'logs', timestamp: 1, compression: 'gzip', maxPayloadBytes: 256_000, resource: {},
      })
      assert.ok(smallPool.originalSize < 1024)
      assert.equal(smallPool.algorithm, 'none')
    } finally {
      await manager.shutdown(500)
      await connectionManager.shutdown(500)
      await pool.shutdown()
      SecurityScrubber.reset()
      Object.defineProperty(client, 'resource', { value: prevResource, configurable: true })
    }
  })
})
