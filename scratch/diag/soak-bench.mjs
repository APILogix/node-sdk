// 30-minute soak at ~75% of measured SDK-on saturation rate (Change #6).
// Samples RSS, heapUsed, heapTotal, external, arrayBuffers, queue/worker stats every 10s.
// Takes V8 heap snapshots at end-of-warmup (t=2m), mid (t=15m), and end (t=30m).
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { performance, monitorEventLoopDelay } from 'node:perf_hooks'
import { setTimeout as wait } from 'node:timers/promises'
import { mkdtempSync, rmSync, writeFileSync, appendFileSync } from 'node:fs'
import { getHeapSnapshot } from 'node:v8'
import { gunzipSync } from 'node:zlib'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const now = () => performance.now()
if (process.send) process.on('disconnect', () => process.exit(0))

const role = process.argv[2]
const host = '127.0.0.1'
const WT_ROOT = path.resolve(process.env.WT_ROOT || 'C:/Users/vikas/AppData/Local/Temp/sdk-wt/be13483')
const RATE = Number(process.env.SOAK_RATE || 750)
const DURATION_SEC = Number(process.env.SOAK_SEC || 1800)
const WARMUP_SEC = Number(process.env.SOAK_WARMUP_SEC || 120)
const OUT_DIR = path.resolve('perf-results/root-cause')
const COLLECTOR_PORT = 19241
const APP_PORT = 19242
const toUrl = (p) => pathToFileURL(p).href

