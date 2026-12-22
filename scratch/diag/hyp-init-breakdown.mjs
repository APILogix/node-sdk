// H-init: per-module import & init memory breakdown using fresh subprocess per step
import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const WT_ROOT = path.resolve(process.env.WT_ROOT || 'C:/Users/vikas/AppData/Local/Temp/sdk-wt/be13483')
const toUrl = (p) => pathToFileURL(p).href

const targets = [
  ['baseline-empty', null],
  ['express', toUrl(path.join(WT_ROOT, 'node_modules/express/index.js'))],
  ['otel-api', 'CJS:@opentelemetry/api'],
  ['otel-sdk-trace-node', 'CJS:@opentelemetry/sdk-trace-node'],
  ['otel-inst-http', 'CJS:@opentelemetry/instrumentation-http'],
  ['otel-inst-express', 'CJS:@opentelemetry/instrumentation-express'],
  ['zod', toUrl(path.join(WT_ROOT, 'node_modules/zod/index.js'))],
  ['undici', toUrl(path.join(WT_ROOT, 'node_modules/undici/index.js'))],
  ['sdk-index', toUrl(path.join(WT_ROOT, 'dist/index.js'))],
  ['sdk-worker-module', toUrl(path.join(WT_ROOT, 'dist/processors/pipeline-worker.js'))],
  ['sdk-normalizer', toUrl(path.join(WT_ROOT, 'dist/processors/normalizer.js'))],
  ['sdk-scrubber', toUrl(path.join(WT_ROOT, 'dist/processors/security-scrubber.js'))],
  ['sdk-express-mw', toUrl(path.join(WT_ROOT, 'dist/instrumentation/express.js'))],
  ['sdk-batch-manager', toUrl(path.join(WT_ROOT, 'dist/transport/batch-manager.js'))],
  ['sdk-auto-instrument', toUrl(path.join(WT_ROOT, 'dist/instrumentation/auto-instrument.js'))],
  ['sdk-queue-18rings', '__SPECIAL_QUEUES__'],
]

const rows = []
for (const [label, target] of targets) {
  let code
  if (target === null) {
    code = `const m = process.memoryUsage(); console.log(JSON.stringify({ rss: m.rss/1048576, heapUsed: m.heapUsed/1048576, heapTotal: m.heapTotal/1048576, ext: m.external/1048576, ab: m.arrayBuffers/1048576 }))`
  } else if (target === '__SPECIAL_QUEUES__') {
    code = `
      const { TransportEventQueue } = await import(${JSON.stringify(toUrl(path.join(WT_ROOT, 'dist/transport/transport-event-queue.js')))});
      const b = process.memoryUsage();
      const routes = ['traces','requests','spans','errors','metrics','logs','profiles','events','crons'];
      const qs = routes.map(r => new TransportEventQueue({ route: r, maxSize: 10000, criticalReserve: 100, priority: 'high', overflowStrategy: 'drop_oldest' }));
      const a = process.memoryUsage();
      console.log(JSON.stringify({ rss: a.rss/1048576, heapUsed: a.heapUsed/1048576, deltaRss: (a.rss-b.rss)/1048576, deltaHeap: (a.heapUsed-b.heapUsed)/1048576, count: qs.length }));
    `
  } else if (target.startsWith('CJS:')) {
    const pkg = target.slice(4)
    code = `
      import { createRequire } from 'node:module';
      const req = createRequire(import.meta.url);
      const b = process.memoryUsage();
      req(${JSON.stringify(path.join(WT_ROOT, 'node_modules', pkg))});
      const a = process.memoryUsage();
      console.log(JSON.stringify({ rss: a.rss/1048576, heapUsed: a.heapUsed/1048576, heapTotal: a.heapTotal/1048576, ext: a.external/1048576, ab: a.arrayBuffers/1048576, deltaRss: (a.rss-b.rss)/1048576, deltaHeap: (a.heapUsed-b.heapUsed)/1048576 }));
    `
  } else {
    code = `
      const b = process.memoryUsage();
      await import(${JSON.stringify(target)});
      const a = process.memoryUsage();
      console.log(JSON.stringify({ rss: a.rss/1048576, heapUsed: a.heapUsed/1048576, heapTotal: a.heapTotal/1048576, ext: a.external/1048576, ab: a.arrayBuffers/1048576, deltaRss: (a.rss-b.rss)/1048576, deltaHeap: (a.heapUsed-b.heapUsed)/1048576 }));
    `
  }
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout: 30000 })
  if (r.status !== 0) {
    rows.push({ label, error: (r.stderr || r.stdout || '').trim().slice(0, 200) })
  } else {
    rows.push({ label, ...JSON.parse(r.stdout.trim().split(/\r?\n/).pop()) })
  }
}

const outPath = path.resolve('perf-results/root-cause/hyp-init-breakdown.json')
writeFileSync(outPath, JSON.stringify({ wtRoot: WT_ROOT, node: process.version, rows }, null, 2), 'utf8')
console.log(rows.map((r) => r.error ? `${r.label}: ERR ${r.error}` : `${r.label}: rss=${r.rss.toFixed(1)}MiB (Δ${(r.deltaRss ?? 0).toFixed(1)}) heap=${r.heapUsed.toFixed(1)}MiB (Δ${(r.deltaHeap ?? 0).toFixed(1)})`).join('\n'))
