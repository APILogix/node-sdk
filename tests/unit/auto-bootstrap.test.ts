import { describe, it, afterEach, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import '../../src/register.js'
import { init, shutdown } from '../../src/index.js'
import { TEST_REMOTE_CONFIG } from '../fixtures/remote-config.js'

const originalFetch = globalThis.fetch
const instrumentationGuard = Symbol.for('pulse-sdk.auto-instrumentation.registered')
const bootstrapGuard = Symbol.for('pulse-sdk.auto-instrumentation.bootstrap')

describe('auto-instrumentation bootstrap', () => {
  const __origPulseBaseUrl = process.env['PULSE_BASE_URL']
  beforeEach(() => { process.env['PULSE_BASE_URL'] = 'http://localhost:8000' })
  afterEach(() => { if (__origPulseBaseUrl === undefined) delete process.env['PULSE_BASE_URL']; else process.env['PULSE_BASE_URL'] = __origPulseBaseUrl })

  afterEach(async () => {
    globalThis.fetch = originalFetch
    await shutdown(2_000)
  })

  it('registers module-load hooks on normal SDK import and rebuilds them from remote config during init', async () => {
    const globalState = globalThis as typeof globalThis & Record<symbol, unknown>

    if (!globalState[instrumentationGuard]) {
      const { registerBootstrapAutoInstrumentations } = await import('../../src/instrumentation/auto-instrument.js')
      registerBootstrapAutoInstrumentations()
    }

    assert.equal(globalState[instrumentationGuard], true, 'SDK import should install auto-instrumentation hooks immediately')
    assert.equal(globalState[bootstrapGuard], true, 'pre-init hooks should be marked as bootstrap hooks')

    globalThis.fetch = (async (url: any) => {
      if (String(url).includes('/v1/init')) {
        return new Response(
          JSON.stringify({
            success: true,
            projectId: 'bootstrap-project',
            environment: 'test',
            release: '1.0.0',
            config: {
              ...TEST_REMOTE_CONFIG,
              sdk: {
                ...TEST_REMOTE_CONFIG.sdk,
                projectId: 'bootstrap-project',
                environment: 'test',
                release: '1.0.0',
              },
              features: {
                ...TEST_REMOTE_CONFIG.features,
                tracing: true,
                requestCapture: true,
              },
              sampling: {
                ...TEST_REMOTE_CONFIG.sampling,
                traces: 1,
                spans: 1,
                requests: 1,
              },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
    }) as any

    const config = await init({ apiKey: 'test-bootstrap-key', initTimeoutMs: 15_000, offlineQueue: false })

    assert.equal(config?.sdk.projectId, 'bootstrap-project')
    assert.equal(globalState[instrumentationGuard], true, 'remote-config registration should remain active after init')
    assert.equal(globalState[bootstrapGuard], undefined, 'bootstrap marker should be cleared after remote-config rebuild')
  })
})
