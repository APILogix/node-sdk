import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import http from 'node:http'
import { init, shutdown } from '../../src/index.js'
import { client } from '../../src/core/client.js'
import { registerBootstrapAutoInstrumentations } from '../../src/instrumentation/auto-instrument.js'
import { TEST_REMOTE_CONFIG } from '../fixtures/remote-config.js'

const origFetch = globalThis.fetch
const origPulseBaseUrl = process.env['PULSE_BASE_URL']
const EXIT_OVERHEAD_LIMIT_MS = 250

function runChild(
  script: string,
  env: Record<string, string | undefined>,
  timeoutMs = 8_000,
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

describe('initTimeoutMs scoped strictly to /v1/init request', () => {
  beforeEach(() => {
    process.env['PULSE_BASE_URL'] = 'http://localhost:8000'
  })

  afterEach(async () => {
    globalThis.fetch = origFetch
    if (origPulseBaseUrl === undefined) delete process.env['PULSE_BASE_URL']
    else process.env['PULSE_BASE_URL'] = origPulseBaseUrl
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

  it('cleans up timers and exits within 250ms of baseline after slow activateSDK and after /v1/init timeout', async () => {
    const baselineMs = await measureBaselineExitMs()

    let mode: 'fast' | 'hang' = 'fast'
    const heldSockets = new Set<import('node:net').Socket>()
    const server = http.createServer((req, res) => {
      if (req.url === '/v1/init' && mode === 'hang') {
        req.resume()
        return
      }
      const addr = server.address() as { port: number }
      const base = `http://127.0.0.1:${addr.port}`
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
    })
    server.on('connection', sock => {
      heldSockets.add(sock)
      sock.on('close', () => heldSockets.delete(sock))
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()))
    const port = (server.address() as { port: number }).port
    try {
      const slowActivateRes = await runChild(`
        import { init, shutdown } from './dist/index.js';
        const cfg = await init({
          apiKey: 'test-slow-activate-exit',
          initTimeoutMs: 250,
          initRetries: 0,
          handleSignals: false,
          offlineQueue: false,
          plugins: [{
            meta: { name: 'slow-exit-plugin', version: '1.0.0' },
            async setup() { await new Promise(r => setTimeout(r, 450)); },
          }],
        });
        if (!cfg) process.exit(90);
        await shutdown(1000);
        process.stdout.write('WORK_DONE\\n');
      `, { PULSE_BASE_URL: `http://127.0.0.1:${port}` })
      assert.equal(slowActivateRes.code, 0, slowActivateRes.stderr)
      const slowOverhead = slowActivateRes.exitAfterDoneMs - baselineMs
      assert.ok(
        slowOverhead <= EXIT_OVERHEAD_LIMIT_MS,
        `slow activateSDK exit overhead ${slowOverhead.toFixed(1)}ms exceeded ${EXIT_OVERHEAD_LIMIT_MS}ms (sdk=${slowActivateRes.exitAfterDoneMs.toFixed(1)}ms, baseline=${baselineMs.toFixed(1)}ms)`,
      )

      mode = 'hang'
      const hangInitRes = await runChild(`
        import { init } from './dist/index.js';
        const cfg = await init({
          apiKey: 'test-hang-init-exit',
          initTimeoutMs: 200,
          initRetries: 0,
          handleSignals: false,
          offlineQueue: false,
        });
        if (cfg !== undefined) process.exit(91);
        process.stdout.write('WORK_DONE\\n');
      `, { PULSE_BASE_URL: `http://127.0.0.1:${port}` })
      assert.equal(hangInitRes.code, 0, hangInitRes.stderr)
      const hangOverhead = hangInitRes.exitAfterDoneMs - baselineMs
      assert.ok(
        hangOverhead <= EXIT_OVERHEAD_LIMIT_MS,
        `/v1/init timeout exit overhead ${hangOverhead.toFixed(1)}ms exceeded ${EXIT_OVERHEAD_LIMIT_MS}ms (sdk=${hangInitRes.exitAfterDoneMs.toFixed(1)}ms, baseline=${baselineMs.toFixed(1)}ms)`,
      )
    } finally {
      for (const sock of heldSockets) sock.destroy()
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  })
})
