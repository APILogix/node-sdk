import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { init, shutdown } from '../../src/index.js'
import { client } from '../../src/core/client.js'
import { registerBootstrapAutoInstrumentations } from '../../src/instrumentation/auto-instrument.js'
import { TEST_REMOTE_CONFIG } from '../fixtures/remote-config.js'

const origFetch = globalThis.fetch

describe('initTimeoutMs scoped strictly to /v1/init request', () => {
  afterEach(async () => {
    globalThis.fetch = origFetch
    await shutdown(1_000)
  })

  it('does not abort local activateSDK() when /v1/init completes within initTimeoutMs', async () => {
    registerBootstrapAutoInstrumentations()
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          success: true,
          ...TEST_REMOTE_CONFIG.sdk,
          config: structuredClone(TEST_REMOTE_CONFIG),
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )) as typeof fetch

    let setupFinished = false
    const start = performance.now()
    const resolved = await init({
      apiKey: 'test-init-timeout-scope-key',
      initTimeoutMs: 200,
      initRetries: 0,
      handleSignals: false,
      offlineQueue: false,
      plugins: [
        {
          meta: { name: 'slow-activation-plugin', version: '1.0.0' },
          async setup() {
            await new Promise(resolve => setTimeout(resolve, 400))
            setupFinished = true
          },
        },
      ],
    })
    const elapsed = performance.now() - start

    assert.equal(setupFinished, true, 'slow local plugin setup inside activateSDK must finish')
    assert.ok(elapsed >= 350, `expected activation to take >= 350ms, took ${elapsed.toFixed(0)}ms`)
    assert.ok(resolved !== undefined, 'init must succeed when /v1/init responded inside initTimeoutMs')
    assert.equal(client.initialized, true, 'SDK must remain initialized after slow activateSDK')
  })

  it('still times out and enters recovering when /v1/init itself hangs past initTimeoutMs', async () => {
    registerBootstrapAutoInstrumentations()
    globalThis.fetch = (async (_url, reqInit) =>
      new Promise<Response>((_resolve, reject) => {
        const signal = reqInit?.signal
        if (signal) {
          signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true })
        }
      })) as typeof fetch

    const start = performance.now()
    const resolved = await init({
      apiKey: 'test-init-timeout-hang-key',
      initTimeoutMs: 200,
      initRetries: 0,
      handleSignals: false,
      offlineQueue: false,
    })
    const elapsed = performance.now() - start

    assert.equal(resolved, undefined, 'hanging /v1/init must return undefined')
    assert.equal(client.getState(), 'recovering', 'hanging /v1/init must enter recovering state')
    assert.ok(elapsed < 1_000, `expected hanging /v1/init to settle promptly, took ${elapsed.toFixed(0)}ms`)
  })
})
