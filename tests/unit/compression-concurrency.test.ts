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
})
