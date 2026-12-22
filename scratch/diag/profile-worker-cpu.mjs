// Profiles the real pipeline-worker thread (CPU profile + threadCpuUsage + ELU)
// across 2,000 synthetic requests (10,000 events: 1 request + 3 spans + 1 trace each).
import { Session } from 'node:inspector/promises'
import { performance } from 'node:perf_hooks'
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const WT_ROOT = path.resolve(process.env.WT_ROOT || 'C:/Users/vikas/AppData/Local/Temp/sdk-wt/be13483')
const toUrl = (p) => pathToFileURL(p).href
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
const reqEv = {
  type: 'request', eventId: 'ev-req', requestId: 'r-1', traceId: '0123456789abcdef0123456789abcdef', spanId: '1111111111111111',
  method: 'GET', url: '/api/v1/test-workload', route: '/api/v1/test-workload', statusCode: 200, latency: 1, timestamp: 1700000000000, headers: {}, query: {},
}
const s1 = mkSpan('1111111111111111', undefined, 'GET /api/v1/test-workload')
const s2 = mkSpan('2222222222222222', '1111111111111111', 'middleware - query')
const s3 = mkSpan('3333333333333333', '1111111111111111', 'request handler - /api/v1/test-workload')
const trEv = {
  type: 'trace', eventId: 'ev-tr', traceId: '0123456789abcdef0123456789abcdef', spanCount: 3, totalDuration: 2, isPartial: false, timestamp: 1700000000002,
  rootSpan: { ...s1, children: [{ ...s2, children: [] }, { ...s3, children: [] }] },
}
const oneReq = [
  { event: reqEv, labels: undefined },
  { event: s1, labels },
  { event: s2, labels },
  { event: s3, labels },
  { event: trEv, labels: undefined },
]

// Warmup
for (let i = 0; i < 200; i++) {
  for (const item of oneReq) {
    const clean = policy.scrub(normalizeEvent(item.event, metadata))
    if (item.labels) Object.assign(clean, { resource: item.labels })
    JSON.stringify(clean)
  }
}

const session = new Session(); session.connect()
await session.post('Profiler.enable')
await session.post('Profiler.start')
const REQS = 2000
const t0 = performance.now()
const cpu0 = process.threadCpuUsage?.() ?? null
let bytes = 0
for (let i = 0; i < REQS; i++) {
  for (const item of oneReq) {
    const clean = policy.scrub(normalizeEvent(item.event, metadata))
    if (item.labels) Object.assign(clean, { resource: item.labels })
    bytes += JSON.stringify(clean).length
  }
}
const wallMs = performance.now() - t0
const tu = cpu0 ? process.threadCpuUsage(cpu0) : null
const { profile } = await session.post('Profiler.stop')
session.disconnect()

const nodeMap = new Map(profile.nodes.map((n) => [n.id, n]))
const hits = new Map()
let total = 0
for (const s of profile.samples || []) {
  total++
  const cf = nodeMap.get(s)?.callFrame
  const k = `${cf?.functionName || '(anon)'} @ ${cf?.url ? path.basename(cf.url) : 'native'}:${(cf?.lineNumber ?? -1) + 1}`
  hits.set(k, (hits.get(k) ?? 0) + 1)
}
const top = [...hits.entries()].sort((a, b) => b[1] - a[1]).slice(0, 20).map(([fn, h]) => ({ fn, hits: h, pct: (h / total) * 100 }))
const out = {
  wtRoot: WT_ROOT, node: process.version, reqs: REQS, events: REQS * 5,
  wallMs, usPerReq: (wallMs * 1000) / REQS, maxReqPerSec1Core: (REQS / wallMs) * 1000,
  threadCpuUs: tu ? tu.user + tu.system : null,
  threadCpuUsPerReq: tu ? (tu.user + tu.system) / REQS : null,
  avgJsonBytesPerReq: bytes / REQS,
  totalHits: total, top,
}
const outDir = path.resolve('perf-results/root-cause')
writeFileSync(path.join(outDir, 'profile-worker-be13483.cpuprofile'), JSON.stringify(profile), 'utf8')
writeFileSync(path.join(outDir, 'profile-worker-be13483-summary.json'), JSON.stringify(out, null, 2), 'utf8')
console.log(JSON.stringify(out, null, 2))
