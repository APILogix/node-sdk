// Unified forensic benchmark child/parent runner (single rate, single pair per invocation).
// Does NOT modify src/ or scripts/. Supports worktree selection, remote-config overrides,
// collector POST/batch/wire accounting, process.threadCpuUsage(), ELU, worker telemetry,
// OTel-only modes, no-op sink, and custom dist variant paths.
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { performance, monitorEventLoopDelay } from 'node:perf_hooks'
import { setTimeout as wait } from 'node:timers/promises'
import { gunzipSync } from 'node:zlib'
import { pathToFileURL } from 'node:url'
import path from 'node:path'

const now = () => performance.now()
if (process.send) process.on('disconnect', () => process.exit(0))

const role = process.argv[2]
const host = '127.0.0.1'
const COLLECTOR_PORT = Number(process.env.COLLECTOR_PORT || 19221)
const APP_PORT = Number(process.env.APP_PORT || 19222)
const WT_ROOT = path.resolve(process.env.WT_ROOT || process.cwd())
const DIST_ROOT = path.resolve(process.env.DIST_ROOT || path.join(WT_ROOT, 'dist'))
const MODE_KIND = process.env.MODE_KIND || 'full-sdk' // full-sdk | sdk-no-mw | otel-only | otel-http | otel-express | noop-mw
const CONFIG_OVERRIDE = process.env.CONFIG_OVERRIDE ? JSON.parse(process.env.CONFIG_OVERRIDE) : {}
const SPAN_RATE = Number(process.env.SPAN_RATE ?? 1)
const VERIFY_IDS = process.env.VERIFY_IDS !== '0'
const MAX_SOCKETS = Number(process.env.MAX_SOCKETS || 256)
const WARMUP_RATE = Number(process.env.WARMUP_RATE ?? 1000)
const WARMUP_SEC = Number(process.env.WARMUP_SEC ?? 3)
const DURATION_SEC = Number(process.env.SECONDS_PER_RUN || 15)
const RATE = Number(process.env.RATE || 1000)
const NOOP_SINK = process.env.NOOP_SINK === '1'
const TRACK_WORKER_IPC = process.env.TRACK_WORKER_IPC === '1'
const CHECK_PREFLIGHT = process.env.CHECK_PREFLIGHT === '1'
const PROFILE_OUT = process.env.PROFILE_OUT || ''

const toUrl = (p) => pathToFileURL(p).href
const send = (x) => process.send(x)
const ask = async (p, x) => {
  p.send(x)
  return (await once(p, 'message'))[0]
}
const spawnRole = async (...args) => {
  const p = fork(new URL(import.meta.url), args, { env: process.env })
  p.on('exit', (code) => {
    if (code) process.exit(code)
  })
  await once(p, 'message')
  return p
}

function deepMerge(target, patch) {
  for (const [k, v] of Object.entries(patch || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v) && target[k] && typeof target[k] === 'object') {
      deepMerge(target[k], v)
    } else {
      target[k] = v
    }
  }
  return target
}

