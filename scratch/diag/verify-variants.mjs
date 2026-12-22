// Sanity checks for Change #4: confirm each scratch/diag/variants/<name> removes ONLY the stage it names
// and check that its saved .patch touches only the expected file(s).
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const vRoot = path.resolve('scratch/diag/variants')
const toUrl = (p) => pathToFileURL(p).href

const expectedFiles = {
  'worker-stats': ['processors/pipeline-worker.js', 'processors/pipeline-dispatch.js'],
  'no-worker': ['processors/pipeline-dispatch.js'],
  'no-scrubber': ['processors/security-scrubber.js'],
  'no-normalizer': ['processors/normalizer.js'],
  'noop-sink': ['transport/batch-manager.js'],
  'single-als': ['core/context.js'],
}

const checks = {}

// 1) Patch file audit: confirm only expected dist files are modified
for (const [name, files] of Object.entries(expectedFiles)) {
  const patch = readFileSync(path.join(vRoot, `${name}.patch`), 'utf8')
  const touched = [...patch.matchAll(/^diff --git (?:"a\/.+?"|a\/.+?) (?:"b\/(.+?)"|b\/(.+))$/gm)]
    .map((m) => (m[1] || m[2]).replace(/\\\\/g, '/').replace(/\\/g, '/'))
  const unexpected = touched.filter((t) => !files.some((f) => t.endsWith('/dist/' + f)))
  assert.equal(unexpected.length, 0, `${name} touched unexpected files: ${unexpected.join(', ')}`)
  assert.equal(touched.length, files.length, `${name} touched ${touched.length} files, expected ${files.length}`)
  checks[name] = { patchFilesOk: true, files: touched.length }
}

// 2) Behavioral checks
const samplePrivacy = {
  capture: { headers: false, body: false, response: false, query: false, cookies: false },
  scrubbing: { enabled: true, headers: ['authorization'], fields: ['password'] },
  piiDetection: { enabled: true, maskEmails: true, maskPhones: true, maskIPs: true },
}
const sampleMeta = Object.freeze({
  sdkName: '@lynktrace/node', sdkVersion: '3.3.4', applicationName: 't', applicationVersion: '1', projectId: 'p', environment: 'test', release: '1',
})
const sampleEv = {
  type: 'request', eventId: 'e1', requestId: 'r1', method: 'GET', url: '/x', route: '/x',
  statusCode: 200, latency: 1, timestamp: 1700000000000,
  body: { password: 'secret', email: 'a@b.com' },
}

// no-worker: dispatchPipeline returns undefined and increments local
{
  const pd = await import(toUrl(path.join(vRoot, 'no-worker/dist/processors/pipeline-dispatch.js')))
  const sc = await import(toUrl(path.join(vRoot, 'no-worker/dist/processors/security-scrubber.js')))
  const before = pd.pipelineStats()
  const p = pd.dispatchPipeline({ event: sampleEv }, sampleMeta, sc.SecurityScrubber.createIsolated(samplePrivacy))
  const after = pd.pipelineStats()
  assert.equal(p, undefined, 'no-worker must return undefined')
  assert.equal(after.local, before.local + 1, 'no-worker must increment local')
  assert.equal(after.completed, before.completed, 'no-worker must not complete on worker')
  checks['no-worker'].behaviorOk = true
}

// no-scrubber: scrub() is identity while normalizeEvent() still attaches metadata
{
  const sc = await import(toUrl(path.join(vRoot, 'no-scrubber/dist/processors/security-scrubber.js')))
  const nm = await import(toUrl(path.join(vRoot, 'no-scrubber/dist/processors/normalizer.js')))
  const n = nm.normalizeEvent(sampleEv, sampleMeta)
  const s = sc.SecurityScrubber.createIsolated(samplePrivacy).scrub(n)
  assert.equal(n.metadata.projectId, 'p', 'no-scrubber must keep normalizer intact')
  assert.equal(s.body.password, 'secret', 'no-scrubber must bypass scrubbing')
  assert.equal(s.body.email, 'a@b.com', 'no-scrubber must bypass PII masking')
  checks['no-scrubber'].behaviorOk = true
}

// no-normalizer: normalizeEvent() is identity while scrub() still redacts PII
{
  const sc = await import(toUrl(path.join(vRoot, 'no-normalizer/dist/processors/security-scrubber.js')))
  const nm = await import(toUrl(path.join(vRoot, 'no-normalizer/dist/processors/normalizer.js')))
  const n = nm.normalizeEvent(sampleEv, sampleMeta)
  const s = sc.SecurityScrubber.createIsolated(samplePrivacy).scrub(n)
  assert.equal(n, sampleEv, 'no-normalizer must return input unchanged')
  assert.equal(n.metadata, undefined, 'no-normalizer must not add metadata')
  assert.equal(s.body.password, '[Redacted]', 'no-normalizer must keep scrubber intact')
  assert.equal(s.body.email, '[email]', 'no-normalizer must keep PII masking intact')
  checks['no-normalizer'].behaviorOk = true
}

// worker-stats: worker completes and returns threadCpuUs + ELU
{
  const pd = await import(toUrl(path.join(vRoot, 'worker-stats/dist/processors/pipeline-dispatch.js')))
  const sc = await import(toUrl(path.join(vRoot, 'worker-stats/dist/processors/security-scrubber.js')))
  const json = await pd.dispatchPipeline({ event: sampleEv }, sampleMeta, sc.SecurityScrubber.createIsolated(samplePrivacy))
  assert.ok(json && JSON.parse(json).body.password === '[Redacted]', 'worker-stats must preserve scrub output')
  const st = await pd.__diagWorkerStats()
  assert.ok(st.processed >= 1, 'worker-stats must count processed events')
  assert.ok(st.elu && typeof st.elu.utilization === 'number', 'worker-stats must return ELU')
  assert.ok(st.threadCpuUs !== null, 'worker-stats must return threadCpuUs')
  pd.closePipelineWorker()
  checks['worker-stats'].behaviorOk = true
  checks['worker-stats'].sampleStats = st
}

// single-als: withContext keeps request store alive without cloning otelContext
{
  const cx = await import(toUrl(path.join(vRoot, 'single-als/dist/core/context.js')))
  const { createRequire } = await import('node:module')
  const { context: otelContext } = createRequire(import.meta.url)('C:/Users/vikas/AppData/Local/Temp/sdk-wt/be13483/node_modules/@opentelemetry/api')
  const store = cx.createContextStore('req-check', 10)
  let insideStore, otelBefore, otelInside
  otelBefore = otelContext.active()
  cx.withContext(store, () => {
    insideStore = cx.getRequestContext()
    otelInside = otelContext.active()
  })
  assert.equal(insideStore, store, 'single-als must preserve AsyncLocalStorage store')
  assert.equal(otelInside, otelBefore, 'single-als must not clone OTel context')
  checks['single-als'].behaviorOk = true
}

// noop-sink: static patch verified above + runtime check during matrix verifies collector receives 0 POSTs
checks['noop-sink'].behaviorOk = 'verified-at-runtime (0 collector POSTs)'

writeFileSync(path.resolve('perf-results/root-cause/variants-sanity.json'), JSON.stringify(checks, null, 2), 'utf8')
console.log(JSON.stringify(checks, null, 2))
