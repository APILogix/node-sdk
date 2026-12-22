// Deterministic micro-benchmark: H-context (withContext double ALS vs single-als variant)
// and H-alloc worker-side --trace-gc measurement (2,000 reqs = 10,000 events).
import { performance } from 'node:perf_hooks'
import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const WT_ROOT = path.resolve('C:/Users/vikas/AppData/Local/Temp/sdk-wt/be13483')
const SINGLE_ALS_ROOT = path.resolve('scratch/diag/variants/single-als/dist')
const toUrl = (p) => pathToFileURL(p).href

if (process.argv[2] === 'gc-worker') {
  const { normalizeEvent } = await import(toUrl(path.join(WT_ROOT, 'dist/processors/normalizer.js')))
  const { SecurityScrubber } = await import(toUrl(path.join(WT_ROOT, 'dist/processors/security-scrubber.js')))
  const privacy = {
    capture: { headers: false, body: false, response: false, query: false, cookies: false },
    scrubbing: { enabled: true, headers: ['authorization', 'cookie', 'x-api-key', 'x-auth-token'], fields: ['password', 'token', 'secret', 'creditCard', 'ssn', 'nationalId', 'apiKey', 'code', 'id_token', 'access_token', 'refresh_token', 'client_secret', 'assertion'] },
    piiDetection: { enabled: true, maskEmails: true, maskPhones: true, maskIPs: true },
  }
  const metadata = Object.freeze({ sdkName: '@lynktrace/node', sdkVersion: '3.3.4', applicationName: 'test-service', applicationVersion: '1.0.0', projectId: 'test-project', environment: 'test', release: '1.0.0' })
  const policy = SecurityScrubber.createIsolated(privacy)
  const labels = Object.freeze({ 'service.name': 'test-service', 'deployment.environment': 'test' })
  const mkSpan = (id, parent, name) => ({
    type: 'span', eventId: `ev-${id}`, spanId: id, parentSpanId: parent,
    traceId: '0123456789abcdef0123456789abcdef', name, kind: parent ? 'internal' : 'server',
    startTime: 1700000000000, endTime: 1700000000002, duration: 2, exclusiveDuration: 2, status: 'ok', timestamp: 1700000000002,
    attributes: { 'http.method': 'GET', 'http.route': '/api/v1/test-workload', 'http.status_code': 200, 'http.url': 'http://127.0.0.1:19222/api/v1/test-workload', 'net.peer.ip': '127.0.0.1' },
    events: [], links: [],
  })
  const reqEv = { type: 'request', eventId: 'ev-req', requestId: 'r-1', traceId: '0123456789abcdef0123456789abcdef', spanId: '1111111111111111', method: 'GET', url: '/api/v1/test-workload', route: '/api/v1/test-workload', statusCode: 200, latency: 1, timestamp: 1700000000000, headers: {}, query: {} }
  const s1 = mkSpan('1111111111111111', undefined, 'GET /api/v1/test-workload')
  const s2 = mkSpan('2222222222222222', '1111111111111111', 'middleware - query')
  const s3 = mkSpan('3333333333333333', '1111111111111111', 'request handler - /api/v1/test-workload')
  const trEv = { type: 'trace', eventId: 'ev-tr', traceId: '0123456789abcdef0123456789abcdef', spanCount: 3, totalDuration: 2, isPartial: false, timestamp: 1700000000002, rootSpan: { ...s1, children: [{ ...s2, children: [] }, { ...s3, children: [] }] } }
  const oneReq = [{ event: reqEv }, { event: s1, labels }, { event: s2, labels }, { event: s3, labels }, { event: trEv }]
  for (let i = 0; i < 200; i++) for (const x of oneReq) { const c = policy.scrub(normalizeEvent(x.event, metadata)); if (x.labels) Object.assign(c, { resource: x.labels }); JSON.stringify(c) }
  console.log('__GC_START__')
  const t0 = performance.now()
  const REQS = 5000
  for (let i = 0; i < REQS; i++) for (const x of oneReq) { const c = policy.scrub(normalizeEvent(x.event, metadata)); if (x.labels) Object.assign(c, { resource: x.labels }); JSON.stringify(c) }
  console.log('__GC_END__ ' + (performance.now() - t0).toFixed(2))
  process.exit(0)
}

// 1) H-context isolated micro-benchmark (be13483 double-ALS vs single-als variant)
const N = 20000
const fullCtx = await import(toUrl(path.join(WT_ROOT, 'dist/core/context.js')))
const singleCtx = await import(toUrl(path.join(SINGLE_ALS_ROOT, 'core/context.js')))
const { createRequire } = await import('node:module')
const req = createRequire(import.meta.url)
const { AsyncLocalStorageContextManager } = req(path.join(WT_ROOT, 'node_modules/@opentelemetry/context-async-hooks'))
const otelApi = req(path.join(WT_ROOT, 'node_modules/@opentelemetry/api'))
const cm = new AsyncLocalStorageContextManager(); cm.enable()
otelApi.context.setGlobalContextManager(cm)

