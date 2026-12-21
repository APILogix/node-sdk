import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import http from 'node:http'
import {
  DEFAULT_ACTIVATE_TIMEOUT_MS,
  MIN_ACTIVATE_TIMEOUT_MS,
  MAX_ACTIVATE_TIMEOUT_MS,
  resolveActivateTimeoutMs,
} from '../../src/core/init.js'
import { init, shutdown, getHealth } from '../../src/index.js'
import { client } from '../../src/core/client.js'
import { persistentStorage } from '../../src/storage/persistent-storage.js'
import { TransportRouter } from '../../src/transport/transport-router.js'
import { setLogLevel } from '../../src/utils/logger.js'
import { TEST_REMOTE_CONFIG } from '../fixtures/remote-config.js'

const origFetch = globalThis.fetch
const origPulseBaseUrl = process.env['PULSE_BASE_URL']
const EXIT_OVERHEAD_LIMIT_MS = 250

function makeInitResponse(): Response {
  return new Response(
    JSON.stringify({
      success: true,
      ...TEST_REMOTE_CONFIG.sdk,
      config: structuredClone(TEST_REMOTE_CONFIG),
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  )
}

function runChild(
  script: string,
  env: Record<string, string | undefined>,
  timeoutMs = 12_000,
): Promise<{ code: number | null; stdout: string; stderr: string; exitAfterDoneMs: number }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
      cwd: process.cwd(),
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    let doneAtNs: bigint | null = null
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new Error(`child hung past ${timeoutMs}ms\nstdout=${stdout}\nstderr=${stderr}`))
    }, timeoutMs)
    child.stdout.on('data', chunk => {
      stdout += String(chunk)
      if (doneAtNs === null && stdout.includes('WORK_DONE')) {
        doneAtNs = process.hrtime.bigint()
      }
    })
    child.stderr.on('data', chunk => { stderr += String(chunk) })
    child.on('error', err => { clearTimeout(timer); reject(err) })
    child.on('exit', code => {
      clearTimeout(timer)
      const exitAfterDoneMs = doneAtNs !== null
        ? Number(process.hrtime.bigint() - doneAtNs) / 1e6
        : Number.NaN
      resolve({ code, stdout, stderr, exitAfterDoneMs })
    })
  })
}

async function measureBaselineExitMs(): Promise<number> {
  const samples: number[] = []
  for (let i = 0; i < 3; i++) {
    const res = await runChild(`
      await Promise.resolve();
      process.stdout.write('WORK_DONE\\n');
    `, {})
    assert.equal(res.code, 0, res.stderr)
    assert.ok(Number.isFinite(res.exitAfterDoneMs), `missing baseline WORK_DONE marker: ${res.stdout}`)
    samples.push(res.exitAfterDoneMs)
  }
  samples.sort((a, b) => a - b)
  return samples[1]!
}

