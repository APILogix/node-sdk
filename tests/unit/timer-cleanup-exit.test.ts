import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import http from 'node:http'
import { TEST_REMOTE_CONFIG } from '../fixtures/remote-config.js'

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

function assertExitOverheadWithinLimit(
  sdkExitAfterDoneMs: number,
  baselineExitAfterDoneMs: number,
  limitMs = EXIT_OVERHEAD_LIMIT_MS,
  label = 'child process',
): void {
  assert.ok(Number.isFinite(sdkExitAfterDoneMs), `${label}: missing finite SDK exit time`)
  assert.ok(Number.isFinite(baselineExitAfterDoneMs), `${label}: missing finite baseline exit time`)
  const overheadMs = sdkExitAfterDoneMs - baselineExitAfterDoneMs
  assert.ok(
    overheadMs <= limitMs,
    `${label}: expected exit overhead vs baseline <= ${limitMs}ms, got ${overheadMs.toFixed(1)}ms (sdk=${sdkExitAfterDoneMs.toFixed(1)}ms, baseline=${baselineExitAfterDoneMs.toFixed(1)}ms)`,
  )
}

describe('Item 2: ref-d deadline timers clear cleanly without delaying exit', () => {
  it('exits within 250ms of no-SDK baseline after init() and flush(5000) complete', async () => {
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
          projectId: TEST_REMOTE_CONFIG.sdk.projectId,
          environment: TEST_REMOTE_CONFIG.sdk.environment,
          release: TEST_REMOTE_CONFIG.sdk.release,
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
      const res = await runChild(`
        import { init, flush, captureMessage } from './dist/index.js';
        const cfg = await init({ apiKey: 'test-exit-overhead', initTimeoutMs: 5000, handleSignals: false });
        if (!cfg) process.exit(90);
        captureMessage('exit-overhead-check');
        await flush(5000);
        process.stdout.write('WORK_DONE\\n');
      `, { PULSE_BASE_URL: `http://127.0.0.1:${port}` })
      assert.equal(res.code, 0, res.stderr)
      assert.ok(Number.isFinite(res.exitAfterDoneMs), `missing WORK_DONE marker: ${res.stdout}`)
      assertExitOverheadWithinLimit(res.exitAfterDoneMs, baselineMs, EXIT_OVERHEAD_LIMIT_MS, 'init()+flush(5000)')
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  })

  it('cancels retry backoff delay immediately when init() hits its deadline', async () => {
    const baselineMs = await measureBaselineExitMs()
    const server = http.createServer((req, res) => {
      req.resume()
      req.on('end', () => {
        res.writeHead(503, { 'Content-Type': 'application/json', Connection: 'close' })
        res.end(JSON.stringify({ error: 'retry me' }))
      })
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()))
    const port = (server.address() as { port: number }).port
    try {
      const res = await runChild(`
        import { init } from './dist/index.js';
        await init({ apiKey: 'test-delay-abort', initTimeoutMs: 250, initRetries: 3, handleSignals: false });
        process.stdout.write('WORK_DONE\\n');
      `, { PULSE_BASE_URL: `http://127.0.0.1:${port}` })
      assert.equal(res.code, 0, res.stderr)
      assert.ok(Number.isFinite(res.exitAfterDoneMs), `missing WORK_DONE marker: ${res.stdout}`)
      assertExitOverheadWithinLimit(res.exitAfterDoneMs, baselineMs, EXIT_OVERHEAD_LIMIT_MS, 'init timeout')
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  })

  it('clears Semaphore.acquire(5000) timer on release() and dispose()', async () => {
    const baselineMs = await measureBaselineExitMs()
    const res = await runChild(`
      import { Semaphore } from './dist/transport/connection-manager.js';
      const sem = new Semaphore(1);
      if (!await sem.acquire(5000)) process.exit(91);
      const pending = sem.acquire(5000);
      sem.release();
      if (!await pending) process.exit(92);
      const pending2 = sem.acquire(5000);
      sem.dispose();
      if (await pending2) process.exit(93);
      process.stdout.write('WORK_DONE\\n');
    `, {})
    assert.equal(res.code, 0, res.stderr)
    assert.ok(Number.isFinite(res.exitAfterDoneMs), `missing WORK_DONE marker: ${res.stdout}`)
    assertExitOverheadWithinLimit(res.exitAfterDoneMs, baselineMs, EXIT_OVERHEAD_LIMIT_MS, 'Semaphore release/dispose')
  })

  it('detects a leaked ref-d 5,000ms timer as exceeding the 250ms overhead limit', async () => {
    const baselineMs = await measureBaselineExitMs()
    const res = await runChild(`
      const leaked = setTimeout(() => {}, 5000);
      void leaked;
      process.stdout.write('WORK_DONE\\n');
    `, {}, 8_000)
    assert.equal(res.code, 0, res.stderr)
    assert.ok(Number.isFinite(res.exitAfterDoneMs), `missing WORK_DONE marker: ${res.stdout}`)
    assert.ok(
      res.exitAfterDoneMs >= 4_500,
      `expected leaked ref-d 5s timer to hold process open, exited in ${res.exitAfterDoneMs.toFixed(1)}ms`,
    )
    assert.throws(
      () => assertExitOverheadWithinLimit(res.exitAfterDoneMs, baselineMs, EXIT_OVERHEAD_LIMIT_MS, 'leaked 5s timer'),
      /expected exit overhead vs baseline <= 250ms/,
    )
  })
})
