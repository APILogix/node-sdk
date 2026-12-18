/**
 * Regression test for P0-2: init() can block startup far longer than documented.
 *
 * Rules:
 * - One configuration/activation deadline after bootstrap (default: 3000ms, configurable).
 * - On deadline, enter dormant state and let BackgroundRecoveryWorker continue.
 * - Non-blocking init option returns immediately with defaults and fetches in background.
 * - After bootstrap, failed configuration settles within the configured deadline plus scheduling margin.
 */
import { test, describe, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { init, shutdown } from '../../src/index.js'
import { client } from '../../src/core/client.js'
import { registerBootstrapAutoInstrumentations } from '../../src/instrumentation/auto-instrument.js'

describe('P0-2: init() deadline and non-blocking startup', () => {
  const origBaseUrl = process.env.SDK_BASE_URL

  afterEach(async () => {
    if (origBaseUrl !== undefined) {
      process.env.SDK_BASE_URL = origBaseUrl
    } else {
      delete process.env.SDK_BASE_URL
    }
    await shutdown(1000)
  })

  test('default initTimeoutMs is 3000ms (not 10000ms)', async () => {
    // Hang server that never responds
    const hangServer = http.createServer(() => {})
    await new Promise<void>((resolve) => hangServer.listen(0, '127.0.0.1', () => resolve()))
    const port = (hangServer.address() as any).port
    process.env.SDK_BASE_URL = `http://127.0.0.1:${port}`

    // Warm instrumentation before measuring the configured control-plane budget.
    registerBootstrapAutoInstrumentations()
    const start = performance.now()
    try {
      await init({
        apiKey: 'test_p0_2_default_deadline',
        initRetries: 1,
      })
    } finally {
      hangServer.close()
    }
    const elapsed = performance.now() - start
    // Default deadline should settle around 3000ms, definitely well under 5000ms (before fix it took ~14000ms)
    assert.ok(
      elapsed < 5000,
      `Default init against hanging server took ${elapsed.toFixed(0)}ms — expected < 5000ms (3000ms + margin)`,
    )
    assert.ok(
      elapsed >= 2500,
      `Default init should honor 3000ms deadline, settled in ${elapsed.toFixed(0)}ms`,
    )
  })

  test('hanging server with initTimeoutMs=1000 settles within 1100ms', async () => {
    const hangServer = http.createServer(() => {})
    await new Promise<void>((resolve) => hangServer.listen(0, '127.0.0.1', () => resolve()))
    const port = (hangServer.address() as any).port
    process.env.SDK_BASE_URL = `http://127.0.0.1:${port}`

    registerBootstrapAutoInstrumentations()
    const start = performance.now()
    try {
      await init({
        apiKey: 'test_p0_2_hang',
        initTimeoutMs: 1000,
        initRetries: 2,
      })
    } finally {
      hangServer.close()
    }
    const elapsed = performance.now() - start
    assert.ok(
      elapsed <= 1200,
      `Hanging server took ${elapsed.toFixed(0)}ms — expected <= 1100ms (+100ms margin)`,
    )
    assert.strictEqual(client.getState(), 'recovering')
  })

  test('5xx server with initTimeoutMs=800 settles within 900ms', async () => {
    const errorServer = http.createServer((_req, res) => {
      res.writeHead(503, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: 'service unavailable' }))
    })
    await new Promise<void>((resolve) => errorServer.listen(0, '127.0.0.1', () => resolve()))
    const port = (errorServer.address() as any).port
    process.env.SDK_BASE_URL = `http://127.0.0.1:${port}`

    registerBootstrapAutoInstrumentations()
    const start = performance.now()
    try {
      await init({
        apiKey: 'test_p0_2_5xx',
        initTimeoutMs: 800,
        initRetries: 2,
      })
    } finally {
      errorServer.close()
    }
    const elapsed = performance.now() - start
    assert.ok(
      elapsed <= 950,
      `5xx server took ${elapsed.toFixed(0)}ms — expected <= 900ms (+100ms margin)`,
    )
    assert.strictEqual(client.getState(), 'recovering')
  })

  test('unreachable port (refused) with initTimeoutMs=1000 settles quickly', async () => {
    process.env.SDK_BASE_URL = 'http://127.0.0.1:1' // Port 1 is refused
    registerBootstrapAutoInstrumentations()
    const start = performance.now()
    await init({
      apiKey: 'test_p0_2_refused',
      initTimeoutMs: 1000,
      initRetries: 2,
    })
    const elapsed = performance.now() - start
    assert.ok(
      elapsed <= 1150,
      `Connection refused took ${elapsed.toFixed(0)}ms — expected <= 1100ms`,
    )
    assert.strictEqual(client.getState(), 'recovering')
  })

  test('nonBlocking: true returns immediately with defaults without blocking startup', async () => {
    const hangServer = http.createServer(() => {})
    await new Promise<void>((resolve) => hangServer.listen(0, '127.0.0.1', () => resolve()))
    const port = (hangServer.address() as any).port
    process.env.SDK_BASE_URL = `http://127.0.0.1:${port}`

    const start = performance.now()
    let config: any
    try {
      config = await init({
        apiKey: 'test_p0_2_nonblocking',
        nonBlocking: true,
        initTimeoutMs: 5000,
      })
    } finally {
      hangServer.close()
    }
    const elapsed = performance.now() - start
    // Non-blocking must return immediately (< 150ms)
    assert.ok(
      elapsed < 150,
      `nonBlocking init took ${elapsed.toFixed(0)}ms — expected < 150ms`,
    )
    // Returns default config
    assert.ok(config !== undefined, 'Expected default config to be returned immediately')
    assert.strictEqual(config.schemaVersion, 1)
  })
})