describe('activateSDK() overall timeout (fail-open)', () => {
  beforeEach(() => {
    process.env['PULSE_BASE_URL'] = 'http://localhost:8000'
    setLogLevel('warning')
  })

  afterEach(async () => {
    globalThis.fetch = origFetch
    if (origPulseBaseUrl === undefined) delete process.env['PULSE_BASE_URL']
    else process.env['PULSE_BASE_URL'] = origPulseBaseUrl
    await shutdown(1_000)
  })

  it('defaults to 30,000ms and clamps caller values strictly into [5,000..120,000]', () => {
    assert.equal(DEFAULT_ACTIVATE_TIMEOUT_MS, 30_000)
    assert.equal(MIN_ACTIVATE_TIMEOUT_MS, 5_000)
    assert.equal(MAX_ACTIVATE_TIMEOUT_MS, 120_000)
    assert.equal(resolveActivateTimeoutMs(undefined), 30_000)
    assert.equal(resolveActivateTimeoutMs(Number.NaN), 30_000)
    assert.equal(resolveActivateTimeoutMs(0), 5_000)
    assert.equal(resolveActivateTimeoutMs(1_000), 5_000)
    assert.equal(resolveActivateTimeoutMs(4_999), 5_000)
    assert.equal(resolveActivateTimeoutMs(12_345.9), 12_345)
    assert.equal(resolveActivateTimeoutMs(999_999), 120_000)
  })

  it('isolates a plugin setup() that never resolves so the host keeps running', async () => {
    globalThis.fetch = (async () => makeInitResponse()) as typeof fetch

    const start = performance.now()
    const resolved = await init({
      apiKey: 'test-hanging-plugin-key',
      initTimeoutMs: 500,
      activateTimeoutMs: 5_000,
      initRetries: 0,
      handleSignals: false,
      offlineQueue: false,
      plugins: [
        {
          meta: { name: 'never-resolving-plugin', version: '1.0.0' },
          setup() {
            return new Promise<void>(() => {})
          },
        },
      ],
    })
    const elapsed = performance.now() - start

    assert.ok(resolved !== undefined, 'SDK continues without stuck plugin once plugin budget fires')
    assert.equal(client.initialized, true)
    assert.equal(client.plugins.length, 0, 'stuck plugin must be unregistered')
    assert.ok(elapsed >= 900 && elapsed < 4_500, `expected plugin timeout around 1s, got ${elapsed.toFixed(0)}ms`)
  })

  it('clamps activateTimeoutMs to 5,000ms, fails open once with warning, disables telemetry, and never aborts /v1/init signal', { timeout: 15_000 }, async t => {
    globalThis.fetch = (async (_url, reqInit) => {
      if (reqInit?.signal) {
        reqInit.signal.addEventListener('abort', () => {
          abortCount++
        })
      }
      return makeInitResponse()
    }) as typeof fetch

    let abortCount = 0
    const stderrChunks: string[] = []
    const origStderrWrite = process.stderr.write.bind(process.stderr)
    process.stderr.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
      stderrChunks.push(String(chunk))
      return (origStderrWrite as (...args: unknown[]) => boolean)(chunk, ...rest)
    }) as typeof process.stderr.write
    t.after(() => {
      process.stderr.write = origStderrWrite as typeof process.stderr.write
    })

    // Hang local activation past initTimeoutMs without touching /v1/init.
    t.mock.method(persistentStorage, 'init', () => new Promise<never>(() => {}))

    const start = performance.now()
    const resolved = await init({
      apiKey: 'test-activate-hang-key',
      initTimeoutMs: 500,
      activateTimeoutMs: 1_000, // clamped up to 5,000ms
      initRetries: 0,
      handleSignals: false,
      offlineQueue: { enabled: true },
    })
    const elapsed = performance.now() - start

    assert.equal(resolved, undefined, 'expired activation must fail open and return undefined')
    assert.equal(client.getState(), 'disabled', 'expired activation must disable telemetry')
    assert.equal(abortCount, 0, '/v1/init AbortSignal must not abort on activation timeout')
    assert.ok(elapsed >= 4_800, `expected clamped 5,000ms floor (not raw 1,000ms), elapsed=${elapsed.toFixed(0)}ms`)
    assert.ok(elapsed < 8_000, `expected activation timeout promptly after 5,000ms, elapsed=${elapsed.toFixed(0)}ms`)
    const activationWarnings = stderrChunks.join('').split('\n').filter(line => line.includes('Local telemetry activation timed out'))
    assert.equal(activationWarnings.length, 1, `expected exactly one activation-timeout warning, got ${activationWarnings.length}`)
  })

  it('does not cut off a slow-but-finishing activation (~2s) even when initTimeoutMs is 250ms', { timeout: 10_000 }, async t => {
    let abortCount = 0
    globalThis.fetch = (async (_url, reqInit) => {
      if (reqInit?.signal) {
        reqInit.signal.addEventListener('abort', () => {
          abortCount++
        })
      }
      return makeInitResponse()
    }) as typeof fetch

    let finished = false
    t.mock.method(persistentStorage, 'init', async () => {
      await new Promise(resolve => setTimeout(resolve, 2_000))
      finished = true
      return []
    })

    const start = performance.now()
    const resolved = await init({
      apiKey: 'test-slow-2s-activation-key',
      initTimeoutMs: 250,
      activateTimeoutMs: 10_000,
      initRetries: 0,
      handleSignals: false,
      offlineQueue: { enabled: true },
    })
    const elapsed = performance.now() - start

    assert.equal(finished, true, '2s local activation must finish')
    assert.ok(resolved !== undefined, '2s activation must not be cut off by initTimeoutMs or activateTimeoutMs')
    assert.equal(client.initialized, true)
    assert.equal(abortCount, 0, '/v1/init AbortSignal must not abort during slow activation')
    assert.ok(elapsed >= 1_900, `expected >= 1,900ms, got ${elapsed.toFixed(0)}ms`)
  })

  it('aborts /v1/init signal exactly once (no double abort) when /v1/init hangs', async () => {
    let abortCount = 0
    globalThis.fetch = (async (_url, reqInit) =>
      new Promise<Response>((_resolve, reject) => {
        const signal = reqInit?.signal
        if (signal) {
          signal.addEventListener('abort', () => {
            abortCount++
            reject(new DOMException('aborted', 'AbortError'))
          })
        }
      })) as typeof fetch

    const resolved = await init({
      apiKey: 'test-no-double-abort-key',
      initTimeoutMs: 200,
      activateTimeoutMs: 5_000,
      initRetries: 0,
      handleSignals: false,
      offlineQueue: false,
    })

    assert.equal(resolved, undefined)
    assert.equal(client.getState(), 'recovering')
    assert.equal(abortCount, 1, `expected /v1/init AbortSignal to fire exactly once, got ${abortCount}`)
  })

  it('clears activateTimeoutMs timer and exits within 250ms of no-SDK baseline on expiry and normal finish', { timeout: 25_000 }, async () => {
    const baselineMs = await measureBaselineExitMs()
    const server = http.createServer((req, res) => {
      const addr = server.address() as { port: number }
      const base = `http://127.0.0.1:${addr.port}`
      if (req.url === '/v1/init') {
        const routes = Object.fromEntries(
          Object.entries(TEST_REMOTE_CONFIG.transport.routes).map(([k, r]) => [
            k,
            { ...r, url: `${base}/api/v1/${k === 'crons' ? 'checkins' : k}`, batchSize: 2000, flushIntervalMs: 30_000 },
          ]),
        )
        res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'close' })
        res.end(JSON.stringify({
          success: true,
          ...TEST_REMOTE_CONFIG.sdk,
          config: {
            ...TEST_REMOTE_CONFIG,
            features: { ...TEST_REMOTE_CONFIG.features, profiling: false, metrics: false, runtimeMetrics: false, eventLoopMonitoring: false, gcMonitoring: false },
            transport: { ...TEST_REMOTE_CONFIG.transport, routes },
          },
        }))
        return
      }
      req.resume()
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'close' })
        res.end(JSON.stringify({ accepted: true }))
      })
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()))
    const port = (server.address() as { port: number }).port
    try {
      const normalRes = await runChild(`
        import { init, shutdown } from './dist/index.js';
        const cfg = await init({
          apiKey: 'test-activate-normal-exit',
          initTimeoutMs: 5000,
          activateTimeoutMs: 30000,
          initRetries: 0,
          handleSignals: false,
          offlineQueue: false,
        });
        if (!cfg) process.exit(90);
        await shutdown(1000);
        process.stdout.write('WORK_DONE\\n');
      `, { PULSE_BASE_URL: `http://127.0.0.1:${port}` })
      assert.equal(normalRes.code, 0, normalRes.stderr)
      const normalOverhead = normalRes.exitAfterDoneMs - baselineMs
      assert.ok(
        normalOverhead <= EXIT_OVERHEAD_LIMIT_MS,
        `normal activateSDK exit overhead ${normalOverhead.toFixed(1)}ms exceeded ${EXIT_OVERHEAD_LIMIT_MS}ms (sdk=${normalRes.exitAfterDoneMs.toFixed(1)}ms, baseline=${baselineMs.toFixed(1)}ms)`,
      )

      const hangRes = await runChild(`
        import { init } from './dist/index.js';
        import { persistentStorage } from './dist/storage/persistent-storage.js';
        persistentStorage.init = () => new Promise(() => {});
        const cfg = await init({
          apiKey: 'test-activate-hang-exit',
          initTimeoutMs: 500,
          activateTimeoutMs: 5000,
          initRetries: 0,
          handleSignals: false,
          offlineQueue: { enabled: true },
        });
        if (cfg !== undefined) process.exit(91);
        process.stdout.write('WORK_DONE\\n');
      `, { PULSE_BASE_URL: `http://127.0.0.1:${port}` }, 12_000)
      assert.equal(hangRes.code, 0, hangRes.stderr)
      const hangOverhead = hangRes.exitAfterDoneMs - baselineMs
      assert.ok(
        hangOverhead <= EXIT_OVERHEAD_LIMIT_MS,
        `expired activateSDK exit overhead ${hangOverhead.toFixed(1)}ms exceeded ${EXIT_OVERHEAD_LIMIT_MS}ms (sdk=${hangRes.exitAfterDoneMs.toFixed(1)}ms, baseline=${baselineMs.toFixed(1)}ms)`,
      )
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  })

  it('keeps state disabled, shuts down late TransportRouter, clears plugins, and allows a later init()', { timeout: 15_000 }, async t => {
    globalThis.fetch = (async () => makeInitResponse()) as typeof fetch

    let releaseLateRouter!: () => void
    let lateShutdownCalls = 0
    const origInitialize = TransportRouter.initialize.bind(TransportRouter)
    let intercept = true
    t.mock.method(TransportRouter, 'initialize', async (...args: Parameters<typeof TransportRouter.initialize>) => {
      if (!intercept) return origInitialize(...args)
      await new Promise<void>(resolve => { releaseLateRouter = resolve })
      const fakeRouter = {
        disable() {},
        enable() {},
        getHealth() { return { routes: {} } },
        async flushAll() {},
        async shutdown() { lateShutdownCalls++; return [] },
      }
      return fakeRouter as unknown as TransportRouter
    })

    const resolved = await init({
      apiKey: 'test-late-resolve-key',
      initTimeoutMs: 500,
      activateTimeoutMs: 1_000, // clamped to 5,000ms
      initRetries: 0,
      handleSignals: false,
      offlineQueue: false,
      plugins: [{ meta: { name: 'reusable-plugin', version: '1.0.0' }, async setup() {} }],
    })

    assert.equal(resolved, undefined)
    assert.equal(client.getState(), 'disabled')
    assert.equal(client.getDisabledReason(), 'disabled: activation-timeout')
    assert.equal(getHealth().disabledReason, 'disabled: activation-timeout')
    assert.equal(client.plugins.length, 0, 'plugins must be cleared on activation timeout')

    // Release the late TransportRouter.initialize() AFTER timeout fired.
    releaseLateRouter()
    await new Promise(resolve => setTimeout(resolve, 50))

    assert.equal(lateShutdownCalls, 1, 'late-resolving TransportRouter must be shut down immediately')
    assert.equal(client.getState(), 'disabled', 'state must remain disabled after late resolve')
    assert.equal(client.getDisabledReason(), 'disabled: activation-timeout')
    assert.equal(getHealth().disabledReason, 'disabled: activation-timeout')
    assert.equal(TransportRouter.getInstance(), null, 'no live TransportRouter may remain')
    assert.equal(client.initialized, false)

    // A subsequent init() with the same plugin name must succeed cleanly.
    intercept = false
    const second = await init({
      apiKey: 'test-late-resolve-key',
      initTimeoutMs: 2_000,
      activateTimeoutMs: 10_000,
      initRetries: 0,
      handleSignals: false,
      offlineQueue: false,
      plugins: [{ meta: { name: 'reusable-plugin', version: '1.0.0' }, async setup() {} }],
    })
    assert.ok(second !== undefined, 'subsequent init() must succeed after activation timeout')
    assert.equal(client.initialized, true)
    assert.equal(client.getDisabledReason(), null)
    assert.equal(getHealth().disabledReason, null)
  })

  it('causes zero unhandledRejection events when activateSDK() rejects after timeout', { timeout: 15_000 }, async t => {
    globalThis.fetch = (async () => makeInitResponse()) as typeof fetch

    let rejectLate!: (err: Error) => void
    t.mock.method(persistentStorage, 'init', () => new Promise<never>((_resolve, reject) => {
      rejectLate = reject
    }))

    let unhandledCount = 0
    const onUnhandled = () => { unhandledCount++ }
    process.on('unhandledRejection', onUnhandled)
    t.after(() => { process.removeListener('unhandledRejection', onUnhandled) })

    const resolved = await init({
      apiKey: 'test-late-reject-key',
      initTimeoutMs: 500,
      activateTimeoutMs: 1_000, // clamped to 5,000ms
      initRetries: 0,
      handleSignals: false,
      offlineQueue: { enabled: true },
    })

    assert.equal(resolved, undefined)
    assert.equal(client.getState(), 'disabled')
    assert.equal(getHealth().disabledReason, 'disabled: activation-timeout')

    rejectLate(new Error('late activation boom'))
    await new Promise(resolve => setTimeout(resolve, 100))

    assert.equal(unhandledCount, 0, 'late rejection must not emit unhandledRejection')
    assert.equal(client.getState(), 'disabled')
    assert.equal(getHealth().disabledReason, 'disabled: activation-timeout')
  })

  it('exposes disabledReason for missing-origin and init-timeout via client and getHealth()', async () => {
    // 1. missing-origin (PRODUCTION_INGEST_ORIGIN is empty in this build)
    delete process.env['PULSE_BASE_URL']
    const savedEnv: Record<string, string | undefined> = {}
    for (const key of ['LYNKTRACE_ENDPOINT', 'LYNKTRACE_API_URL', 'LYNKTRACE_BASE_URL', 'PULSE_ENDPOINT', 'PULSE_API_URL', 'SDK_ENDPOINT', 'API_BASE_URL', 'SDK_BASE_URL']) {
      savedEnv[key] = process.env[key]
      delete process.env[key]
    }
    try {
      const missingRes = await init({
        apiKey: 'test-missing-origin-reason',
        initRetries: 0,
        handleSignals: false,
        offlineQueue: false,
      })
      assert.equal(missingRes, undefined)
      assert.equal(client.getState(), 'disabled')
      assert.equal(client.getDisabledReason(), 'disabled: missing-origin')
      assert.equal(getHealth().disabledReason, 'disabled: missing-origin')
    } finally {
      for (const [k, v] of Object.entries(savedEnv)) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
    }

    // 2. init-timeout
    process.env['PULSE_BASE_URL'] = 'http://localhost:8000'
    globalThis.fetch = (async (_url, reqInit) =>
      new Promise<Response>((_resolve, reject) => {
        reqInit?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true })
      })) as typeof fetch
    const timeoutRes = await init({
      apiKey: 'test-init-timeout-reason',
      initTimeoutMs: 200,
      initRetries: 0,
      handleSignals: false,
      offlineQueue: false,
    })
    assert.equal(timeoutRes, undefined)
    assert.equal(client.getState(), 'recovering')
    assert.equal(client.getDisabledReason(), 'disabled: init-timeout')
    assert.equal(getHealth().disabledReason, 'disabled: init-timeout')
  })
})
