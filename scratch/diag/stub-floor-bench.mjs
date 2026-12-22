// Phase 2b: Minimal stub-floor calibration (NOT shipped).
// Two stubs, each measured WITH and WITHOUT OTel (Http + Express instrumentation),
// at 1,000 RPS and uncapped saturation (5 alternating runs each):
//   stub-capture: captures {method, route, status, duration, traceId} into a preallocated
//     typed-array ring buffer; zero scrubber, zero normalizer, no worker, no POST.
//   stub-post:    same capture + 1 gzipped batch POST per second to a loopback collector.
import { fork, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { performance, monitorEventLoopDelay } from 'node:perf_hooks'
import { setTimeout as wait } from 'node:timers/promises'
import { gzip, gunzipSync } from 'node:zlib'
import { promisify } from 'node:util'
import { createRequire } from 'node:module'
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { summarizePairs } from './stats-util.mjs'

const gzipAsync = promisify(gzip)
const now = () => performance.now()
if (process.send) process.on('disconnect', () => process.exit(0))

const role = process.argv[2]
const host = '127.0.0.1'
const WT_ROOT = path.resolve(process.env.WT_ROOT || 'C:/Users/vikas/AppData/Local/Temp/sdk-wt/be13483')
const COLLECTOR_PORT = 19231
const APP_PORT = 19232
const toUrl = (p) => pathToFileURL(p).href

if (role === 'collector') {
  const http = await import('node:http')
  let posts = 0, wireBytes = 0, events = 0
  process.on('message', (msg) => {
    if (msg === 'reset') { posts = 0; wireBytes = 0; events = 0; process.send(true); return }
    process.send({ totalPosts: posts, totalWireBytes: wireBytes, totalEvents: events, avgEventsPerPost: posts ? events / posts : 0 })
    posts = 0; wireBytes = 0; events = 0
  })
  http.createServer(async (req, res) => {
    const chunks = []
    for await (const ch of req) chunks.push(ch)
    const b = Buffer.concat(chunks)
    const raw = b.length && b[0] === 31 ? gunzipSync(b) : b
    posts++
    wireBytes += b.length
    try { events += JSON.parse(raw).count ?? 0 } catch {}
    res.setHeader('Content-Type', 'application/json')
    res.end('{"ok":true}')
  }).listen(COLLECTOR_PORT, host, () => process.send(true))
} else if (role === 'app') {
  const variant = process.argv[3] // off | capture | capture-otel | post | post-otel
  const useOtel = variant.endsWith('-otel')
  const usePost = variant.startsWith('post')
  const isStub = variant !== 'off'
  const req = createRequire(import.meta.url)

  let otelProvider = null, otelDisable = null, traceApi = null
  if (useOtel) {
    traceApi = req(path.join(WT_ROOT, 'node_modules/@opentelemetry/api')).trace
    const { NodeTracerProvider } = req(path.join(WT_ROOT, 'node_modules/@opentelemetry/sdk-trace-node'))
    const { registerInstrumentations } = req(path.join(WT_ROOT, 'node_modules/@opentelemetry/instrumentation'))
    const { HttpInstrumentation } = req(path.join(WT_ROOT, 'node_modules/@opentelemetry/instrumentation-http'))
    const { ExpressInstrumentation } = req(path.join(WT_ROOT, 'node_modules/@opentelemetry/instrumentation-express'))
    const { SimpleSpanProcessor } = req(path.join(WT_ROOT, 'node_modules/@opentelemetry/sdk-trace-base'))
    const noopExp = { export(_s, cb) { cb({ code: 0 }) }, shutdown() { return Promise.resolve() } }
    otelProvider = new NodeTracerProvider({ spanProcessors: [new SimpleSpanProcessor(noopExp)] })
    otelProvider.register()
    otelDisable = registerInstrumentations({ instrumentations: [new HttpInstrumentation(), new ExpressInstrumentation()] })
  }

  // Preallocated typed-array ring buffer (65,536 slots, 0 heap alloc per request)
  const CAP = 65536
  const MASK = CAP - 1
  const methods = new Uint8Array(CAP)     // 1=GET, 2=POST, ...
  const statuses = new Uint16Array(CAP)
  const durations = new Float32Array(CAP)
  const traceHi = new Uint32Array(CAP)
  const traceLo = new Uint32Array(CAP)
  const routes = new Uint16Array(CAP)
  const routeTable = []
  const routeIds = new Map()
  let writeIdx = 0
  let readIdx = 0
  let dropped = 0
  let flushTimer = null
  let pendingPosts = new Set()

  function getRouteId(r) {
    let id = routeIds.get(r)
    if (id === undefined) { id = routeTable.length; routeTable.push(r); routeIds.set(r, id) }
    return id
  }

  async function flushOnce() {
    const count = Math.min(writeIdx - readIdx, CAP)
    if (count <= 0) return
    const items = new Array(count)
    for (let i = 0; i < count; i++) {
      const idx = (readIdx + i) & MASK
      items[i] = [methods[idx], routes[idx], statuses[idx], durations[idx], traceHi[idx], traceLo[idx]]
    }
    readIdx += count
    const raw = Buffer.from(JSON.stringify({ count, routes: routeTable, items }))
    const gz = await gzipAsync(raw, { level: 1 })
    const p = fetch(`http://${host}:${COLLECTOR_PORT}/batch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-encoding': 'gzip' },
      body: gz,
    }).then((r) => r.text()).catch(() => {})
    pendingPosts.add(p)
    p.finally(() => pendingPosts.delete(p))
  }

  const expressMod = await import('express')
  const app = expressMod.default()
  if (isStub) {
    app.use((r, res, next) => {
      const t0 = now()
      const traceId = useOtel ? (traceApi.getActiveSpan()?.spanContext().traceId ?? '') : ''
      res.once('finish', () => {
        if (writeIdx - readIdx >= CAP) { dropped++; return }
        const idx = writeIdx & MASK
        methods[idx] = r.method === 'GET' ? 1 : r.method === 'POST' ? 2 : 0
        routes[idx] = getRouteId(r.path || '/')
        statuses[idx] = res.statusCode
        durations[idx] = now() - t0
        if (traceId.length >= 16) {
          traceHi[idx] = parseInt(traceId.slice(0, 8), 16) >>> 0
          traceLo[idx] = parseInt(traceId.slice(8, 16), 16) >>> 0
        } else {
          traceHi[idx] = 0; traceLo[idx] = 0
        }
        writeIdx++
      })
      next()
    })
  }
  app.get('/api/v1/test-workload', (_, res) => {
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ status: 'ok', time: Date.now() }))
  })

  let start, cpu0, tcpu0, elu0, peak
  const lag = monitorEventLoopDelay({ resolution: 5 })
  const rssTimer = setInterval(() => { const r = process.memoryUsage.rss(); if (r > peak) peak = r }, 50)
  rssTimer.unref?.()

  process.on('message', async (x) => {
    if (x === 'start') {
      readIdx = writeIdx; dropped = 0
      if (usePost && !flushTimer) {
        flushTimer = setInterval(() => { void flushOnce() }, 1000)
        flushTimer.unref?.()
      }
      peak = process.memoryUsage.rss()
      lag.reset(); lag.enable()
      start = now()
      cpu0 = process.cpuUsage()
      tcpu0 = typeof process.threadCpuUsage === 'function' ? process.threadCpuUsage() : null
      elu0 = performance.eventLoopUtilization()
      process.send(true)
    } else if (x === 'end') {
      const t = now() - start
      const u = process.cpuUsage(cpu0)
      const tu = tcpu0 ? process.threadCpuUsage(tcpu0) : null
      const elu = performance.eventLoopUtilization(elu0)
      lag.disable()
      if (flushTimer) { clearInterval(flushTimer); flushTimer = null }
      if (usePost) { await flushOnce(); await Promise.allSettled([...pendingPosts]) }
      const cpuTotalUs = u.user + u.system
      const mainCpuUs = tu ? tu.user + tu.system : null
      process.send({
        durationMs: t,
        cpuPct: cpuTotalUs / 10 / t,
        cpuTotalUs,
        mainCpuUs,
        mainCpuPct: mainCpuUs !== null ? mainCpuUs / 10 / t : null,
        mainElu: elu,
        peakMiB: peak / 1048576,
        loopP99: lag.percentile(99) / 1e6,
        stubDropped: dropped,
        stubCaptured: writeIdx - (usePost ? 0 : 0),
      })
    } else if (x === 'stop') {
      clearInterval(rssTimer)
      if (flushTimer) clearInterval(flushTimer)
      if (otelDisable) otelDisable()
      if (otelProvider) await otelProvider.shutdown()
      process.exit(0)
    }
  })
  const server = app.listen(APP_PORT, host, () => process.send(true))
  server.keepAliveTimeout = 65000
} else if (role === 'pair') {
  const variant = process.argv[3]
  const rate = Number(process.argv[4])
  const duration = Number(process.argv[5])
  const sdkFirst = process.argv[6] === '1'
  const ask = async (p, x) => { p.send(x); return (await once(p, 'message'))[0] }
  const spawnRole = async (...a) => {
    const p = fork(new URL(import.meta.url), a, { execArgv: [] })
    p.on('exit', (c) => { if (c) process.exit(c) })
    await once(p, 'message')
    return p
  }
  const http = await import('node:http')
  const col = await spawnRole('collector')
  const modes = sdkFirst ? [variant, 'off'] : ['off', variant]
  for (const m of modes) {
    const app = await spawnRole('app', m)
    const agent = new http.Agent({ keepAlive: true, maxSockets: 256, maxFreeSockets: 256 })
    async function load(r, secs) {
      const lat = []; let active = 0, issued = 0, failed = 0, completed = 0, missed = 0
      const start = now(), end = start + secs * 1000
      function req() {
        active++; const at = now()
        const rq = http.get({ host, port: APP_PORT, path: '/api/v1/test-workload', agent }, (res) => {
          res.resume(); res.once('end', () => { active--; if (res.statusCode !== 200) { failed++; return } const t = now(); lat.push(t - at); if (t <= end) completed++ })
        })
        rq.on('error', () => { active--; failed++ })
        rq.setTimeout(10000, () => rq.destroy())
      }
      if (r <= 0) {
        while (now() < end) { while (active < 256 && now() < end) { issued++; req() } await wait(1) }
      } else {
        while (now() < end) {
          const due = Math.floor(((now() - start) * r) / 1000)
          while (issued < due && issued < r * secs) { issued++; if (active < 256) req(); else missed++ }
          await wait(1)
        }
        missed += r * secs - issued
      }
      while (active) await wait(2)
      lat.sort((a, b) => a - b)
      const q = (p) => lat.length ? lat[Math.floor(lat.length * p)] : NaN
      return { rps: completed / secs, completed, ok: lat.length, failed, missed, p50: q(0.5), p95: q(0.95), p99: q(0.99) }
    }
    await load(1000, 3)
    await ask(col, 'reset')
    await ask(app, 'start')
    const res = await load(rate, duration)
    const st = await ask(app, 'end')
    const colSt = await ask(col, 'counts')
    console.log('STUB ' + JSON.stringify({ mode: m === 'off' ? 'off' : 'on', variant: m, ...res, ...st, collector: colSt }))
    agent.destroy()
    app.send('stop')
    await once(app, 'exit')
  }
  col.kill()
} else {
  // Orchestrator mode
  const variants = process.env.VARIANTS ? process.env.VARIANTS.split(',') : ['capture', 'capture-otel', 'post', 'post-otel']
  const rates = [1000, 0] // 0 = uncapped saturation
  const runs = Number(process.env.RUNS || 5)
  const duration = Number(process.env.SECONDS || 15)
  const outJson = path.resolve('perf-results/root-cause', process.env.OUT_PREFIX ? `${process.env.OUT_PREFIX}.json` : 'phase2b-stub-floor.json')
  const outTxt = path.resolve('perf-results/root-cause', process.env.OUT_PREFIX ? `${process.env.OUT_PREFIX}.txt` : 'phase2b-stub-floor.txt')
  const all = {}
  const lines = [`=== Phase 2b Stub-Floor Calibration (${new Date().toISOString()}) ===`, `Node: ${process.version}, WT_ROOT: ${WT_ROOT}`]

  for (const variant of variants) {
    all[variant] = {}
    for (const rate of rates) {
      const rateLabel = rate === 0 ? 'sat' : String(rate)
      const pairs = []
      let validCount = 0
      for (let attempt = 1; attempt <= runs + 2 && validCount < runs; attempt++) {
        const sdkFirst = (attempt - 1) % 2 === 1
        const r = spawnSync(process.execPath, [path.resolve('scratch/diag/stub-floor-bench.mjs'), 'pair', variant, String(rate), String(duration), sdkFirst ? '1' : '0'], { encoding: 'utf8', timeout: 120000 })
        const res = [...(r.stdout || '').matchAll(/^STUB (.+)$/gm)].map((m) => JSON.parse(m[1]))
        const off = res.find((x) => x.mode === 'off')
        const on = res.find((x) => x.mode === 'on')
        const reasons = []
        if (r.status !== 0) reasons.push(`exit=${r.status} ${(r.stderr || '').slice(0, 120)}`)
        if (!off || !on) reasons.push('missing result')
        else {
          if (rate === 1000 && (off.p95 >= 5 || off.failed > 0)) reasons.push(`OFF 1k gate fail p95=${off.p95.toFixed(2)}`)
          if (on.failed > 0) reasons.push(`ON failed=${on.failed}`)
        }
        const valid = reasons.length === 0
        if (valid) validCount++
        pairs.push({ run: attempt, sdkFirst: sdkFirst ? 1 : 0, valid, reasons, off, on })
      }
      const s = summarizePairs(pairs, rate)
      all[variant][rateLabel] = { pairs, summary: s }
      const line = `${variant} @ ${rateLabel}: valid=${s.validCount}/${s.validCount + s.discardedCount} | OFF=${s.off.rps.med.toFixed(1)} RPS, ${s.off.p95.med.toFixed(2)}ms, ${s.off.cpuPct.med.toFixed(1)}%, ${s.off.peakMiB.med.toFixed(1)}MiB | ON=${s.on.rps.med.toFixed(1)} RPS, ${s.on.p95.med.toFixed(2)}ms, ${s.on.cpuPct.med.toFixed(1)}%, ${s.on.peakMiB.med.toFixed(1)}MiB | OVH thr=${s.overhead.thrPct.toFixed(2)}%, p95=+${s.overhead.p95Ms.toFixed(2)}ms, cpu=+${s.overhead.cpuPp.toFixed(2)}pp (+${s.overhead.cpuUsPerReqDelta.med?.toFixed(1)} us/req), mem=+${s.overhead.memMiB.toFixed(2)}MiB`
      lines.push(line)
      console.log(line)
      writeFileSync(outTxt, lines.join('\n') + '\n', 'utf8')
      writeFileSync(outJson, JSON.stringify(all, null, 2), 'utf8')
    }
  }
}
