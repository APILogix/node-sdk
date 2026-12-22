import { pathToFileURL } from 'node:url'
import path from 'node:path'

const WT = path.resolve(process.argv[2] || 'C:/Users/vikas/AppData/Local/Temp/sdk-wt/fix3')
const toUrl = (p) => pathToFileURL(p).href

const { normalizeEvent, getNormalizationStats } = await import(toUrl(path.join(WT, 'dist/processors/normalizer.js')))
const { SecurityScrubber } = await import(toUrl(path.join(WT, 'dist/processors/security-scrubber.js')))
const { TEST_REMOTE_CONFIG } = await import(toUrl(path.join(WT, 'dist-tests/tests/fixtures/remote-config.js')))

const metadata = {
  sdkName: '@lynktrace/node',
  sdkVersion: '3.3.4',
  applicationName: 'mem-probe',
  applicationVersion: '1.0.0',
  projectId: 'p',
  environment: 'test',
  release: '1.0.0',
}

function makeTrace(spanCount, attrCount, valLen) {
  const value = 'x'.repeat(valLen)
  const children = Array.from({ length: spanCount - 1 }, (_, i) => {
    const attrs = {
      'db.system': 'postgresql',
      'db.operation': 'SELECT',
      'db.statement': `SELECT * FROM items WHERE id = ${i} AND pad = '${value}'`,
      'peer.service': 'items-db',
      'http.status_code': 200,
    }
    for (let a = 5; a < attrCount; a++) attrs[`custom.attr.${a}`] = `${i}-${value}`
    return {
      spanId: `s-${i + 1}`,
      traceId: 't-5k',
      parentSpanId: 's-0',
      name: `db.query.${i}`,
      kind: 'client',
      startTime: i,
      endTime: i + 1,
      duration: 1,
      exclusiveDuration: 1,
      status: 'ok',
      attributes: attrs,
      events: [],
      links: [],
      children: [],
    }
  })
  return {
    type: 'trace',
    eventId: 'ev-5k',
    traceId: 't-5k',
    spanCount,
    totalDuration: spanCount,
    isPartial: false,
    rootSpan: {
      spanId: 's-0',
      traceId: 't-5k',
      name: 'HTTP GET /bulk',
      kind: 'server',
      startTime: 0,
      endTime: spanCount,
      duration: spanCount,
      status: 'ok',
      attributes: { 'http.method': 'GET', 'http.url': '/bulk', 'http.status_code': 200 },
      events: [],
      links: [],
      children,
    },
  }
}

function measure(label, spanCount, attrCount, valLen) {
  globalThis.gc?.()
  const before = process.memoryUsage()
  const scrubber = SecurityScrubber.initialize(TEST_REMOTE_CONFIG.privacy)
  const t0 = performance.now()
  const input = makeTrace(spanCount, attrCount, valLen)
  const inputJsonBytes = Buffer.byteLength(JSON.stringify(input), 'utf8')
  const afterInput = process.memoryUsage()
  const beforeTrunc = getNormalizationStats().truncatedTraceNodes
  const norm = normalizeEvent(input, metadata)
  const afterNorm = process.memoryUsage()
  const scrubbed = scrubber.scrub(norm)
  const afterScrub = process.memoryUsage()
  const dt = performance.now() - t0
  const outJsonBytes = Buffer.byteLength(JSON.stringify(scrubbed), 'utf8')
  const truncated = getNormalizationStats().truncatedTraceNodes - beforeTrunc
  const miB = (b) => +(b / 1048576).toFixed(2)
  console.log(JSON.stringify({
    label,
    spanCount,
    attrCount,
    valLen,
    durationMs: +dt.toFixed(1),
    truncatedTraceNodes: truncated,
    inputJsonMiB: miB(inputJsonBytes),
    outputJsonMiB: miB(outJsonBytes),
    rssBeforeMiB: miB(before.rss),
    rssAfterInputMiB: miB(afterInput.rss),
    rssAfterNormMiB: miB(afterNorm.rss),
    rssAfterScrubMiB: miB(afterScrub.rss),
    rssPeakDeltaMiB: miB(Math.max(afterInput.rss, afterNorm.rss, afterScrub.rss) - before.rss),
    heapUsedBeforeMiB: miB(before.heapUsed),
    heapUsedAfterInputMiB: miB(afterInput.heapUsed),
    heapUsedAfterNormMiB: miB(afterNorm.heapUsed),
    heapUsedAfterScrubMiB: miB(afterScrub.heapUsed),
    heapDeltaMiB: miB(afterScrub.heapUsed - before.heapUsed),
    postGcRssMiB: (() => { globalThis.gc?.(); return miB(process.memoryUsage().rss) })(),
    postGcHeapMiB: miB(process.memoryUsage().heapUsed),
  }))
  SecurityScrubber.reset()
  return [input, norm, scrubbed]
}

// Keep references live during each measurement, then release before the next.
let keep = measure('realistic-5k-5attrs-40B', 5000, 5, 40)
keep = null
keep = measure('heavy-5k-15attrs-128B', 5000, 15, 128)
keep = null
keep = measure('worst-5k-30attrs-512B', 5000, 30, 512)
keep = null
void keep
