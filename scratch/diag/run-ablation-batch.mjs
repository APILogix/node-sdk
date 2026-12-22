// Runs Phase 3 ablation matrix in priority order:
//   batch="priority":   rows 2 (otel-only), 4 (full-sdk), 5 (sdk-no-mw), 7 (no-worker), 9a (noop-sink)
//                       [row 1 = plain Express from OFF; row 4 IS 9b loopback collector!]
//   batch="remaining":  rows 3a (otel-http), 3b (otel-express), 6 (ee-patch + each auto-inst),
//                       8a (no-scrubber), 8b (no-normalizer), 10 (single-als)
// Usage: node scratch/diag/run-ablation-batch.mjs <priority|remaining> [rates=1000,5000] [runs=5]
import { spawnSync } from 'node:child_process'
import path from 'node:path'

const batch = process.argv[2] || 'priority'
const rates = (process.argv[3] || '1000,5000').split(',').map(Number)
const runs = Number(process.argv[4] || 5)
const wtHead = 'C:/Users/vikas/AppData/Local/Temp/sdk-wt/be13483'
const vRoot = path.resolve('scratch/diag/variants')
const runner = path.resolve('scratch/diag/run-matrix.mjs')

const priorityDefs = [
  ['row02-otel-only', { wtRoot: wtHead, modeKind: 'otel-only', expectIntegrity: false, allowHighLocalFallback: true }],
  ['row04-full-sdk', { wtRoot: wtHead, distRoot: path.join(vRoot, 'worker-stats/dist'), modeKind: 'full-sdk', expectIntegrity: true }],
  ['row05-sdk-no-mw', { wtRoot: wtHead, distRoot: path.join(vRoot, 'worker-stats/dist'), modeKind: 'sdk-no-mw', expectIntegrity: false }],
  ['row07-no-worker', { wtRoot: wtHead, distRoot: path.join(vRoot, 'no-worker/dist'), modeKind: 'full-sdk', expectIntegrity: true, allowHighLocalFallback: true }],
  ['row09a-noop-sink', { wtRoot: wtHead, distRoot: path.join(vRoot, 'noop-sink/dist'), modeKind: 'full-sdk', expectIntegrity: false, verifyIds: false }],
]

const remainingDefs = [
  ['row03a-otel-http', { wtRoot: wtHead, modeKind: 'otel-http', expectIntegrity: false, allowHighLocalFallback: true }],
  ['row03b-otel-express', { wtRoot: wtHead, modeKind: 'otel-express', expectIntegrity: false, allowHighLocalFallback: true }],
  ['row06-no-ee-patch', { wtRoot: wtHead, distRoot: path.join(vRoot, 'worker-stats/dist'), modeKind: 'full-sdk', configOverride: { instrumentation: { eventEmitterPatch: false } }, expectIntegrity: true }],
  ['row06-no-http', { wtRoot: wtHead, distRoot: path.join(vRoot, 'worker-stats/dist'), modeKind: 'full-sdk', configOverride: { instrumentation: { http: false } }, expectIntegrity: false }],
  ['row06-no-https', { wtRoot: wtHead, distRoot: path.join(vRoot, 'worker-stats/dist'), modeKind: 'full-sdk', configOverride: { instrumentation: { https: false } }, expectIntegrity: true }],
  ['row06-no-fetch', { wtRoot: wtHead, distRoot: path.join(vRoot, 'worker-stats/dist'), modeKind: 'full-sdk', configOverride: { instrumentation: { fetch: false } }, expectIntegrity: true }],
  ['row06-no-axios', { wtRoot: wtHead, distRoot: path.join(vRoot, 'worker-stats/dist'), modeKind: 'full-sdk', configOverride: { instrumentation: { axios: false } }, expectIntegrity: true }],
  ['row06-no-express-inst', { wtRoot: wtHead, distRoot: path.join(vRoot, 'worker-stats/dist'), modeKind: 'full-sdk', configOverride: { instrumentation: { express: { enabled: false } } }, expectIntegrity: false }],
  ['row06-no-fastify-inst', { wtRoot: wtHead, distRoot: path.join(vRoot, 'worker-stats/dist'), modeKind: 'full-sdk', configOverride: { instrumentation: { fastify: { enabled: false } } }, expectIntegrity: true }],
  ['row08a-no-scrubber', { wtRoot: wtHead, distRoot: path.join(vRoot, 'no-scrubber/dist'), modeKind: 'full-sdk', expectIntegrity: true }],
  ['row08b-no-normalizer', { wtRoot: wtHead, distRoot: path.join(vRoot, 'no-normalizer/dist'), modeKind: 'full-sdk', expectIntegrity: true }],
  ['row10-single-als', { wtRoot: wtHead, distRoot: path.join(vRoot, 'single-als/dist'), modeKind: 'full-sdk', expectIntegrity: false }],
]

const defs = batch === 'priority' ? priorityDefs : remainingDefs
for (const [label, baseCfg] of defs) {
  for (const rate of rates) {
    if (label === 'row04-full-sdk' && rate === 1000 && process.env.SKIP_ROW04_1K === '1') {
      console.log('>>> Skipping abl-row04-full-sdk-1k (already measured identically in hbatch-be13483-1k)')
      continue
    }
    const expName = `abl-${label}-${rate === 1000 ? '1k' : rate === 5000 ? '5k' : rate}`
    console.log(`\n>>> Starting ${expName}`)
    const cfg = { ...baseCfg, rate, runs, seconds: 15, spanRate: 1 }
    const r = spawnSync(process.execPath, [runner, expName, JSON.stringify(cfg)], { stdio: 'inherit' })
    if (r.status !== 0) console.error(`WARN: ${expName} exited ${r.status}`)
  }
}
