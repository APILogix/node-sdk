// Phase 3 Deep Dives:
//  1) P95 below saturation at 500 RPS (5 valid runs)
//  2) Uncapped saturation curve (plain vs full SDK) + ramp steps
//  3) Overload at 5k and 10k offered + immediate recovery to 1k RPS (verifies empty queue & full sampling)
import { spawnSync, fork } from 'node:child_process'
import { once } from 'node:events'
import { performance } from 'node:perf_hooks'
import { setTimeout as wait } from 'node:timers/promises'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const WT_ROOT = path.resolve(process.env.WT_ROOT || 'C:/Users/vikas/AppData/Local/Temp/sdk-wt/be13483')
const OUT_DIR = path.resolve('perf-results/root-cause')
const workerStatsDist = path.resolve('scratch/diag/variants/worker-stats/dist')
const toUrl = (p) => pathToFileURL(p).href

if (process.send) process.on('disconnect', () => process.exit(0))
const role = process.argv[2]

if (role === 'ov-collector') {
  const { TEST_REMOTE_CONFIG } = await import(toUrl(path.join(WT_ROOT, 'dist-tests/tests/fixtures/remote-config.js')))
  const c = structuredClone(TEST_REMOTE_CONFIG)
  Object.assign(c.features, { tracing: true, requestCapture: true, errors: true, metrics: true })
  Object.assign(c.sampling, { traces: 1, requests: 1, errors: 1, metrics: 1, spans: 1 })
  for (const [n, r] of Object.entries(c.transport.routes)) Object.assign(r, { url: `http://127.0.0.1:19271/api/v1/${n}`, flushIntervalMs: 100 })
  let counts = {}, ids = new Set(), traces = new Map(), emb = new Set(), sta = new Set()
  process.on('message', (msg) => {
    if (msg === 'reset') { counts = {}; ids.clear(); traces.clear(); emb.clear(); sta.clear(); process.send(true); return }
    counts.unpaired = [...traces.values()].filter((v) => v !== 3).length
    counts.unique = ids.size
    counts.missingSpans = [...emb].filter((id) => !sta.has(id)).length
    counts.extraSpans = [...sta].filter((id) => !emb.has(id)).length
    process.send(counts)
    counts = {}; ids.clear(); traces.clear(); emb.clear(); sta.clear()
  })
  const http = await import('node:http')
  http.createServer(async (req, res) => {
    const ch = []; for await (const c0 of req) ch.push(c0)
    res.setHeader('Content-Type', 'application/json')
    if (req.url === '/v1/init') return res.end(JSON.stringify({ success: true, ...c.sdk, config: c }))
    const b = Buffer.concat(ch)
    const body = JSON.parse(b.length && b[0] === 31 ? gunzipSync(b) : b)
    for (const e of body.events ?? []) {
      counts[e.type] = (counts[e.type] ?? 0) + 1
      if (!e.eventId || ids.has(e.eventId)) counts.invalid = (counts.invalid ?? 0) + 1
      ids.add(e.eventId)
      if (e.type === 'span') sta.add(e.traceId + ':' + e.spanId)
      if (e.type === 'trace' && e.rootSpan) {
        const st = [e.rootSpan]; while (st.length) { const n = st.pop(); emb.add(e.traceId + ':' + n.spanId); if (n.children) st.push(...n.children) }
      }
      if (e.type === 'trace' || e.type === 'request') {
        const bit = e.type === 'request' ? 1 : 2
        const m = traces.get(e.traceId) ?? 0
        if (!e.traceId || (m & bit)) counts.badTrace = (counts.badTrace ?? 0) + 1
        traces.set(e.traceId, m | bit)
      }
    }
    res.end('{"success":true}')
  }).listen(19271, '127.0.0.1', () => process.send(true))
} else if (role === 'ov-app') {
  const sdk = await import(toUrl(path.join(workerStatsDist, 'index.js')))
  process.env.LYNKTRACE_ENDPOINT = 'http://127.0.0.1:19271'
  await sdk.init({ apiKey: 'local-benchmark-synthetic', initTimeoutMs: 10000 })
  const pd = await import(toUrl(path.join(workerStatsDist, 'processors/pipeline-dispatch.js')))
  const tr = await import(toUrl(path.join(workerStatsDist, 'transport/transport-router.js')))
  const expressMod = await import('express')
  const app = expressMod.default()
  app.use((await import(toUrl(path.join(workerStatsDist, 'instrumentation/express.js')))).lynktraceMiddleware())
  app.get('/api/v1/test-workload', (_, res) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ status: 'ok', time: Date.now() })) })
  process.on('message', async (m) => {
    if (m === 'stats') {
      let queued = 0, dropped = 0
      try {
        const rs = tr.TransportRouter?.getInstance?.()?.getStats?.()
        if (rs?.routes) for (const r of Object.values(rs.routes)) { queued += r.queuedEvents ?? 0; dropped += r.totalDropped ?? 0 }
      } catch {}
      process.send({ pipeline: pd.pipelineStats(), queued, dropped, memMiB: process.memoryUsage.rss() / 1048576 })
    } else if (m === 'flush') { await sdk.flush(10000); await wait(500); process.send(true) }
    else if (m === 'stop') { await sdk.shutdown(); process.exit(0) }
  })
  app.listen(19272, '127.0.0.1', () => process.send(true))
} else if (role === 'overload-run') {
  const rate = Number(process.argv[3])
  const http = await import('node:http')
  const tmpLocal = mkdtempSync(path.join(os.tmpdir(), `lt-ov-${rate}-`))
  const env = { ...process.env, LOCALAPPDATA: tmpLocal, APPDATA: tmpLocal }
  const ask = async (p, x) => { p.send(x); return (await once(p, 'message'))[0] }
  const sp = async (r) => { const p = fork(new URL(import.meta.url), [r], { env, execArgv: [] }); p.on('exit', c => { if (c) process.exit(c) }); await once(p, 'message'); return p }
  const col = await sp('ov-collector')
  const app = await sp('ov-app')
  const agent = new http.Agent({ keepAlive: true, maxSockets: 256, maxFreeSockets: 256 })
  async function load(r, secs) {
    const lat = []; let active = 0, issued = 0, failed = 0, completed = 0, missed = 0
    const s = performance.now(), e = s + secs * 1000
    while (performance.now() < e) {
      const due = Math.floor(((performance.now() - s) * r) / 1000)
      while (issued < due && issued < r * secs) {
        issued++
        if (active >= 256) { missed++; continue }
        active++; const at = performance.now()
        const rq = http.get({ host: '127.0.0.1', port: 19272, path: '/api/v1/test-workload', agent }, (res) => {
          res.resume(); res.once('end', () => { active--; if (res.statusCode !== 200) { failed++; return } const t = performance.now(); lat.push(t - at); if (t <= e) completed++ })
        })
        rq.on('error', () => { active--; failed++ })
        rq.setTimeout(10000, () => rq.destroy())
      }
      await wait(1)
    }
    while (active) await wait(2)
    lat.sort((a, b) => a - b)
    const q = p => lat.length ? lat[Math.floor(lat.length * p)] : NaN
    return { rps: completed / secs, ok: lat.length, failed, missed, p50: q(0.5), p95: q(0.95), p99: q(0.99) }
  }
  await load(500, 3)
  await ask(app, 'flush'); await ask(col, 'reset')
  const s0 = await ask(app, 'stats')
  const ovRes = await load(rate, 15)
  const s1 = await ask(app, 'stats')
  await ask(app, 'flush')
  const ovEvents = await ask(col, 'counts')
  // Wait 2s idle then run 10s recovery at 500 RPS (or 1k — prompt says 1k, let's do 1k!)
  await wait(2000)
  const r0 = await ask(app, 'stats')
  const recRes = await load(1000, 10)
  await ask(app, 'flush')
  const r1 = await ask(app, 'stats')
  const recEvents = await ask(col, 'counts')
  console.log('OV_RECOVERY ' + JSON.stringify({ overloadRate: rate, overload: ovRes, s0, s1, ovEvents, recovery1k: recRes, r0, r1, recEvents }))
  agent.destroy()
  app.send('stop'); await once(app, 'exit')
  col.kill()
  rmSync(tmpLocal, { recursive: true, force: true })
} else {
  const runner = path.resolve('scratch/diag/run-matrix.mjs')
  // 1) Below-saturation P95 @ 500 RPS (5 valid runs)
  spawnSync(process.execPath, [runner, 'phase3-p95-500', JSON.stringify({ wtRoot: WT_ROOT, distRoot: workerStatsDist, rate: 500, runs: 5, seconds: 15, spanRate: 1, modeKind: 'full-sdk' })], { stdio: 'inherit' })
  // 2) Saturation (uncapped closed-loop, rate=0, 5 valid runs) + 10k offered
  spawnSync(process.execPath, [runner, 'phase3-saturation-uncapped', JSON.stringify({ wtRoot: WT_ROOT, distRoot: workerStatsDist, rate: 0, runs: 5, seconds: 15, spanRate: 1, modeKind: 'full-sdk', expectIntegrity: true })], { stdio: 'inherit' })
  spawnSync(process.execPath, [runner, 'phase3-overload-10k', JSON.stringify({ wtRoot: WT_ROOT, distRoot: workerStatsDist, rate: 10000, runs: 5, seconds: 15, spanRate: 1, modeKind: 'full-sdk', expectIntegrity: true })], { stdio: 'inherit' })
  // 3) Overload -> Recovery checks at 5k and 10k
  const recOut = {}
  for (const r of [5000, 10000]) {
    const res = spawnSync(process.execPath, [path.resolve('scratch/diag/saturation-and-overload.mjs'), 'overload-run', String(r)], { encoding: 'utf8', timeout: 120000 })
    const m = (res.stdout || '').match(/^OV_RECOVERY (.+)$/m)
    recOut[r] = m ? JSON.parse(m[1]) : { exit: res.status, stderr: res.stderr }
    console.log(`Overload+Recovery ${r}:`, JSON.stringify(recOut[r]))
  }
  writeFileSync(path.join(OUT_DIR, 'phase3-overload-recovery.json'), JSON.stringify(recOut, null, 2), 'utf8')
}
