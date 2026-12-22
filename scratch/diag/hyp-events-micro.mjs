// H-events: isolated cost per event type (request, span x3, trace) + payload redundancy audit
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
const scrubber = SecurityScrubber.createIsolated(privacy)

const mkSpan = (id, parent, name) => ({
  type: 'span', eventId: `ev-${id}`, spanId: id, parentSpanId: parent,
  traceId: '0123456789abcdef0123456789abcdef', name, kind: parent ? 'internal' : 'server',
  startTime: 1700000000000, endTime: 1700000000002, duration: 2, exclusiveDuration: 2, status: 'ok', timestamp: 1700000000002,
  attributes: { 'http.method': 'GET', 'http.route': '/api/v1/test-workload', 'http.status_code': 200, 'http.url': 'http://127.0.0.1:19222/api/v1/test-workload', 'net.peer.ip': '127.0.0.1' },
  events: [], links: [],
})
const reqEv = {
  type: 'request', eventId: 'ev-req', requestId: 'r-1', traceId: '0123456789abcdef0123456789abcdef', spanId: '1111111111111111',
  method: 'GET', url: '/api/v1/test-workload', route: '/api/v1/test-workload', statusCode: 200, latency: 1, timestamp: 1700000000000,
  headers: {}, query: {},
}
const span1 = mkSpan('1111111111111111', undefined, 'GET /api/v1/test-workload')
const span2 = mkSpan('2222222222222222', '1111111111111111', 'middleware - query')
const span3 = mkSpan('3333333333333333', '1111111111111111', 'request handler - /api/v1/test-workload')
const traceEv = {
  type: 'trace', eventId: 'ev-tr', traceId: '0123456789abcdef0123456789abcdef', spanCount: 3, totalDuration: 2, isPartial: false, timestamp: 1700000000002,
  rootSpan: { ...span1, children: [{ ...span2, children: [] }, { ...span3, children: [] }] },
}

const N = 10000
function bench(label, fn) {
  for (let i = 0; i < 500; i++) fn()
  const t0 = performance.now()
  let last
  for (let i = 0; i < N; i++) last = fn()
  const us = ((performance.now() - t0) * 1000) / N
  return { label, usPerCall: us, jsonBytes: typeof last === 'string' ? last.length : JSON.stringify(last).length }
}

const results = [
  bench('normalize(request)', () => normalizeEvent(reqEv, metadata)),
  bench('scrub(request)', () => scrubber.scrub(reqEv)),
  bench('full(request)', () => JSON.stringify(scrubber.scrub(normalizeEvent(reqEv, metadata)))),
  bench('normalize(span)', () => normalizeEvent(span1, metadata)),
  bench('scrub(span)', () => scrubber.scrub(span1)),
  bench('full(span)', () => JSON.stringify(scrubber.scrub(normalizeEvent(span1, metadata)))),
  bench('normalize(trace-3spans)', () => normalizeEvent(traceEv, metadata)),
  bench('scrub(trace-3spans)', () => scrubber.scrub(traceEv)),
  bench('full(trace-3spans)', () => JSON.stringify(scrubber.scrub(normalizeEvent(traceEv, metadata)))),
]

const by = Object.fromEntries(results.map((r) => [r.label, r]))
const perReqTotalUs = by['full(request)'].usPerCall + 3 * by['full(span)'].usPerCall + by['full(trace-3spans)'].usPerCall
const perReqBytes = by['full(request)'].jsonBytes + 3 * by['full(span)'].jsonBytes + by['full(trace-3spans)'].jsonBytes
const report = {
  wtRoot: WT_ROOT,
  node: process.version,
  iterations: N,
  results,
  perReqPipelineBreakdown: {
    requestUs: by['full(request)'].usPerCall,
    spans3xUs: 3 * by['full(span)'].usPerCall,
    traceUs: by['full(trace-3spans)'].usPerCall,
    totalUs: perReqTotalUs,
    sharePct: {
      request: (by['full(request)'].usPerCall / perReqTotalUs) * 100,
      spans3x: ((3 * by['full(span)'].usPerCall) / perReqTotalUs) * 100,
      trace: (by['full(trace-3spans)'].usPerCall / perReqTotalUs) * 100,
    },
    bytes: {
      request: by['full(request)'].jsonBytes,
      spans3x: 3 * by['full(span)'].jsonBytes,
      trace: by['full(trace-3spans)'].jsonBytes,
      total: perReqBytes,
      standaloneSpanDuplicationPct: ((3 * by['full(span)'].jsonBytes) / perReqBytes) * 100,
    },
  },
}
writeFileSync(path.resolve('perf-results/root-cause/hyp-events-micro.json'), JSON.stringify(report, null, 2), 'utf8')
console.log(JSON.stringify(report, null, 2))
