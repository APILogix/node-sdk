import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  PRODUCTION_INGEST_ORIGIN,
  BACKEND_BASE_URL,
  resolveApiBaseUrl,
  resetMissingIngestOriginLog,
} from '../../src/constants/defaults.js'
import { init } from '../../src/core/init.js'
import { shutdown } from '../../src/core/lifecycle.js'
import { RemoteConfigClient } from '../../src/core/remote-config-client.js'
import { TransportRouter } from '../../src/transport/transport-router.js'
import { client } from '../../src/core/client.js'
import { setLogger } from '../../src/utils/logger.js'

const VERIFY_SCRIPT_URL = pathToFileURL(path.resolve(process.cwd(), 'scripts/verify-release-config.mjs')).href
const ENDPOINT_ENV_VARS = [
  'LYNKTRACE_ENDPOINT',
  'LYNKTRACE_API_URL',
  'LYNKTRACE_BASE_URL',
  'PULSE_ENDPOINT',
  'PULSE_API_URL',
  'PULSE_BASE_URL',
  'SDK_ENDPOINT',
  'API_BASE_URL',
  'SDK_BASE_URL',
] as const

describe('PRODUCTION_INGEST_ORIGIN and release-config verification', () => {
  const savedEnv: Record<string, string | undefined> = {}
  let originalFetch: typeof globalThis.fetch

  beforeEach(() => {
    originalFetch = globalThis.fetch
    for (const key of ENDPOINT_ENV_VARS) {
      savedEnv[key] = process.env[key]
      delete process.env[key]
    }
    resetMissingIngestOriginLog()
  })

  afterEach(async () => {
    globalThis.fetch = originalFetch
    setLogger(null)
    resetMissingIngestOriginLog()
    for (const key of ENDPOINT_ENV_VARS) {
      if (savedEnv[key] === undefined) delete process.env[key]
      else process.env[key] = savedEnv[key]
    }
    await shutdown(1000)
  })

  it('ships PRODUCTION_INGEST_ORIGIN empty and never defaults resolveApiBaseUrl() to localhost', () => {
    assert.equal(PRODUCTION_INGEST_ORIGIN, '')
    assert.equal(BACKEND_BASE_URL, '')
    assert.equal(resolveApiBaseUrl(), '')
  })

  it('allows localhost only via an explicit scoped env override (e.g. PULSE_BASE_URL)', () => {
    process.env['PULSE_BASE_URL'] = 'http://localhost:8000'
    assert.equal(resolveApiBaseUrl(), 'http://localhost:8000')
  })

  it('logs one error once, disables transport, never hits localhost, and never throws when ingest origin is empty', async () => {
    const errors: string[] = []
    let fetchCalls = 0
    globalThis.fetch = async () => {
      fetchCalls++
      throw new Error('fetch must not be called when ingest origin is empty')
    }
    setLogger({
      debug: () => {},
      info: () => {},
      warn: () => {},
      error: (msg: string) => { errors.push(msg) },
    })

    const res1 = await init({ apiKey: 'test-missing-origin-key', handleSignals: false })
    const res2 = await init({ apiKey: 'test-missing-origin-key', handleSignals: false })

    assert.equal(res1, undefined)
    assert.equal(res2, undefined)
    assert.equal(fetchCalls, 0, 'init() must never call fetch or fall back to localhost')
    assert.equal(client.getState(), 'disabled')
    assert.equal(TransportRouter.getInstance(), null)
    const missingOriginErrors = errors.filter(m => m.includes('no ingest origin configured; transport disabled'))
    assert.equal(missingOriginErrors.length, 1, `expected exactly one error log, got: ${JSON.stringify(errors)}`)

    // Direct RemoteConfigClient construction without baseUrl also never throws and never logs twice
    const rc = new RemoteConfigClient({ apiKey: 'test-missing-origin-key', fetchImpl: globalThis.fetch })
    await assert.rejects(() => rc.initialize(), /no ingest origin configured; transport disabled/)
    assert.equal(fetchCalls, 0)
    assert.equal(errors.filter(m => m.includes('no ingest origin configured; transport disabled')).length, 1)
  })

  it('assertReleaseOrigin accepts a valid bare HTTPS origin and rejects empty, localhost, port 0, http, and path inputs', async () => {
    const { assertReleaseOrigin, validateReleaseConfig } = await import(VERIFY_SCRIPT_URL) as {
      assertReleaseOrigin: (label: string, value: string) => URL
      validateReleaseConfig: (defaultsTs: string, built: Record<string, unknown>) => { prodOrigin: string; routeCount: number }
    }

    // Valid bare HTTPS origin (sample placeholder domain, no real network call)
    assert.equal(assertReleaseOrigin('PRODUCTION_INGEST_ORIGIN', 'https://ingest.example.test').origin, 'https://ingest.example.test')
    assert.equal(assertReleaseOrigin('PRODUCTION_INGEST_ORIGIN', 'https://ingest.example.test:8443').origin, 'https://ingest.example.test:8443')

    // Invalid inputs
    const badInputs = [
      '',
      '   ',
      'http://localhost:8000',
      'https://localhost',
      'https://localhost:8443',
      'https://127.0.0.1',
      'https://[::1]',
      'https://ingest.example.test:0',
      'https://ingest.example.test:00',
      'http://ingest.example.test',
      'https://ingest.example.test/api',
      'https://ingest.example.test/',
      'https://ingest.example.test?foo=bar',
      'https://ingest.example.test#frag',
    ]
    for (const bad of badInputs) {
      assert.throws(() => assertReleaseOrigin('PRODUCTION_INGEST_ORIGIN', bad), `expected failure for '${bad}'`)
    }

    // validateReleaseConfig rejects empty PRODUCTION_INGEST_ORIGIN and accepts a valid sample origin + resolved routes
    const sampleOrigin = 'https://ingest.example.test'
    const sampleRoutes = {
      traces: { url: `${sampleOrigin}/api/v1/traces` },
      requests: { url: `${sampleOrigin}/api/v1/requests` },
      spans: { url: `${sampleOrigin}/api/v1/spans` },
      errors: { url: `${sampleOrigin}/api/v1/errors` },
      metrics: { url: `${sampleOrigin}/api/v1/metrics` },
      logs: { url: `${sampleOrigin}/api/v1/logs` },
      profiles: { url: `${sampleOrigin}/api/v1/profiles` },
      events: { url: `${sampleOrigin}/api/v1/events` },
      crons: { url: `${sampleOrigin}/api/v1/checkins` },
    }
    assert.deepEqual(
      validateReleaseConfig(`export const PRODUCTION_INGEST_ORIGIN = '${sampleOrigin}'`, {
        PRODUCTION_INGEST_ORIGIN: sampleOrigin,
        BACKEND_BASE_URL: sampleOrigin,
        DEFAULT_TRANSPORT_ROUTES: sampleRoutes,
      }),
      { prodOrigin: sampleOrigin, routeCount: 9 },
    )
    assert.throws(() =>
      validateReleaseConfig("export const PRODUCTION_INGEST_ORIGIN = ''", {
        PRODUCTION_INGEST_ORIGIN: '',
        BACKEND_BASE_URL: '',
        DEFAULT_TRANSPORT_ROUTES: sampleRoutes,
      }),
    )
  })
})
