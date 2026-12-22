// Deterministic zero-load memory phase breakdown (unaffected by background CPU load):
// Measures main thread (before import, after import, after init, after GC, after shutdown+GC)
// AND a real pipeline-worker thread (before import, after import, after first message+GC),
// plus V8 heap snapshots for main (after-init) and worker (after-import), and counts
// top retained object/constructor sizes from the heap snapshots!
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync, createWriteStream, readFileSync } from 'node:fs'
import { getHeapSnapshot } from 'node:v8'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

if (process.send) process.on('disconnect', () => process.exit(0))
const role = process.argv[2]
const host = '127.0.0.1'
const WT_ROOT = path.resolve(process.env.WT_ROOT || 'C:/Users/vikas/AppData/Local/Temp/sdk-wt/be13483')
const OUT_DIR = path.resolve('perf-results/root-cause')
const COLLECTOR_PORT = 19291
const toUrl = (p) => pathToFileURL(p).href

function summarizeSnapshot(filePath) {
  const raw = JSON.parse(readFileSync(filePath, 'utf8'))
  const meta = raw.snapshot.meta
  const fields = meta.node_fields
  const typeIdx = fields.indexOf('type')
  const nameIdx = fields.indexOf('name')
  const sizeIdx = fields.indexOf('self_size')
  const stride = fields.length
  const types = meta.node_types[typeIdx]
  const strings = raw.strings
  const byType = new Map()
  const byName = new Map()
  let totalSize = 0
  let nodeCount = 0
  const nodes = raw.nodes
  for (let i = 0; i < nodes.length; i += stride) {
    const t = types[nodes[i + typeIdx]]
    const n = strings[nodes[i + nameIdx]]
    const sz = nodes[i + sizeIdx]
    totalSize += sz
    nodeCount++
    byType.set(t, (byType.get(t) ?? 0) + sz)
    const key = `${t}:${n}`
    byName.set(key, (byName.get(key) ?? 0) + sz)
  }
  return {
    nodeCount,
    totalSelfMiB: totalSize / 1048576,
    byTypeMiB: Object.fromEntries([...byType.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, Number((v / 1048576).toFixed(2))])),
    top20NamesMiB: [...byName.entries()].sort((a, b) => b[1] - a[1]).slice(0, 20).map(([k, v]) => ({ key: k, mib: Number((v / 1048576).toFixed(3)) })),
  }
}