if (role === 'collector') {
  const { TEST_REMOTE_CONFIG } = await import(toUrl(path.join(WT_ROOT, 'dist-tests/tests/fixtures/remote-config.js')))
  const c = structuredClone(TEST_REMOTE_CONFIG)
  Object.assign(c.features, { tracing: true, requestCapture: true, errors: true, metrics: true })
  Object.assign(c.sampling, { traces: 1, requests: 1, errors: 1, metrics: 1, spans: SPAN_RATE })
  if (process.env.ADAPTIVE === '1') c.sampling.adaptive = true
  for (const [name, r] of Object.entries(c.transport.routes)) {
    Object.assign(r, { url: `http://${host}:${COLLECTOR_PORT}/api/v1/${name}`, flushIntervalMs: 100 })
  }
  deepMerge(c, CONFIG_OVERRIDE)

  let counts = {}
  let totalPosts = 0
  let totalEvents = 0
  let totalWireBytes = 0
  let totalRawBytes = 0
  let postsByRoute = {}
  let eventsByRoute = {}
  let batchSizes = []
  let costWarnings = 0
  const ids = new Set()
  const traces = new Map()
  const embedded = new Set()
  const standalone = new Set()

  process.on('message', (msg) => {
    if (msg === 'reset') {
      counts = {}
      totalPosts = 0
      totalEvents = 0
      totalWireBytes = 0
      totalRawBytes = 0
      postsByRoute = {}
      eventsByRoute = {}
      batchSizes = []
      costWarnings = 0
      ids.clear()
      traces.clear()
      embedded.clear()
      standalone.clear()
      send(true)
      return
    }
    if (VERIFY_IDS) {
      counts.unpaired = [...traces.values()].filter((v) => v !== 3).length
      counts.unique = ids.size
      counts.embedded = embedded.size
      if (c.sampling.spans === 1) {
        counts.missingSpans = [...embedded].filter((id) => !standalone.has(id)).length
        counts.extraSpans = [...standalone].filter((id) => !embedded.has(id)).length
      }
    }
    batchSizes.sort((a, b) => a - b)
    const q = (arr, p) => (arr.length ? arr[Math.floor(arr.length * p)] : 0)
    const avgEventsPerPost = totalPosts > 0 ? totalEvents / totalPosts : 0
    send({
      events: counts,
      collector: {
        totalPosts,
        totalEvents,
        totalWireBytes,
        totalRawBytes,
        postsByRoute,
        eventsByRoute,
        avgEventsPerPost,
        batchSizeMin: batchSizes[0] ?? 0,
        batchSizeP50: q(batchSizes, 0.5),
        batchSizeMax: batchSizes[batchSizes.length - 1] ?? 0,
      },
    })
    counts = {}
    totalPosts = 0
    totalEvents = 0
    totalWireBytes = 0
    totalRawBytes = 0
    postsByRoute = {}
    eventsByRoute = {}
    batchSizes = []
    ids.clear()
    traces.clear()
    embedded.clear()
    standalone.clear()
  })

  const http = await import('node:http')
  const server = http.createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    res.setHeader('Content-Type', 'application/json')
    if (req.url === '/v1/init') {
      return res.end(JSON.stringify({ success: true, ...c.sdk, config: c }))
    }
    const b = Buffer.concat(chunks)
    const raw = b.length && b[0] === 31 ? gunzipSync(b) : b
    const body = raw.length ? JSON.parse(raw) : {}
    const evs = body.events ?? []
    const routeName = (req.url || '').split('/').pop() || 'unknown'
    totalPosts++
    totalEvents += evs.length
    totalWireBytes += b.length
    totalRawBytes += raw.length
    postsByRoute[routeName] = (postsByRoute[routeName] ?? 0) + 1
    eventsByRoute[routeName] = (eventsByRoute[routeName] ?? 0) + evs.length
    batchSizes.push(evs.length)
    for (const e of evs) {
      counts[e.type] = (counts[e.type] ?? 0) + 1
      if (VERIFY_IDS) {
        if (!e.eventId || ids.has(e.eventId)) counts.invalid = (counts.invalid ?? 0) + 1
        ids.add(e.eventId)
        if (e.type === 'span') standalone.add(e.traceId + ':' + e.spanId)
        if (e.type === 'trace' && e.rootSpan) {
          const stack = [e.rootSpan]
          while (stack.length) {
            const node = stack.pop()
            embedded.add(e.traceId + ':' + node.spanId)
            if (Array.isArray(node.children)) stack.push(...node.children)
          }
        }
        if (e.type === 'trace' || e.type === 'request') {
          const bit = e.type === 'request' ? 1 : 2
          const mask = traces.get(e.traceId) ?? 0
          if (!e.traceId || (mask & bit)) counts.badTrace = (counts.badTrace ?? 0) + 1
          traces.set(e.traceId, mask | bit)
        }
      }
    }
    res.end('{"success":true}')
  })
  server.listen(COLLECTOR_PORT, host, () => send(true))
} else if (role === 'app') {
  const mode = process.argv[3]
  const isOn = mode === 'on'
  let sdk = null
  let otelProvider = null
  let otelReset = null
  let counters = null
  let getWorkerStats = null
  let getPipelineExtra = null
  let getTransportDebug = null
  let stderrWarns = 0
  let dropWarns = 0
  let overloadWarns = 0
  let discardWarns = 0

  // Capture stderr warn counts without suppressing or altering behavior
  const origStderrWrite = process.stderr.write.bind(process.stderr)
  process.stderr.write = (chunk, ...args) => {
    const s = String(chunk)
    if (s.includes('WARN') || s.includes('warn') || s.includes('budget exceeded')) stderrWarns++
    if (s.includes('drop') || s.includes('Drop')) dropWarns++
    if (s.includes('overload') || s.includes('Overload')) overloadWarns++
    if (s.includes('discard')) discardWarns++
    return origStderrWrite(chunk, ...args)
  }

  // Optional no-op sink at fetch level (for fetch-only checks; full no-gzip no-fetch uses dist variant)
  if (isOn && NOOP_SINK && MODE_KIND === 'fetch-noop') {
    const origFetch = globalThis.fetch
    globalThis.fetch = async (url, init) => {
      if (String(url).includes(`:${COLLECTOR_PORT}/api/v1/`)) {
        return new Response('{"success":true}', { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return origFetch(url, init)
    }
  }

  // Optional worker CPU/ELU telemetry via diagnostic worker_threads wrapper (never modifies src/)
  let activeWorkers = []
  if (isOn && TRACK_WORKER_IPC) {
    const wtMod = await import('node:worker_threads')
    // Can't mutate ESM exports, so read global telemetry hook populated by variant if present
  }

  if (isOn && (MODE_KIND === 'otel-only' || MODE_KIND === 'otel-http' || MODE_KIND === 'otel-express')) {
    const { createRequire } = await import('node:module')
    const req = createRequire(import.meta.url)
    const { NodeTracerProvider } = req(path.join(WT_ROOT, 'node_modules/@opentelemetry/sdk-trace-node'))
    const { registerInstrumentations } = req(path.join(WT_ROOT, 'node_modules/@opentelemetry/instrumentation'))
    const { HttpInstrumentation } = req(path.join(WT_ROOT, 'node_modules/@opentelemetry/instrumentation-http'))
    const { ExpressInstrumentation } = req(path.join(WT_ROOT, 'node_modules/@opentelemetry/instrumentation-express'))
    const { SimpleSpanProcessor } = req(path.join(WT_ROOT, 'node_modules/@opentelemetry/sdk-trace-base'))

    const noopExporter = { export(_spans, cb) { cb({ code: 0 }) }, shutdown() { return Promise.resolve() } }
    otelProvider = new NodeTracerProvider({ spanProcessors: [new SimpleSpanProcessor(noopExporter)] })
    otelProvider.register()
    const insts = []
    if (MODE_KIND === 'otel-only' || MODE_KIND === 'otel-http') insts.push(new HttpInstrumentation())
    if (MODE_KIND === 'otel-only' || MODE_KIND === 'otel-express') insts.push(new ExpressInstrumentation())
    const disable = registerInstrumentations({ instrumentations: insts })
    otelReset = async () => { disable(); await otelProvider.shutdown() }
  } else if (isOn && MODE_KIND !== 'noop-mw') {
    sdk = await import(toUrl(path.join(DIST_ROOT, 'index.js')))
    process.env.LYNKTRACE_ENDPOINT = `http://${host}:${COLLECTOR_PORT}`
    await sdk.init({ apiKey: 'local-benchmark-synthetic', initTimeoutMs: 10000 })
    if (!sdk.getHealth().initialized) throw Error('init failed')
    const pd = await import(toUrl(path.join(DIST_ROOT, 'processors/pipeline-dispatch.js')))
    counters = pd.pipelineStats
    getWorkerStats = pd.__diagWorkerStats || null
    const ep = await import(toUrl(path.join(DIST_ROOT, 'core/event-pipeline.js')))
    getPipelineExtra = () => ({
      pendingDrops: ep.getPendingPipelineDrops?.() ?? null,
    })
    try {
      const trMod = await import(toUrl(path.join(DIST_ROOT, 'transport/transport-router.js')))
      getTransportDebug = () => trMod.TransportRouter.getInstance()?.getDebugState?.() ?? null
    } catch {}
  }

  const expressMod = await import('express')
  const app = expressMod.default()
  if (isOn && MODE_KIND === 'noop-mw') {
    app.use((_req, _res, next) => next())
  } else if (isOn && sdk && MODE_KIND !== 'sdk-no-mw') {
    const exp = await import(toUrl(path.join(DIST_ROOT, 'instrumentation/express.js')))
    app.use(exp.lynktraceMiddleware())
  }
  app.get('/api/v1/test-workload', (_, res) => {
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ status: 'ok', time: Date.now() }))
  })

  let start, cpu0, tcpu0, elu0, peak, initial, w0, warn0, td0
  const hasThreadCpu = typeof process.threadCpuUsage === 'function'
  const profileSession = isOn && PROFILE_OUT ? new (await import('node:inspector/promises')).Session() : null
  if (profileSession) profileSession.connect()
  const lag = monitorEventLoopDelay({ resolution: 5 })
  const rssTimer = setInterval(() => {
    const r = process.memoryUsage.rss()
    if (r > peak) peak = r
  }, 50)
  rssTimer.unref?.()

  process.on('message', async (x) => {
    if (x === 'start') {
      initial = counters?.()
      w0 = getWorkerStats ? await getWorkerStats() : null
      warn0 = { stderrWarns, dropWarns, overloadWarns, discardWarns }
      td0 = getTransportDebug ? getTransportDebug() : null
      if (profileSession) {
        await profileSession.post('Profiler.enable')
        await profileSession.post('HeapProfiler.startSampling', {
          samplingInterval: 65536,
          includeObjectsCollectedByMajorGC: true,
          includeObjectsCollectedByMinorGC: true,
        })
        await profileSession.post('Profiler.start')
      }
      peak = process.memoryUsage.rss()
      lag.reset()
      lag.enable()
      start = now()
      cpu0 = process.cpuUsage()
      tcpu0 = hasThreadCpu ? process.threadCpuUsage() : null
      elu0 = performance.eventLoopUtilization()
      send(true)
    } else if (x === 'end') {
      const t = now() - start
      const u = process.cpuUsage(cpu0)
      const tu = tcpu0 ? process.threadCpuUsage(tcpu0) : null
      const elu = performance.eventLoopUtilization(elu0)
      lag.disable()
      if (profileSession) {
        const cpuData = await profileSession.post('Profiler.stop')
        const allocData = await profileSession.post('HeapProfiler.stopSampling')
        const { writeFileSync } = await import('node:fs')
        writeFileSync(PROFILE_OUT, JSON.stringify({ cpuProfile: cpuData.profile, heapProfile: allocData.profile, durationMs: t }))
        profileSession.disconnect()
      }
      const totals = counters?.()
      const w1 = getWorkerStats ? await getWorkerStats() : null
      const td1 = getTransportDebug ? getTransportDebug() : null
      let transportStats = null
      if (td1) {
        const flushReasonsDelta = {}
        if (td1.flushReasons) {
          for (const [r, cnts] of Object.entries(td1.flushReasons)) {
            const prev = td0?.flushReasons?.[r] || {}
            const d = {}
            let any = false
            for (const [k, v] of Object.entries(cnts)) {
              const dv = v - (prev[k] ?? 0)
              d[k] = dv
              if (dv > 0) any = true
            }
            if (any) flushReasonsDelta[r] = d
          }
        }
        transportStats = {
          flushReasonsDelta,
          droppedDelta: (td1.droppedEvents?.length ?? 0) - (td0?.droppedEvents?.length ?? 0),
          droppedByRouteDelta: td1.droppedByRoute ? Object.fromEntries(
            Object.entries(td1.droppedByRoute).map(([r, v]) => [r, v - (td0?.droppedByRoute?.[r] ?? 0)])
          ) : null,
          queueHighWaterMark: td1.queueHighWaterMark ?? null,
          rateLimitDeferralsDelta: td1.rateLimitDeferrals ? Object.fromEntries(
            Object.entries(td1.rateLimitDeferrals).map(([r, v]) => [r, v - (td0?.rateLimitDeferrals?.[r] ?? 0)])
          ) : null,
          resolvedRoutes: td1.resolvedRoutes ?? null,
          maxBytesPerSecond: td1.maxBytesPerSecond ?? null,
          maxPostsPerSecond: td1.maxPostsPerSecond ?? null,
          maxPostsPerRoutePerSecond: td1.maxPostsPerRoutePerSecond ?? null,
          maxGlobalPostsPerSecond: td1.maxGlobalPostsPerSecond ?? null,
          queuedAtEnd: td1.queuedEvents ?? null,
        }
      }
      const mem = process.memoryUsage()
      const cpuTotalUs = u.user + u.system
      const mainCpuUs = tu ? tu.user + tu.system : null
      const workerCpuUs = w0 && w1 ? (w1.threadCpuUs - w0.threadCpuUs) : null
      const workerElu = w1 ? w1.elu : null
      send({
        durationMs: t,
        cpuPct: cpuTotalUs / 10 / t,
        cpuTotalUs,
        cpuUserUs: u.user,
        cpuSystemUs: u.system,
        mainCpuPct: mainCpuUs !== null ? mainCpuUs / 10 / t : null,
        mainCpuUs,
        mainElu: elu,
        workerCpuUs,
        workerCpuPct: workerCpuUs !== null ? workerCpuUs / 10 / t : null,
        workerElu,
        peakMiB: peak / 1048576,
        endMemMiB: {
          rss: mem.rss / 1048576,
          heapUsed: mem.heapUsed / 1048576,
          heapTotal: mem.heapTotal / 1048576,
          external: mem.external / 1048576,
          arrayBuffers: mem.arrayBuffers / 1048576,
        },
        loopP50: lag.percentile(50) / 1e6,
        loopP95: lag.percentile(95) / 1e6,
        loopP99: lag.percentile(99) / 1e6,
        loopMax: lag.max / 1e6,
        warns: {
          stderr: stderrWarns - warn0.stderrWarns,
          drop: dropWarns - warn0.dropWarns,
          overload: overloadWarns - warn0.overloadWarns,
          discard: discardWarns - warn0.discardWarns,
        },
        ...(totals && {
          workerCompleted: totals.completed - initial.completed,
          localFallback: totals.local - initial.local,
          workerPending: totals.pending,
        }),
        ...(getPipelineExtra ? getPipelineExtra() : {}),
        ...(transportStats ? { transportStats } : {}),
      })
    } else if (x === 'flush') {
      await sdk?.flush(8000)
      await wait(350)
      send(true)
    } else if (x === 'stop') {
      clearInterval(rssTimer)
      if (otelReset) await otelReset()
      await sdk?.shutdown()
      process.exit(0)
    }
  })

  const server = app.listen(APP_PORT, host, () => send(true))
  server.keepAliveTimeout = 65000
} else {
  const http = await import('node:http')
  const collector = await spawnRole('collector')
  const modes = process.env.SDK_ONLY ? ['on'] : process.env.OFF_ONLY ? ['off'] : process.env.SDK_FIRST === '1' ? ['on', 'off'] : ['off', 'on']
  for (const mode of modes) {
    const app = await spawnRole('app', mode)
    const agent = new http.Agent({ keepAlive: true, maxSockets: MAX_SOCKETS, maxFreeSockets: MAX_SOCKETS })
    async function load(r, seconds) {
      const lat = []
      let active = 0, issued = 0, failed = 0, completed = 0, missed = 0
      const start = now(), end = start + seconds * 1000
      function request() {
        active++
        const at = now()
        const req = http.get({ host, port: APP_PORT, path: '/api/v1/test-workload', agent }, (res) => {
          res.resume()
          res.once('end', () => {
            active--
            if (res.statusCode !== 200) { failed++; return }
            const time = now()
            lat.push(time - at)
            if (time <= end) completed++
          })
        })
        req.on('error', () => { active--; failed++ })
        req.setTimeout(10000, () => req.destroy())
      }
      if (r <= 0) {
        // Uncapped closed-loop saturation mode (keep MAX_SOCKETS in flight)
        while (now() < end) {
          while (active < MAX_SOCKETS && now() < end) { issued++; request() }
          await wait(1)
        }
      } else {
        while (now() < end) {
          const due = Math.floor(((now() - start) * r) / 1000)
          while (issued < due && issued < r * seconds) {
            issued++
            if (active < MAX_SOCKETS) request()
            else missed++
          }
          await wait(1)
        }
        missed += r * seconds - issued
      }
      while (active) await wait(2)
      lat.sort((a, b) => a - b)
      const q = (p) => lat.length ? lat[Math.floor(lat.length * p)] : NaN
      return { rps: completed / seconds, completed, ok: lat.length, failed, missed, p50: q(0.5), p95: q(0.95), p99: q(0.99) }
    }
    if (WARMUP_SEC > 0) await load(WARMUP_RATE, WARMUP_SEC)
    await ask(app, 'flush')
    await ask(collector, 'reset')
    await ask(app, 'start')
    const result = await load(RATE, DURATION_SEC)
    const stats = await ask(app, 'end')
    await ask(app, 'flush')
    const col = await ask(collector, 'counts')
    console.log('RESULT ' + JSON.stringify({ rate: RATE, mode, modeKind: MODE_KIND, duration: DURATION_SEC, ...result, ...stats, ...col }))
    agent.destroy()
    app.send('stop')
    await once(app, 'exit')
  }
  collector.kill()
}
