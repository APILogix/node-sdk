// Runs H-batch A/B (be13483 vs p11 worktree at 1k RPS) and 26b40e8 baseline spot-check at 1k RPS.
// Invokes run-matrix.mjs sequentially (one rate, one pair per child process, isolated LOCALAPPDATA).
import { spawnSync } from 'node:child_process'
import path from 'node:path'

const wtBase = 'C:/Users/vikas/AppData/Local/Temp/sdk-wt/26b40e8'
const wtHead = 'C:/Users/vikas/AppData/Local/Temp/sdk-wt/be13483'
const wtP11 = 'C:/Users/vikas/AppData/Local/Temp/sdk-wt/p11'
const workerStatsDist = path.resolve('scratch/diag/variants/worker-stats/dist')
const runner = path.resolve('scratch/diag/run-matrix.mjs')

const jobs = [
  ['baseline-26b40e8-1k', { wtRoot: wtBase, rate: 1000, runs: 5, seconds: 15, spanRate: 1, modeKind: 'full-sdk' }],
  ['hbatch-be13483-1k', { wtRoot: wtHead, distRoot: workerStatsDist, rate: 1000, runs: 5, seconds: 15, spanRate: 1, modeKind: 'full-sdk' }],
  ['hbatch-p11-1k', { wtRoot: wtP11, rate: 1000, runs: 5, seconds: 15, spanRate: 1, modeKind: 'full-sdk' }],
]

for (const [name, cfg] of jobs) {
  console.log(`\n>>> Starting ${name}`)
  const r = spawnSync(process.execPath, [runner, name, JSON.stringify(cfg)], { stdio: 'inherit' })
  if (r.status !== 0) console.error(`WARN: ${name} exited ${r.status}`)
}
