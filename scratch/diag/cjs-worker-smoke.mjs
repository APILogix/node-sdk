// Substitute for missing payload-check.mjs (NOT validated against the original script).
// Reconstructs inputs inferred from perf-results/payload-baseline.json to test:
//  1) worker path output vs local normalize+scrub output
//  2) worker privacy rotation
//  3) CJS worker smoke and ESM vs CJS parity
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

const wtRoot = process.argv[2] ? path.resolve(process.argv[2]) : process.cwd()
const baselinePath = process.argv[3]
  ? path.resolve(process.argv[3])
  : path.resolve('perf-results/payload-baseline.json')

const baseline = JSON.parse(readFileSync(baselinePath, 'utf8'))

const { normalizeEvent } = await import(new URL(`file:///${path.join(wtRoot, 'dist/processors/normalizer.js').replace(/\\/g, '/')}`))
const { SecurityScrubber } = await import(new URL(`file:///${path.join(wtRoot, 'dist/processors/security-scrubber.js').replace(/\\/g, '/')}`))
const { dispatchPipeline, closePipelineWorker } = await import(new URL(`file:///${path.join(wtRoot, 'dist/processors/pipeline-dispatch.js').replace(/\\/g, '/')}`))

const privacy = {
  capture: { headers: false, body: false, response: false, query: false, cookies: false },
  scrubbing: {
    enabled: true,
    headers: ['authorization', 'cookie', 'x-api-key', 'x-auth-token'],
    fields: ['password', 'token', 'secret', 'creditCard', 'ssn', 'nationalId', 'apiKey', 'code', 'id_token', 'access_token', 'refresh_token', 'client_secret', 'assertion'],
  },
  piiDetection: { enabled: true, maskEmails: true, maskPhones: true, maskIPs: true },
}
const metadata = Object.freeze({
  sdkName: '@lynktrace/node',
  sdkVersion: '3.3.4',
  applicationName: 'test-service',
  applicationVersion: '1.0.0',
  projectId: 'test-project',
  environment: 'test',
  release: '1.0.0',
})

const inputs = [
  {
    event: {
      type: 'request',
      eventId: 'req-001',
      requestId: 'r-001',
      traceId: '0123456789abcdef0123456789abcdef',
      spanId: '0123456789abcdef',
      method: 'GET',
      url: 'http://localhost/api/v1/test-workload?password=secret123&ok=1',
      route: '/api/v1/test-workload',
      statusCode: 200,
      latency: 1,
      timestamp: 1700000000000,
      headers: { authorization: 'Bearer abc123', host: '127.0.0.1:19222', 'user-agent': 'bench' },
      query: { token: 'tok-xyz', page: '2' },
      body: { password: 'pw', email: 'alice@example.com', note: 'hello 10.0.0.1' },
    },
  },
  {
    event: {
      type: 'span',
      eventId: 'sp-001',
      spanId: '1111111111111111',
      traceId: '0123456789abcdef0123456789abcdef',
      name: 'HTTP GET /api/v1/test-workload',
      kind: 'server',
      startTime: 1700000000000,
      endTime: 1700000000002,
      duration: 2,
      exclusiveDuration: 2,
      status: 'ok',
      timestamp: 1700000000002,
      attributes: { 'http.method': 'GET', 'http.route': '/api/v1/test-workload', 'http.status_code': 200 },
      events: [],
      links: [],
    },
    labels: Object.freeze({ 'service.name': 'test-service', 'deployment.environment': 'test' }),
  },
  {
    event: {
      type: 'trace',
      eventId: 'tr-001',
      traceId: '0123456789abcdef0123456789abcdef',
      spanCount: 1,
      totalDuration: 2,
      isPartial: false,
      timestamp: 1700000000002,
      rootSpan: {
        spanId: '1111111111111111',
        traceId: '0123456789abcdef0123456789abcdef',
        name: 'HTTP GET /api/v1/test-workload',
        kind: 'server',
        startTime: 1700000000000,
        endTime: 1700000000002,
        duration: 2,
        status: 'ok',
        attributes: { 'http.method': 'GET', 'http.route': '/api/v1/test-workload', 'http.status_code': 200 },
        events: [],
        links: [],
        children: [],
      },
    },
  },
]

const policy = SecurityScrubber.createIsolated(privacy)
const workerOutputs = []
for (const item of inputs) {
  const p = dispatchPipeline(item, metadata, policy)
  assert.ok(p, 'expected worker dispatch promise')
  const json = await p
  assert.ok(json, 'expected non-empty worker json')
  workerOutputs.push(JSON.parse(json))
}

const localOutputs = inputs.map((item) => {
  const clean = policy.scrub(normalizeEvent(item.event, metadata))
  if (item.labels) Object.assign(clean, { resource: item.labels })
  return JSON.parse(JSON.stringify(clean))
})

// Privacy rotation check: rotate policy to mask a custom field 'customNote'
const rotatedPrivacy = {
  ...privacy,
  scrubbing: { ...privacy.scrubbing, fields: [...privacy.scrubbing.fields, 'note'] },
}
const rotatedPolicy = SecurityScrubber.createIsolated(rotatedPrivacy)
const rotJson = await dispatchPipeline({
  event: { ...inputs[0].event, eventId: 'req-002', body: { note: 'should-redact-me' } },
}, metadata, rotatedPolicy)
const rotObj = JSON.parse(rotJson)
const rotatedNoteRedacted = rotObj?.body?.note === '[Redacted]'

closePipelineWorker()

// CJS smoke check
const req = createRequire(import.meta.url)
const cjsDispatch = req(path.join(wtRoot, 'dist/cjs/processors/pipeline-dispatch.js'))
const cjsScrubber = req(path.join(wtRoot, 'dist/cjs/processors/security-scrubber.js'))
const cjsPolicy = cjsScrubber.SecurityScrubber.createIsolated(privacy)
const cjsOutputs = []
for (const item of inputs) {
  const p = cjsDispatch.dispatchPipeline(item, metadata, cjsPolicy)
  assert.ok(p, 'expected CJS worker dispatch promise')
  const json = await p
  assert.ok(json, 'expected non-empty CJS worker json')
  cjsOutputs.push(JSON.parse(json))
}
cjsDispatch.closePipelineWorker()

const cjsMatchesEsm = JSON.stringify(cjsOutputs) === JSON.stringify(workerOutputs)
const matchesBaselineWorker = JSON.stringify(workerOutputs) === JSON.stringify(baseline.workerOutputs)
const matchesBaselineLocal = JSON.stringify(localOutputs) === JSON.stringify(baseline.localOutputs)

const report = {
  substituteNotice: 'Synthesized from perf-results/payload-baseline.json; original payload-check.mjs was not found in repo/git history.',
  worktree: wtRoot,
  workerMatchesLocal: JSON.stringify(workerOutputs) === JSON.stringify(localOutputs),
  rotatedNoteRedacted,
  cjsMatchesEsm,
  matchesBaselineWorker,
  matchesBaselineLocal,
  diffs: {
    workerVsBaseline: matchesBaselineWorker ? null : { got: workerOutputs, expected: baseline.workerOutputs },
    localVsBaseline: matchesBaselineLocal ? null : { got: localOutputs, expected: baseline.localOutputs },
    cjsVsEsm: cjsMatchesEsm ? null : { cjs: cjsOutputs, esm: workerOutputs },
  },
}
console.log(JSON.stringify(report, null, 2))
if (!report.workerMatchesLocal || !rotatedNoteRedacted || !cjsMatchesEsm) {
  process.exitCode = 1
}