function benchCtx(label, mod) {
  for (let i = 0; i < 2000; i++) {
    const st = mod.createContextStore('r-' + i, 100)
    mod.withContext(st, () => mod.getRequestContext())
  }
  const c0 = process.threadCpuUsage?.() ?? null
  const t0 = performance.now()
  for (let i = 0; i < N; i++) {
    const st = mod.createContextStore('r-' + i, 100)
    mod.withContext(st, () => mod.getRequestContext())
  }
  const wallMs = performance.now() - t0
  const cu = c0 ? process.threadCpuUsage(c0) : null
  return { label, n: N, wallUsPerCall: (wallMs * 1000) / N, threadCpuUsPerCall: cu ? (cu.user + cu.system) / N : null }
}

const fullResult = benchCtx('double-als-be13483', fullCtx)
const singleResult = benchCtx('single-als-variant', singleCtx)
// Also measure pure BaseContext.setValue x 2 + otelContext.with
function benchOtelSetValue() {
  const k1 = otelApi.createContextKey('k1')
  const k2 = otelApi.createContextKey('k2')
  for (let i = 0; i < 2000; i++) {
    const c = otelApi.context.active().setValue(k1, i).setValue(k2, i)
    otelApi.context.with(c, () => c.getValue(k1))
  }
  const c0 = process.threadCpuUsage?.() ?? null
  const t0 = performance.now()
  for (let i = 0; i < N; i++) {
    const c = otelApi.context.active().setValue(k1, i).setValue(k2, i)
    otelApi.context.with(c, () => c.getValue(k1))
  }
  const wallMs = performance.now() - t0
  const cu = c0 ? process.threadCpuUsage(c0) : null
  return { label: 'otel-2x-setValue-plus-with', n: N, wallUsPerCall: (wallMs * 1000) / N, threadCpuUsPerCall: cu ? (cu.user + cu.system) / N : null }
}
const otelCtxResult = benchOtelSetValue()
cm.disable()

const hContextOut = {
  wtRoot: WT_ROOT,
  node: process.version,
  results: [fullResult, singleResult, otelCtxResult],
  deltaWallUsPerCall: Number((fullResult.wallUsPerCall - singleResult.wallUsPerCall).toFixed(3)),
  deltaThreadCpuUsPerCall: fullResult.threadCpuUsPerCall !== null && singleResult.threadCpuUsPerCall !== null
    ? Number((fullResult.threadCpuUsPerCall - singleResult.threadCpuUsPerCall).toFixed(3)) : null,
  note: 'Per withContext() call; express.ts + request lifecycle calls withContext multiple times per request.',
}
writeFileSync('perf-results/root-cause/hyp-context-micro.json', JSON.stringify(hContextOut, null, 2))

// 2) H-alloc worker GC trace (5,000 reqs = 25,000 events)
const r = spawnSync(process.execPath, ['--trace-gc', path.resolve('scratch/diag/hyp-context-and-worker-gc.mjs'), 'gc-worker'], { encoding: 'utf8', timeout: 60000 })
const fullLog = r.stdout || ''
const startIdx = fullLog.indexOf('__GC_START__')
const endMatch = fullLog.match(/__GC_END__ ([\d.]+)/)
const region = startIdx >= 0 ? fullLog.slice(startIdx) : ''
writeFileSync('perf-results/root-cause/hyp-alloc-worker-gc.log', region)
let scav = 0, mark = 0, scavMs = 0, markMs = 0, freedMiB = 0
for (const line of region.split(/\r?\n/)) {
  const m = line.match(/(Scavenge|Mark-Compact|Mark-Sweep)[^:]*:\s*([\d.]+)\s*\([^)]+\)\s*->\s*([\d.]+)\s*\([^)]+\)\s*MB,.*?([\d.]+)\s*ms/)
  if (!m) continue
  const dMiB = Math.max(0, Number(m[2]) - Number(m[3]))
  const ms = Number(m[4])
  freedMiB += dMiB
  if (m[1] === 'Scavenge') { scav++; scavMs += ms } else { mark++; markMs += ms }
}
const wallMs = endMatch ? Number(endMatch[1]) : null
const hAllocWorker = {
  reqs: 5000,
  events: 25000,
  wallMs,
  scavengeCount: scav,
  scavengeMs: Number(scavMs.toFixed(2)),
  markCompactCount: mark,
  markCompactMs: Number(markMs.toFixed(2)),
  totalGcPauseMs: Number((scavMs + markMs).toFixed(2)),
  freedMiB: Number(freedMiB.toFixed(2)),
  freedKiBPerReq: Number(((freedMiB * 1024) / 5000).toFixed(2)),
  impliedAllocMiBPerSecAt1k: Number((((freedMiB / 5000) * 1000)).toFixed(1)),
  gcOverheadPctOfWorkerWall: wallMs ? Number((((scavMs + markMs) / wallMs) * 100).toFixed(2)) : null,
}
writeFileSync('perf-results/root-cause/hyp-alloc-worker-summary.json', JSON.stringify(hAllocWorker, null, 2))
console.log(JSON.stringify({ hContextOut, hAllocWorker }, null, 2))
