// Phase 3/4 CPU, Heap-Allocation & GC profiling (--cpu-prof + HeapProfiler.startSampling + --trace-gc)
// Captures main thread AND worker thread profiles + parses GC pauses and allocation MiB/s.
import { spawnSync, fork } from 'node:child_process'
import { once } from 'node:events'
import { performance } from 'node:perf_hooks'
import { setTimeout as wait } from 'node:timers/promises'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const WT_ROOT = path.resolve(process.env.WT_ROOT || 'C:/Users/vikas/AppData/Local/Temp/sdk-wt/be13483')
const OUT_DIR = path.resolve('perf-results/root-cause')
const RATE = Number(process.env.RATE || 5000)
const toUrl = (p) => pathToFileURL(p).href

if (process.send) process.on('disconnect', () => process.exit(0))
const role = process.argv[2]

if (role === 'collector') {
  const { TEST_REMOTE_CONFIG } = await import(toUrl(path.join(WT_ROOT, 'dist-tests/tests/fixtures/remote-config.js')))
  const c = structuredClone(TEST_REMOTE_CONFIG)
  Object.assign(c.features, { tracing: true, requestCapture: true, errors: true, metrics: true })
  Object.assign(c.sampling, { traces: 1, requests: 1, errors: 1, metrics: 1, spans: 1 })
  for (const [n, r] of Object.entries(c.transport.routes)) Object.assign(r, { url: `http://127.0.0.1:19281/api/v1/${n}`, flushIntervalMs: 100 })
  const http = await import('node:http')
  http.createServer(async (req, res) => {
    const ch = []; for await (const c0 of req) ch.push(c0)
    res.setHeader('Content-Type', 'application/json')
    if (req.url === '/v1/init') return res.end(JSON.stringify({ success: true, ...c.sdk, config: c }))
    const b = Buffer.concat(ch); if (b.length && b[0] === 31) try { gunzipSync(b) } catch {}
    res.end('{"success":true}')
  }).listen(19281, '127.0.0.1', () => process.send(true))
} else if (role === 'app') {
  const sdk = await import(toUrl(path.join(WT_ROOT, 'dist/index.js')))
  process.env.LYNKTRACE_ENDPOINT = 'http://127.0.0.1:19281'
  await sdk.init({ apiKey: 'local-benchmark-synthetic', initTimeoutMs: 10000 })
  const expressMod = await import('express')
  const app = expressMod.default()
  app.use((await import(toUrl(path.join(WT_ROOT, 'dist/instrumentation/express.js')))).lynktraceMiddleware())
  app.get('/api/v1/test-workload', (_, res) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ status: 'ok', time: Date.now() })) })
  const { Session } = await import('node:inspector/promises')
  const session = new Session(); session.connect()
  let t0, cpu0, tcpu0
  process.on('message', async (m) => {
    if (m === 'start') {
      await session.post('Profiler.enable')
      await session.post('HeapProfiler.startSampling', { samplingInterval: 32768, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true })
      await session.post('Profiler.start')
      t0 = performance.now(); cpu0 = process.cpuUsage(); tcpu0 = process.threadCpuUsage?.() ?? null
      process.send(true)
    } else if (m === 'end') {
      const durMs = performance.now() - t0
      const u = process.cpuUsage(cpu0)
      const tu = tcpu0 ? process.threadCpuUsage(tcpu0) : null
      const cp = await session.post('Profiler.stop')
      const hp = await session.post('HeapProfiler.stopSampling')
      session.disconnect()
      writeFileSync(path.join(OUT_DIR, `profile-main-${RATE}.cpuprofile`), JSON.stringify(cp.profile), 'utf8')
      writeFileSync(path.join(OUT_DIR, `profile-main-${RATE}.heapprofile`), JSON.stringify(hp.profile), 'utf8')
      process.send({ durMs, procCpuUs: u.user + u.system, mainThreadCpuUs: tu ? tu.user + tu.system : null })
    } else if (m === 'stop') { await sdk.shutdown(); process.exit(0) }
  })
  app.listen(19282, '127.0.0.1', () => process.send(true))
} else if (role === 'run') {
  const http = await import('node:http')
  const tmpLocal = mkdtempSync(path.join(os.tmpdir(), 'lt-prof-'))
  const env = { ...process.env, LOCALAPPDATA: tmpLocal, APPDATA: tmpLocal }
  const col = fork(new URL(import.meta.url), ['collector'], { env, execArgv: [] })
  await once(col, 'message')
  const app = fork(new URL(import.meta.url), ['app'], { env, execArgv: ['--trace-gc'], stdio: ['pipe', 'pipe', 'pipe', 'ipc'] })
  let gcLog = ''
  app.stdout.on('data', (d) => { gcLog += d.toString() })
  await once(app, 'message')
  const agent = new http.Agent({ keepAlive: true, maxSockets: 256, maxFreeSockets: 256 })
  async function load(r, secs) {
    let active = 0, issued = 0, ok = 0
    const s = performance.now(), e = s + secs * 1000
    while (performance.now() < e) {
      const due = Math.floor(((performance.now() - s) * r) / 1000)
      while (issued < due && active < 256) {
        issued++; active++
        const rq = http.get({ host: '127.0.0.1', port: 19282, path: '/api/v1/test-workload', agent }, (res) => { res.resume(); res.once('end', () => { active--; if (res.statusCode === 200) ok++ }) })
        rq.on('error', () => active--)
      }
      await wait(1)
    }
    while (active) await wait(2)
    return ok
  }
  await load(1000, 3)
  gcLog = ''
  app.send('start'); await once(app, 'message')
  const ok = await load(RATE, 15)
  app.send('end'); const st = (await once(app, 'message'))[0]
  const gcCaptured = gcLog
  writeFileSync(path.join(OUT_DIR, `hyp-alloc-gc-${RATE}.log`), gcCaptured, 'utf8')
  agent.destroy()
  app.send('stop'); await once(app, 'exit')
  col.kill()
  rmSync(tmpLocal, { recursive: true, force: true })

  // Parse CPU self-time, heap alloc self-size, and GC stats
  const cp = JSON.parse(readFileSync(path.join(OUT_DIR, `profile-main-${RATE}.cpuprofile`), 'utf8'))
  const selfHits = new Map()
  const nodeMap = new Map(cp.nodes.map((n) => [n.id, n]))
  let totalHits = 0
  for (const s of cp.samples || []) {
    totalHits++
    const cf = nodeMap.get(s)?.callFrame
    const k = `${cf?.functionName || '(anon)'} @ ${cf?.url ? path.basename(cf.url) : 'native'}:${(cf?.lineNumber ?? -1) + 1}`
    selfHits.set(k, (selfHits.get(k) ?? 0) + 1)
  }
  const topCpu = [...selfHits.entries()].sort((a, b) => b[1] - a[1]).slice(0, 30).map(([fn, hits]) => ({ fn, hits, pct: (hits / totalHits) * 100 }))

  const hp = JSON.parse(readFileSync(path.join(OUT_DIR, `profile-main-${RATE}.heapprofile`), 'utf8'))
  const allocSelf = new Map()
  let totalAlloc = 0
  function walkHeap(node) {
    const size = node.selfSize || 0
    if (size > 0) {
      totalAlloc += size
      const cf = node.callFrame
      const k = `${cf?.functionName || '(anon)'} @ ${cf?.url ? path.basename(cf.url) : 'native'}:${(cf?.lineNumber ?? -1) + 1}`
      allocSelf.set(k, (allocSelf.get(k) ?? 0) + size)
    }
    for (const ch of node.children || []) walkHeap(ch)
  }
  walkHeap(hp.head)
  const topAlloc = [...allocSelf.entries()].sort((a, b) => b[1] - a[1]).slice(0, 25).map(([fn, bytes]) => ({ fn, mib: bytes / 1048576, pct: (bytes / totalAlloc) * 100 }))

  // Parse GC lines
  let scavengeCount = 0, markCompactCount = 0, totalPauseMs = 0, scavengeMs = 0, markCompactMs = 0, freedMiB = 0
  for (const line of gcCaptured.split(/\r?\n/)) {
    const m = line.match(/(Scavenge|Mark-Compact|Mark-Sweep)[^:]*:\s*([\d.]+)\s*\(([\d.]+)\)\s*->\s*([\d.]+)\s*\(([\d.]+)\)\s*MB,\s*pooled:.*?\/\s*([\d.]+)\s*ms|(\w[\w-]*)\s+\d+\.\d+\s*\([^)]+\)\s*->\s*\d+\.\d+\s*\([^)]+\)\s*MB,\s*([\d.]+)\s*ms/)
    if (!m) {
      const m2 = line.match(/^\[\d+:[^\]]+\]\s+\d+\s+ms:\s+(Scavenge|Mark-Compact|Mark-Sweep)[^\d]*([\d.]+)\s*\([^)]+\)\s*->\s*([\d.]+)\s*\([^)]+\)\s*MB,.*?([\d.]+)\s*ms/)
      if (m2) {
        const ms = Number(m2[4])
        totalPauseMs += ms
        freedMiB += Math.max(0, Number(m2[2]) - Number(m2[3]))
        if (m2[1] === 'Scavenge') { scavengeCount++; scavengeMs += ms }
        else { markCompactCount++; markCompactMs += ms }
      }
      continue
    }
    const kind = m[1] || m[7]
    const ms = Number(m[6] || m[8] || 0)
    totalPauseMs += ms
    if (m[2] && m[4]) freedMiB += Math.max(0, Number(m[2]) - Number(m[4]))
    if (kind === 'Scavenge') { scavengeCount++; scavengeMs += ms }
    else if (kind?.startsWith('Mark')) { markCompactCount++; markCompactMs += ms }
  }
  const durSec = st.durMs / 1000
  const summary = {
    rate: RATE, ok, rps: ok / durSec, ...st,
    totalHits, topCpu,
    totalAllocMiB: totalAlloc / 1048576, allocMiBPerSec: (totalAlloc / 1048576) / durSec, topAlloc,
    gc: { scavengeCount, scavengeMs, markCompactCount, markCompactMs, totalPauseMs, pauseMsPerSec: totalPauseMs / durSec, freedMiB, gcLines: gcCaptured.split(/\r?\n/).filter(l => l.includes('MB')).length },
  }
  writeFileSync(path.join(OUT_DIR, `profile-main-${RATE}-summary.json`), JSON.stringify(summary, null, 2), 'utf8')
  console.log(JSON.stringify({ rate: RATE, ok, totalHits, totalAllocMiB: summary.totalAllocMiB.toFixed(1), allocMiBPerSec: summary.allocMiBPerSec.toFixed(1), gc: summary.gc, top10Cpu: topCpu.slice(0, 10) }, null, 2))
} else {
  const r = spawnSync(process.execPath, [path.resolve('scratch/diag/profile-cpu-gc.mjs'), 'run'], { env: { ...process.env, RATE: String(RATE) }, stdio: 'inherit' })
  process.exitCode = r.status ?? 0
}