if (role === 'collector') {
  const { TEST_REMOTE_CONFIG } = await import(toUrl(path.join(WT_ROOT, 'dist-tests/tests/fixtures/remote-config.js')))
  const c = structuredClone(TEST_REMOTE_CONFIG)
  Object.assign(c.features, { tracing: true, requestCapture: true, errors: true, metrics: true })
  Object.assign(c.sampling, { traces: 1, requests: 1, errors: 1, metrics: 1, spans: 1 })
  for (const [n, r] of Object.entries(c.transport.routes)) Object.assign(r, { url: `http://${host}:${COLLECTOR_PORT}/api/v1/${n}`, flushIntervalMs: 100 })
  const http = await import('node:http')
  http.createServer((req, res) => {
    req.resume()
    res.setHeader('Content-Type', 'application/json')
    if (req.url === '/v1/init') return res.end(JSON.stringify({ success: true, ...c.sdk, config: c }))
    res.end('{"success":true}')
  }).listen(COLLECTOR_PORT, host, () => process.send(true))
} else if (role === 'app') {
  const snap = () => Object.fromEntries(Object.entries(process.memoryUsage()).map(([k, v]) => [k, Number((v / 1048576).toFixed(2))]))
  const saveSnap = async (label) => {
    const p = path.join(OUT_DIR, `mem-static-${label}.heapsnapshot`)
    const ws = createWriteStream(p)
    getHeapSnapshot().pipe(ws)
    await once(ws, 'finish')
    return p
  }
  const phases = {}
  phases['00-before-import'] = snap()
  await import(toUrl(path.join(WT_ROOT, 'dist/index.js')))
  const sdk = await import(toUrl(path.join(WT_ROOT, 'dist/index.js')))
  phases['01-after-import'] = snap()
  const pAfterImport = await saveSnap('main-after-import')

  process.env.LYNKTRACE_ENDPOINT = `http://${host}:${COLLECTOR_PORT}`
  await sdk.init({ apiKey: 'local-benchmark-synthetic', initTimeoutMs: 10000 })
  if (!sdk.getHealth().initialized) throw new Error('init failed')
  phases['02-after-init'] = snap()
  if (global.gc) { global.gc(); global.gc() }
  phases['03-after-init-gc'] = snap()
  const pAfterInit = await saveSnap('main-after-init-gc')

  // Real Worker isolate RSS + heap measurement (in same process, showing exact RSS jump from spawning 1 Worker!)
  const { Worker } = await import('node:worker_threads')
  const workerUrl = toUrl(path.join(WT_ROOT, 'dist/processors/pipeline-worker.js'))
  const preWorkerRss = snap()
  const w = new Worker(`
    import { parentPort } from 'node:worker_threads';
    const m0 = Object.fromEntries(Object.entries(process.memoryUsage()).map(([k,v]) => [k, Number((v/1048576).toFixed(2))]));
    await import(${JSON.stringify(workerUrl)});
    const m1 = Object.fromEntries(Object.entries(process.memoryUsage()).map(([k,v]) => [k, Number((v/1048576).toFixed(2))]));
    parentPort.postMessage({ m0, m1 });
    setTimeout(() => {}, 5000);
  `, { eval: true, type: 'module' })
  const workerMem = (await once(w, 'message'))[0]
  const duringWorkerRss = snap()
  const pWorker = path.join(OUT_DIR, 'mem-static-worker-after-import.heapsnapshot')
  const ws = await w.getHeapSnapshot()
  const wOut = createWriteStream(pWorker)
  ws.pipe(wOut)
  await once(wOut, 'finish')
  await w.terminate()
  const postWorkerTermRss = snap()

  await sdk.shutdown()
  if (global.gc) { global.gc(); global.gc() }
  phases['04-after-shutdown-gc'] = snap()

  const report = {
    wtRoot: WT_ROOT,
    node: process.version,
    note: 'Zero-load deterministic memory phase measurement (independent of background CPU load).',
    phases,
    workerSpawnDelta: {
      beforeSpawn: preWorkerRss,
      withWorkerAlive: duringWorkerRss,
      rssJumpMiB: Number((duringWorkerRss.rss - preWorkerRss.rss).toFixed(2)),
      afterTerminate: postWorkerTermRss,
      insideWorkerBeforeImport: workerMem.m0,
      insideWorkerAfterImport: workerMem.m1,
    },
    snapshots: {
      mainAfterImport: summarizeSnapshot(pAfterImport),
      mainAfterInitGc: summarizeSnapshot(pAfterInit),
      workerAfterImport: summarizeSnapshot(pWorker),
    },
  }
  writeFileSync(path.join(OUT_DIR, 'phase3-mem-static-phases.json'), JSON.stringify(report, null, 2), 'utf8')
  process.send(report)
  process.exit(0)
} else {
  const tmpLocal = mkdtempSync(path.join(os.tmpdir(), 'lt-memst-'))
  const env = { ...process.env, LOCALAPPDATA: tmpLocal, APPDATA: tmpLocal }
  const col = fork(new URL(import.meta.url), ['collector'], { env, execArgv: [] })
  await once(col, 'message')
  const app = fork(new URL(import.meta.url), ['app'], { env, execArgv: ['--expose-gc'] })
  const report = (await once(app, 'message'))[0]
  await once(app, 'exit')
  col.kill()
  rmSync(tmpLocal, { recursive: true, force: true })
  console.log(JSON.stringify({
    phases: report.phases,
    workerRssJumpMiB: report.workerSpawnDelta.rssJumpMiB,
    mainAfterImportSelfMiB: report.snapshots.mainAfterImport.totalSelfMiB.toFixed(2),
    mainAfterInitGcSelfMiB: report.snapshots.mainAfterInitGc.totalSelfMiB.toFixed(2),
    workerAfterImportSelfMiB: report.snapshots.workerAfterImport.totalSelfMiB.toFixed(2),
    mainAfterInitTop10: report.snapshots.mainAfterInitGc.top20NamesMiB.slice(0, 10),
    workerTop10: report.snapshots.workerAfterImport.top20NamesMiB.slice(0, 10),
  }, null, 2))
}
