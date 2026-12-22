import { spawnSync } from 'node:child_process'
import path from 'node:path'

const wtRoot = 'C:/Users/vikas/AppData/Local/Temp/sdk-wt/be13483'
const ws = path.resolve('scratch/diag/variants/worker-stats/dist')
const runner = path.resolve('scratch/diag/run-matrix.mjs')

const jobs = [
  ['abl-row06-no-http-https-5k', { wtRoot, distRoot: ws, modeKind: 'full-sdk', configOverride: { instrumentation: { http: false, https: false } }, rate: 5000, runs: 5, seconds: 15, spanRate: 1, expectIntegrity: false }],
  ['abl-row06-no-express-inst-5k', { wtRoot, distRoot: ws, modeKind: 'full-sdk', configOverride: { instrumentation: { express: { enabled: false } } }, rate: 5000, runs: 5, seconds: 15, spanRate: 1, expectIntegrity: false }],
  ['abl-row06-no-fastify-inst-5k', { wtRoot, distRoot: ws, modeKind: 'full-sdk', configOverride: { instrumentation: { fastify: { enabled: false } } }, rate: 5000, runs: 5, seconds: 15, spanRate: 1, expectIntegrity: true }],
]

for (const [name, cfg] of jobs) {
  console.log(`\n>>> Starting ${name}`)
  const r = spawnSync(process.execPath, [runner, name, JSON.stringify(cfg)], { stdio: 'inherit' })
  if (r.status !== 0) console.error(`WARN: ${name} exited ${r.status}`)
}

// Re-run Phase 0 pre-flight right before the 30-minute soak (as required)
console.log('\n>>> Pre-soak Phase 0 check')
const pf = spawnSync(process.execPath, [path.resolve('scratch/diag/phase0-env-check.mjs'), wtRoot, 'pre-soak'], { stdio: 'inherit' })
if (pf.status !== 0) {
  console.error('PRE-SOAK PHASE 0 FAILED — skipping soak!')
  process.exit(1)
}
console.log('\n>>> Starting 30-minute soak at 770 RPS (~75% of 1028.1 RPS saturation rate)')
const sk = spawnSync(process.execPath, [path.resolve('scratch/diag/soak-bench.mjs')], {
  env: { ...process.env, WT_ROOT: wtRoot, SOAK_RATE: '770', SOAK_SEC: '1800', SOAK_WARMUP_SEC: '120' },
  stdio: 'inherit',
})
process.exit(sk.status ?? 0)