if (role === 'collector') {
  const { TEST_REMOTE_CONFIG } = await import(toUrl(path.join(WT_ROOT, 'dist-tests/tests/fixtures/remote-config.js')))
  const c = structuredClone(TEST_REMOTE_CONFIG)
  Object.assign(c.features, { tracing: true, requestCapture: true, errors: true, metrics: true })
  Object.assign(c.sampling, { traces: 1, requests: 1, errors: 1, metrics: 1, spans: 1 })
  for (const [name, r] of Object.entries(c.transport.routes)) {
    Object.assign(r, { url: `http://${host}:${COLLECTOR_PORT}/api/v1/${name}`, flushIntervalMs: 100 })
  }
  let posts = 0, events = 0
  process.on('message', (msg) => {
    if (msg === 'stats') { process.send({ posts, events }); return }
  })
  const http = await import('node:http')
  http.createServer(async (req, res) => {
    const chunks = []
    for await (const ch of req) chunks.push(ch)
    res.setHeader('Content-Type', 'application/json')
    if (req.url === '/v1/init') return res.end(JSON.stringify({ success: true, ...c.sdk, config: c }))
    const b = Buffer.concat(chunks)
    const raw = b.length && b[0] === 31 ? gunzipSync(b) : b
    try {
      const body = JSON.parse(raw)
      posts++
      events += (body.events ?? []).length
    } catch {}
    res.end('{"success":true}')
  }).listen(COLLECTOR_PORT, host, () => process.send(true))
} else if (role === 'app') {
  const sdk = await import(toUrl(path.join(WT_ROOT, 'dist/index.js')))
  process.env.LYNKTRACE_ENDPOINT = `http://${host}:${COLLECTOR_PORT}`
  await sdk.init({ apiKey: 'local-benchmark-synthetic', initTimeoutMs: 10000 })
  const pd = await import(toUrl(path.join(WT_ROOT, 'dist/processors/pipeline-dispatch.js')))
  const tr = await import(toUrl(path.join(WT_ROOT, 'dist/transport/transport-router.js')))
  const expressMod = await import('express')
  const app = expressMod.default()
  app.use((await import(toUrl(path.join(WT_ROOT, 'dist/instrumentation/express.js')))).lynktraceMiddleware())
  app.get('/api/v1/test-workload', (_, res) => {
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ status: 'ok', time: Date.now() }))
  })
  const lag = monitorEventLoopDelay({ resolution: 10 })
  lag.enable()
  const { createWriteStream } = await import('node:fs')
  async function writeSnapshot(tag) {
    const outPath = path.join(OUT_DIR, `soak-heap-${tag}.heapsnapshot`)
    const stream = getHeapSnapshot()
    const ws = createWriteStream(outPath)
    stream.pipe(ws)
    await once(ws, 'finish')
    return outPath
  }
  process.on('message', async (msg) => {
    if (msg?.cmd === 'sample') {
      const m = process.memoryUsage()
      const pStats = pd.pipelineStats()
      let queuedTotal = 0
      try {
        const routerStats = tr.TransportRouter?.getInstance?.()?.getStats?.()
        if (routerStats?.routes) {
          for (const r of Object.values(routerStats.routes)) queuedTotal += r.queuedEvents ?? 0
        }
      } catch {}
      process.send({
        rssMiB: m.rss / 1048576,
        heapUsedMiB: m.heapUsed / 1048576,
        heapTotalMiB: m.heapTotal / 1048576,
        externalMiB: m.external / 1048576,
        arrayBuffersMiB: m.arrayBuffers / 1048576,
        loopP99: lag.percentile(99) / 1e6,
        pipeline: pStats,
        queuedTotal,
      })
      lag.reset()
    } else if (msg?.cmd === 'snapshot') {
      const p = await writeSnapshot(msg.tag)
      process.send({ snapshotPath: p })
    } else if (msg?.cmd === 'stop') {
      await sdk.shutdown()
      process.exit(0)
    }
  })
  const server = app.listen(APP_PORT, host, () => process.send(true))
  server.keepAliveTimeout = 65000
} else {
  const tmpLocal = mkdtempSync(path.join(os.tmpdir(), 'lt-soak-'))
  const env = { ...process.env, LOCALAPPDATA: tmpLocal, APPDATA: tmpLocal }
  const csvPath = path.join(OUT_DIR, 'soak-samples.csv')
  const jsonPath = path.join(OUT_DIR, 'soak-summary.json')
  writeFileSync(csvPath, 'elapsedSec,rps10s,failed10s,rssMiB,heapUsedMiB,heapTotalMiB,externalMiB,arrayBuffersMiB,loopP99,workerPending,workerCompleted,localFallback,queuedTotal,collectorPosts,collectorEvents\n', 'utf8')

  const ask = async (p, x) => { p.send(x); return (await once(p, 'message'))[0] }
  const spawnRole = async (...a) => { const p = fork(new URL(import.meta.url), a, { env }); p.on('exit', c => { if (c) process.exit(c) }); await once(p, 'message'); return p }
  const http = await import('node:http')
  const col = await spawnRole('collector')
  const app = await spawnRole('app')
  const agent = new http.Agent({ keepAlive: true, maxSockets: 256, maxFreeSockets: 256 })

  const samples = []
  const tStart = now()
  let active = 0, intervalOk = 0, intervalFail = 0
  let totalOk = 0, totalFail = 0, missed = 0
  let running = true
  const snapshots = []

  const endAt = tStart + DURATION_SEC * 1000
  const midSnapSec = Math.floor(DURATION_SEC / 2)
  let didWarmSnap = false, didMidSnap = false

  let samplingBusy = false
  const sampleTimer = setInterval(async () => {
    if (!running || samplingBusy) return
    samplingBusy = true
    try {
      const elapsedSec = (now() - tStart) / 1000
      const rps10s = intervalOk / 10
      const f10s = intervalFail
      intervalOk = 0; intervalFail = 0
      const st = await ask(app, { cmd: 'sample' })
      const cst = await ask(col, 'stats')
      const row = { elapsedSec, rps10s, failed10s: f10s, ...st, collectorPosts: cst.posts, collectorEvents: cst.events }
      samples.push(row)
      appendFileSync(csvPath, `${elapsedSec.toFixed(1)},${rps10s.toFixed(1)},${f10s},${st.rssMiB.toFixed(2)},${st.heapUsedMiB.toFixed(2)},${st.heapTotalMiB.toFixed(2)},${st.externalMiB.toFixed(2)},${st.arrayBuffersMiB.toFixed(2)},${st.loopP99.toFixed(2)},${st.pipeline.pending},${st.pipeline.completed},${st.pipeline.local},${st.queuedTotal},${cst.posts},${cst.events}\n`, 'utf8')
      if (!didWarmSnap && elapsedSec >= WARMUP_SEC) {
        didWarmSnap = true
        const sn = await ask(app, { cmd: 'snapshot', tag: 'warmup' })
        snapshots.push({ tag: 'warmup', elapsedSec, ...sn })
      }
      if (!didMidSnap && elapsedSec >= midSnapSec) {
        didMidSnap = true
        const sn = await ask(app, { cmd: 'snapshot', tag: 'mid' })
        snapshots.push({ tag: 'mid', elapsedSec, ...sn })
      }
    } finally {
      samplingBusy = false
    }
  }, 10000)

  let issued = 0
  while (now() < endAt) {
    const due = Math.floor(((now() - tStart) * RATE) / 1000)
    while (issued < due) {
      issued++
      if (active >= 256) { missed++; continue }
      active++
      const req = http.get({ host, port: APP_PORT, path: '/api/v1/test-workload', agent }, (res) => {
        res.resume()
        res.once('end', () => {
          active--
          if (res.statusCode === 200) { intervalOk++; totalOk++ } else { intervalFail++; totalFail++ }
        })
      })
      req.on('error', () => { active--; intervalFail++; totalFail++ })
      req.setTimeout(10000, () => req.destroy())
    }
    await wait(1)
  }
  while (active) await wait(2)
  running = false
  clearInterval(sampleTimer)
  while (samplingBusy) await wait(50)
  const endSnap = await ask(app, { cmd: 'snapshot', tag: 'end' })
  snapshots.push({ tag: 'end', elapsedSec: (now() - tStart) / 1000, ...endSnap })

  // Linear regression slope (MiB per 10 min) after warmup
  const post = samples.filter((s) => s.elapsedSec >= WARMUP_SEC)
  function slopePer10Min(arr, key) {
    if (arr.length < 2) return null
    const n = arr.length
    let sx = 0, sy = 0, sxx = 0, sxy = 0
    for (const p of arr) {
      const x = p.elapsedSec / 600 // units of 10 min
      const y = p[key]
      sx += x; sy += y; sxx += x * x; sxy += x * y
    }
    const denom = n * sxx - sx * sx
    return denom ? (n * sxy - sx * sy) / denom : 0
  }
  const summary = {
    rate: RATE,
    durationSec: DURATION_SEC,
    warmupSec: WARMUP_SEC,
    totalOk, totalFail, missed,
    sampleCount: samples.length,
    postWarmupSamples: post.length,
    rssSlopeMiBPer10m: slopePer10Min(post, 'rssMiB'),
    heapSlopeMiBPer10m: slopePer10Min(post, 'heapUsedMiB'),
    abSlopeMiBPer10m: slopePer10Min(post, 'arrayBuffersMiB'),
    rssStartMiB: post[0]?.rssMiB ?? null,
    rssEndMiB: post[post.length - 1]?.rssMiB ?? null,
    heapStartMiB: post[0]?.heapUsedMiB ?? null,
    heapEndMiB: post[post.length - 1]?.heapUsedMiB ?? null,
    rssGrowthTotalMiB: post.length ? (post[post.length - 1].rssMiB - post[0].rssMiB) : null,
    snapshots,
  }
  writeFileSync(jsonPath, JSON.stringify({ summary, samples }, null, 2), 'utf8')
  console.log('SOAK_SUMMARY ' + JSON.stringify(summary))
  agent.destroy()
  app.send({ cmd: 'stop' })
  await once(app, 'exit')
  col.kill()
  rmSync(tmpLocal, { recursive: true, force: true })
}
