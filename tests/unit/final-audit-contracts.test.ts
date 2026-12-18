import { it } from 'node:test'
import assert from 'node:assert/strict'
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, statSync } from 'node:fs'
import { EventEmitter } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isSupportedNodeRuntime } from '../../src/utils/lazy-require.js'
import { PersistentStorage } from '../../src/storage/persistent-storage.js'
import { metricsRegistry } from '../../src/metrics/registry.js'
import { flush } from '../../src/core/lifecycle.js'
import { NonBlockingStreamWriter } from '../../src/utils/logger.js'
import { getHealth } from '../../src/index.js'
import { TransportRouter } from '../../src/transport/transport-router.js'

it('runtime contract matches declared supported and explicitly unsupported Node versions', () => {
  for (const version of ['18.19.0', '20.6.0', '20.18.9', '21.7.0', '22.11.9'])
    assert.equal(isSupportedNodeRuntime(version), false, version)
  for (const version of ['20.19.0', '20.20.0', '22.12.0', '24.0.0', '26.5.0'])
    assert.equal(isSupportedNodeRuntime(version), true, version)
})

it('health reports the worst circuit state while keeping each route independently visible', () => {
  const original = TransportRouter.getInstance
  const routes: any = {
    events: { circuitState: 'CLOSED', queueSize: 0, totalDropped: 0 },
    traces: { circuitState: 'OPEN', queueSize: 0, totalDropped: 0 },
  }
  TransportRouter.getInstance = () => ({ getHealth: () => ({ routes }) }) as any
  try {
    assert.equal(getHealth().circuitState, 'OPEN')
    assert.deepEqual(getHealth().routeCircuits, { events: 'CLOSED', traces: 'OPEN' })
    routes.traces.circuitState = 'HALF_OPEN'
    assert.equal(getHealth().circuitState, 'HALF_OPEN')
    routes.traces.circuitState = 'CLOSED'
    assert.equal(getHealth().circuitState, 'CLOSED')
  } finally { TransportRouter.getInstance = original }
})

it('exit drain writes queued diagnostics synchronously and removes its backpressure callback', () => {
  const directory = mkdtempSync(join(tmpdir(), 'lynktrace-exit-logger-'))
  const filename = join(directory, 'diagnostic.log')
  const fd = openSync(filename, 'w')
  const stream = Object.assign(new EventEmitter(), { fd, write: () => false })
  const writer = new NonBlockingStreamWriter(() => stream as any)
  try {
    writer.write('already-sent')
    writer.write('queued-diagnostic\n')
    assert.equal(writer.getBufferSize(), 1)
    writer.flushSync()
    assert.equal(readFileSync(filename, 'utf8'), 'queued-diagnostic\n')
    assert.equal(writer.getBufferSize(), 0)
    assert.equal(stream.listenerCount('drain'), 0)
  } finally {
    closeSync(fd)
    rmSync(directory, { recursive: true, force: true })
  }
})

it('public flush enforces its caller deadline even when a metrics export never settles', async () => {
  const original = metricsRegistry.flush
  let release: () => void = () => {}
  metricsRegistry.flush = () => new Promise<void>(resolve => { release = resolve })
  try {
    const started = performance.now()
    await flush(25)
    assert.ok(performance.now() - started < 500)
  } finally {
    metricsRegistry.flush = original
    release()
  }
})

it('health storage statistics use cached byte counts through asynchronous and crash writes', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'lynktrace-health-stats-'))
  const storage = new PersistentStorage()
  try {
    storage.configure({ directory })
    await storage.init()
    const row = { type: 'message', eventId: 'one', message: 'cached statistics', timestamp: Date.now(), severity: 'info' } as any
    storage.persist(row)
    await storage.flush()
    assert.equal(storage.getStats().fileSizeBytes, statSync(storage.dataFilePath).size)
    storage.flushSync([{ ...row, eventId: 'two' }])
    assert.equal(storage.getStats().fileSizeBytes, statSync(storage.dataFilePath).size)
    // A getter must not inspect disk even if the path becomes inaccessible.
    const cached = storage.getStats().fileSizeBytes
    ;(storage as any).dataFile = join(directory, 'does-not-exist')
    assert.equal(storage.getStats().fileSizeBytes, cached)
    storage.clear()
    assert.equal(storage.getStats().fileSizeBytes, 0)
  } finally {
    await storage.shutdown()
    rmSync(directory, { recursive: true, force: true })
  }
})
