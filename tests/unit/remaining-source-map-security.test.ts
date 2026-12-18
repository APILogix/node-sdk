import { after, before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { SourceMapGenerator } from 'source-map-js'
import { SourceMapResolver, createSourceMapLookup, isPublicSourceMapAddress } from '../../src/processors/source-map-resolver.js'
import { registerTrustedStackFile } from '../../src/processors/source-context.js'
import type { StackFrame } from '../../src/types/event.js'

let directory: string
let nextFile = 0
const generator = new SourceMapGenerator({ file: 'app.js' })
generator.addMapping({ generated: { line: 1, column: 0 }, original: { line: 7, column: 2 }, source: 'original.ts', name: 'originalFunction' })
const sourceMap = generator.toString()
const publicAddress = { address: '8.8.8.8', family: 4 }

before(async () => {
  const root = resolve(process.cwd(), '.tmp')
  await mkdir(root, { recursive: true })
  directory = await mkdtemp(join(root, 'remaining-source-map-'))
})
after(async () => {
  if (!resolve(directory).startsWith(resolve(process.cwd(), '.tmp') + sep)) throw new Error('Unexpected source map fixture directory')
  await rm(directory, { recursive: true, force: true })
})

async function frameFor(url: string, prefix = ''): Promise<StackFrame> {
  const filename = join(directory, `generated-${nextFile++}.js`)
  await writeFile(filename, `${prefix}\n//# sourceMappingURL=${url}\n`)
  registerTrustedStackFile(filename)
  return { filename, lineno: 1, colno: 1, function: 'generated', inApp: true }
}

describe('remaining source-map security and I/O findings', () => {
  it('classifies public addresses and rejects private, reserved and mapped IPv6 destinations', () => {
    for (const address of ['8.8.8.8', '1.1.1.1', '192.0.1.1', '2606:4700:4700::1111', '2001:4860:4860::8888', '::ffff:808:808']) {
      assert.equal(isPublicSourceMapAddress(address), true, address)
    }
    for (const address of ['127.0.0.1', '0.0.0.0', '10.0.0.1', '172.16.0.1', '169.254.169.254', '192.168.0.1',
      '100.100.100.200', '192.0.2.1', '198.18.0.1', '224.0.0.1', '::', '::1', 'fd00::1', 'fe80::1', 'ff02::1',
      '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:a9fe:a9fe', '2002:7f00:1::', '64:ff9b::7f00:1', '2001:db8::1']) {
      assert.equal(isPublicSourceMapAddress(address), false, address)
    }
  })

  it('rejects public hostnames resolving to any private address before HTTP egress', async () => {
    for (const addresses of [[{ address: '127.0.0.1', family: 4 }], [{ address: '::ffff:7f00:1', family: 6 }],
      [publicAddress, { address: '10.0.0.5', family: 4 }]]) {
      let requests = 0
      const resolver = new SourceMapResolver({ lookup: async () => addresses, fetchImpl: async () => { requests++; return new Response(sourceMap) } })
      resolver.configure({ allowRemoteSourceMaps: true })
      const frame = await frameFor('https://maps.example.test/app.js.map')
      assert.deepEqual(await resolver.resolveStackFrames([frame]), [frame])
      assert.equal(requests, 0)
    }
  })

  it('normalizes literal-host bypasses and never resolves or fetches local metadata URLs', async () => {
    let lookups = 0, requests = 0
    const resolver = new SourceMapResolver({ lookup: async () => { lookups++; return [publicAddress] }, fetchImpl: async () => { requests++; return new Response(sourceMap) } })
    resolver.configure({ allowRemoteSourceMaps: true })
    for (const url of ['http://2130706433/map', 'http://0177.0.0.1/map', 'http://[::ffff:7f00:1]/map', 'http://metadata.google.internal/map',
      'http://localhost./map', 'http://secret.internal/map', 'http://user:password@public.example/map']) {
      const frame = await frameFor(url)
      assert.deepEqual(await resolver.resolveStackFrames([frame]), [frame])
    }
    assert.equal(lookups, 0)
    assert.equal(requests, 0)
  })

  it('pins validated socket addresses instead of performing a rebinding lookup', async () => {
    const answers = [{ ...publicAddress }, { address: '2606:4700:4700::1111', family: 6 }]
    const lookup = createSourceMapLookup('maps.example.test', answers)
    answers[0]!.address = '127.0.0.1'
    const resolvePinned = (host: string, options: { family?: number; all?: boolean }) => new Promise((resolveResult, reject) => {
      lookup(host, options, (error, address, family) => error ? reject(error) : resolveResult({ address, family }))
    })
    assert.deepEqual(await resolvePinned('maps.example.test', { family: 4 }), { address: '8.8.8.8', family: 4 })
    assert.deepEqual(await resolvePinned('maps.example.test', { all: true }), { address: [publicAddress, { address: '2606:4700:4700::1111', family: 6 }], family: undefined })
    await assert.rejects(resolvePinned('metadata.google.internal', { family: 4 }), /hostname changed/)
  })

  it('uses a pinned dispatcher, rejects redirects and revalidates DNS on a fresh map load', async () => {
    let lookups = 0, requests = 0
    const resolver = new SourceMapResolver({
      lookup: async () => { lookups++; return lookups === 1 ? [publicAddress] : [{ address: '127.0.0.1', family: 4 }] },
      fetchImpl: async (_url, init) => {
        requests++
        assert.equal(init?.redirect, 'manual')
        assert.ok((init as RequestInit & { dispatcher?: unknown }).dispatcher)
        return new Response(sourceMap)
      },
    })
    resolver.configure({ allowRemoteSourceMaps: true })
    const frame = await frameFor('https://maps.example.test/map')
    const [mapped] = await resolver.resolveStackFrames([frame])
    assert.equal(mapped!.filename, 'original.ts')
    assert.equal(mapped!.lineno, 7)
    resolver.clearCache()
    assert.deepEqual(await resolver.resolveStackFrames([frame]), [frame])
    assert.equal(requests, 1)
    assert.equal(lookups, 2)

    const redirectResolver = new SourceMapResolver({ lookup: async () => [publicAddress], fetchImpl: async () => new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data' } }) })
    redirectResolver.configure({ allowRemoteSourceMaps: true })
    assert.deepEqual(await redirectResolver.resolveStackFrames([frame]), [frame])
  })

  it('discovers only the bounded bundle tail and caches positive and negative directives per filename', async () => {
    const mapPath = join(directory, 'app.map')
    await writeFile(mapPath, sourceMap)
    const frame = await frameFor('./app.map', ' '.repeat(2 * 1024 * 1024))
    const resolver = new SourceMapResolver()
    resolver.configure()
    const frames = Array.from({ length: 20 }, () => ({ ...frame }))
    const mapped = await resolver.resolveStackFrames(frames)
    assert.ok(mapped.every(value => value.filename === 'original.ts'))
    assert.equal(resolver.getStats().discoveryReads, 1)
    const noMap = await frameFor('missing.map')
    await writeFile(noMap.filename, 'no source map directive')
    await resolver.resolveStackFrames([noMap, noMap, noMap])
    assert.equal(resolver.getStats().discoveryReads, 2)
    assert.equal(resolver.getStats().discoveryCacheSize, 2)
  })

  it('preserves valid inline source maps whose encoded directive exceeds the initial 64KB tail', async () => {
    const largeMap = new SourceMapGenerator({ file: 'app.js' })
    largeMap.addMapping({ generated: { line: 1, column: 0 }, original: { line: 11, column: 0 }, source: 'large-original.ts' })
    largeMap.setSourceContent('large-original.ts', 'source line\n'.repeat(20_000))
    const inline = 'data:application/json;charset=utf-8;base64,' + Buffer.from(largeMap.toString()).toString('base64')
    assert.ok(inline.length > 64 * 1024)
    const frame = await frameFor(inline, 'console.log("app");'.repeat(10_000))
    const resolver = new SourceMapResolver()
    resolver.configure()
    const [mapped] = await resolver.resolveStackFrames([frame])
    assert.equal(mapped!.filename, 'large-original.ts')
    assert.equal(mapped!.lineno, 11)
    assert.equal(resolver.getStats().discoveryReads, 1)
  })

  it('stops streaming oversized remote bodies before attempting JSON parse', async () => {
    let cancelled = false
    let emitted = 0
    const resolver = new SourceMapResolver({ lookup: async () => [publicAddress], fetchImpl: async () => new Response(new ReadableStream<Uint8Array>({
      pull(controller) { emitted++; controller.enqueue(new Uint8Array(1024 * 1024)); },
      cancel() { cancelled = true },
    })) })
    resolver.configure({ allowRemoteSourceMaps: true })
    const frame = await frameFor('https://maps.example.test/oversized')
    assert.deepEqual(await resolver.resolveStackFrames([frame]), [frame])
    assert.equal(cancelled, true)
    assert.ok(emitted <= 19)
  })

  it('bounds DNS and body reads with one deadline even if injected I/O ignores abort', async () => {
    const frame = await frameFor('https://maps.example.test/hanging')
    for (const network of [
      { lookup: async () => new Promise<never>(() => {}) },
      { lookup: async () => [publicAddress], fetchImpl: async () => new Response(new ReadableStream<Uint8Array>({ pull() {} })) },
    ]) {
      const resolver = new SourceMapResolver(network)
      resolver.configure({ allowRemoteSourceMaps: true, remoteTimeoutMs: 30 })
      const started = performance.now()
      assert.deepEqual(await resolver.resolveStackFrames([frame]), [frame])
      assert.ok(performance.now() - started < 500)
    }
  })
})
