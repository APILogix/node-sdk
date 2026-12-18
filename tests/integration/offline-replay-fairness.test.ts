import { it } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { init, shutdown } from '../../src/index.js'
import { PersistentStorage } from '../../src/storage/persistent-storage.js'
import { TransportRouter } from '../../src/transport/transport-router.js'
import { setLogger } from '../../src/utils/logger.js'
import { TEST_REMOTE_CONFIG } from '../fixtures/remote-config.js'

it('offline replay yields during rejected admission and rate-limits warnings while retaining durable work', { timeout: 15_000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'lynktrace-replay-fairness-'))
  const apiKey = 'replay-fairness-key'
  const rowCount = 3000
  const writer = new PersistentStorage()
  writer.configure({ directory, apiKeyHash: createHash('sha256').update(apiKey).digest('hex') })
  await writer.init()
  writer.flushSync(Array.from({ length: rowCount }, (_, index) => ({
    type: 'message', eventId: `replay-${index}`, message: 'durable replay', severity: 'info', timestamp: Date.now(),
  })) as any)
  await writer.shutdown()
  let baseUrl = ''
  const server = http.createServer((request, response) => {
    request.resume()
    request.on('end', () => {
      const routes = Object.fromEntries(Object.entries(TEST_REMOTE_CONFIG.transport.routes)
        .map(([name, route]) => [name, { ...route, url: `${baseUrl}/v1/${name}` }]))
      response.setHeader('content-type', 'application/json')
      response.end(JSON.stringify(request.url === '/v1/init' ? {
        success: true, ...TEST_REMOTE_CONFIG.sdk,
        config: { ...TEST_REMOTE_CONFIG, transport: { ...TEST_REMOTE_CONFIG.transport, routes } },
      } : { ok: true }))
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  const originalEndpoint = process.env.SDK_BASE_URL
  process.env.SDK_BASE_URL = baseUrl
  const warnings: string[] = []
  setLogger({ debug() {}, info() {}, error() {}, warn(message) { warnings.push(message) } })
  let completionTimer: ReturnType<typeof setTimeout> | undefined
  try {
    assert.ok(await init({ apiKey, handleSignals: false, offlineQueue: { directory } }))
    const router = TransportRouter.getInstance()!
    router.disable()
    const originalSend = router.send.bind(router)
    let attempts = 0
    const replayedIds = new Set<string>()
    let attemptsAtHeartbeat = -1
    let resolveReplay!: () => void
    const replayCompleted = new Promise<void>((resolve, reject) => {
      resolveReplay = resolve
      completionTimer = setTimeout(() => reject(new Error(`Only ${attempts} replay attempts completed`)), 10_000)
    })
    router.send = event => {
      const accepted = originalSend(event)
      attempts++
      if (event.eventId?.startsWith('replay-')) replayedIds.add(event.eventId)
      if (replayedIds.size === rowCount) queueMicrotask(resolveReplay)
      return accepted
    }
    const heartbeat = new Promise<void>(resolve => setImmediate(() => { attemptsAtHeartbeat = attempts; resolve() }))
    await Promise.all([replayCompleted, heartbeat])
    assert.ok(attemptsAtHeartbeat > 0 && attemptsAtHeartbeat < attempts,
      `host callback must run before all rejected replay work (${attemptsAtHeartbeat}/${attempts})`)
    assert.ok(warnings.filter(message => message.includes('Offline event replay deferred')).length <= 5,
      'a full queue must not write thousands of synchronous diagnostics')
    assert.equal(router.getHealth().routes.events!.totalSent, 0)
    assert.ok(writer.getStats().totalPersisted >= rowCount, 'the original backlog was durably written')
  } finally {
    if (completionTimer) clearTimeout(completionTimer)
    await shutdown(3000)
    setLogger(null)
    if (originalEndpoint === undefined) delete process.env.SDK_BASE_URL
    else process.env.SDK_BASE_URL = originalEndpoint
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
    rmSync(directory, { recursive: true, force: true })
  }
})
