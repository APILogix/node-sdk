// Phase 3 Memory Attribution + H-init: phased memoryUsage() + V8 heap snapshots
// for BOTH main thread and worker thread separately (before import / after import /
// after init / steady load / after GC / after shutdown+GC).
// Run with: node --expose-gc scratch/diag/mem-phases-diag.mjs
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { performance } from 'node:perf_hooks'
import { setTimeout as wait } from 'node:timers/promises'
import { mkdtempSync, rmSync, writeFileSync, createWriteStream } from 'node:fs'
import { getHeapSnapshot } from 'node:v8'
import { gunzipSync } from 'node:zlib'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

if (process.send) process.on('disconnect', () => process.exit(0))
const role = process.argv[2]
const host = '127.0.0.1'
const WT_ROOT = path.resolve(process.env.WT_ROOT || 'C:/Users/vikas/AppData/Local/Temp/sdk-wt/be13483')
const OUT_DIR = path.resolve('perf-results/root-cause')
const COLLECTOR_PORT = 19251
const APP_PORT = 19252
const toUrl = (p) => pathToFileURL(p).href

if (role === 'collector') {
  const { TEST_REMOTE_CONFIG } = await import(toUrl(path.join(WT_ROOT, 'dist-tests/tests/fixtures/remote-config.js')))
  const c = structuredClone(TEST_REMOTE_CONFIG)
  Object.assign(c.features, { tracing: true, requestCapture: true, errors: true, metrics: true })
  Object.assign(c.sampling, { traces: 1, requests: 1, errors: 1, metrics: 1, spans: 1 })
  for (const [name, r] of Object.entries(c.transport.routes)) {
    Object.assign(r, { url: `http://${host}:${COLLECTOR_PORT}/api/v1/${name}`, flushIntervalMs: 100 })
  }
  const http = await import('node:http')
  http.createServer(async (req, res) => {
    const chunks = []
    for await (const ch of req) chunks.push(ch)
    res.setHeader('Content-Type', 'application/json')
    if (req.url === '/v1/init') return res.end(JSON.stringify({ success: true, ...c.sdk, config: c }))
    if (chunks.length) {
      const b = Buffer.concat(chunks)
      if (b[0] === 31) try { gunzipSync(b) } catch {}
    }
    res.end('{"success":true}')
  }).listen(COLLECTOR_PORT, host, () => process.send(true))
} else if (role === 'app') {
  const phases = {}
  const snap = (label) => {
    const m = process.memoryUsage()
    phases[label] = {
      rssMiB: m.rss / 1048576,
      heapUsedMiB: m.heapUsed / 1048576,
      heapTotalMiB: m.heapTotal / 1048576,
      externalMiB: m.external / 1048576,
      arrayBuffersMiB: m.arrayBuffers / 1048576,
    }
  }
  const saveHeapSnap = async (label) => {
    const p = path.join(OUT_DIR, `mem-main-${label}.heapsnapshot`)
    const ws = createWriteStream(p)
    getHeapSnapshot().pipe(ws)
    await once(ws, 'finish')
    return p
  }

  // Also grab baseline worker memory in isolation using a fresh pipeline-worker copy
  snap('00-before-import')
  await saveHeapSnap('before-import')

  const sdk = await import(toUrl(path.join(WT_ROOT, 'dist/index.js')))
  snap('01-after-import')
  await saveHeapSnap('after-import')

  process.env.LYNKTRACE_ENDPOINT = `http://${host}:${COLLECTOR_PORT}`
  await sdk.init({ apiKey: 'local-benchmark-synthetic', initTimeoutMs: 10000 })
  if (!sdk.getHealth().initialized) throw new Error('init failed')
  snap('02-after-init')
  await saveHeapSnap('after-init')

  // Measure loaded module count on main (via require cache / process._getActiveHandles)
  const mainInfo = {
    handles: process._getActiveHandles?.().length ?? null,
    requests: process._getActiveRequests?.().length ?? null,
  }

  // Check pipeline-worker RSS / heap / snapshot directly in a separate standalone worker
  const { Worker } = await import('node:worker_threads')
  const workerUrl = toUrl(path.join(WT_ROOT, 'dist/processors/pipeline-worker.js'))
  const wCode = `
    import { pathToFileURL } from 'node:url';
    import { parentPort } from 'node:worker_threads';
    const before = process.memoryUsage();
    await import(${JSON.stringify(workerUrl)});
    const afterImport = process.memoryUsage();
    parentPort.postMessage({
      beforeMiB: Object.fromEntries(Object.entries(before).map(([k,v]) => [k, v/1048576])),
      afterImportMiB: Object.fromEntries(Object.entries(afterImport).map(([k,v]) => [k, v/1048576])),
      loadedAtImport: true,
    });
    setTimeout(() => {}, 5000);
  `
  const probeW = new Worker(wCode, { eval: true, type: 'module' })
  const workerMem = (await once(probeW, 'message'))[0]
  const wSnapPath = path.join(OUT_DIR, 'mem-worker-after-import.heapsnapshot')
  const wStream = await probeW.getHeapSnapshot()
  const wWs = createWriteStream(wSnapPath)
  wStream.pipe(wWs)
  await once(wWs, 'finish')
  await probeW.terminate()

  const expressMod = await import('express')
  const app = expressMod.default()
  app.use((await import(toUrl(path.join(WT_ROOT, 'dist/instrumentation/express.js')))).lynktraceMiddleware())
  app.get('/api/v1/test-workload', (_, res) => {
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ status: 'ok', time: Date.now() }))
  })

  process.on('message', async (msg) => {
    if (msg === 'steady-snap') {
      snap('03-steady-load')
      await saveHeapSnap('steady-load')
      await sdk.flush(8000)
      await wait(500)
      snap('04-after-flush-before-gc')
      if (global.gc) global.gc()
      if (global.gc) global.gc()
      snap('05-after-gc')
      await saveHeapSnap('after-gc')
      await sdk.shutdown()
      if (global.gc) global.gc()
      if (global.gc) global.gc()
      snap('06-after-shutdown-gc')
      await saveHeapSnap('after-shutdown-gc')
      process.send({ phases, mainInfo, workerMem, workerSnap: wSnapPath })
      process.exit(0)
    }
  })
  app.listen(APP_PORT, host, () => process.send(true))
} else {
  const tmpLocal = mkdtempSync(path.join(os.tmpdir(), 'lt-mem-'))
  const env = { ...process.env, LOCALAPPDATA: tmpLocal, APPDATA: tmpLocal }
  const spawnRole = async (...a) => {
    const execArgv = a[0] === 'app' ? ['--expose-gc'] : []
    const p = fork(new URL(import.meta.url), a, { env, execArgv })
    p.on('exit', (c) => { if (c) process.exit(c) })
    await once(p, 'message')
    return p
  }
  const http = await import('node:http')
  const col = await spawnRole('collector')
  const app = await spawnRole('app')
  const agent = new http.Agent({ keepAlive: true, maxSockets: 256, maxFreeSockets: 256 })
  const end = performance.now() + 10000
  let active = 0, ok = 0, issued = 0
  const start = performance.now()
  while (performance.now() < end) {
    const due = Math.floor(((performance.now() - start) * 1000) / 1000)
    while (issued < due && active < 256) {
      issued++; active++
      const req = http.get({ host, port: APP_PORT, path: '/api/v1/test-workload', agent }, (res) => {
        res.resume(); res.once('end', () => { active--; if (res.statusCode === 200) ok++ })
      })
      req.on('error', () => active--)
    }
    await wait(1)
  }
  while (active) await wait(2)
  app.send('steady-snap')
  const report = (await once(app, 'message'))[0]
  report.loadStats = { ok, issued, rps: ok / 10 }
  writeFileSync(path.join(OUT_DIR, 'phase3-mem-phases.json'), JSON.stringify(report, null, 2), 'utf8')
  console.log(JSON.stringify(report, null, 2))
  agent.destroy()
  col.kill()
  rmSync(tmpLocal, { recursive: true, force: true })
}
