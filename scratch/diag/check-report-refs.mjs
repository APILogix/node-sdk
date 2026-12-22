// Checks that every evidence file cited in ROOT_CAUSE_REPORT.md exists under perf-results/root-cause/
import { readFileSync, existsSync } from 'node:fs'
import path from 'node:path'

const dir = path.resolve('perf-results/root-cause')
const report = readFileSync(path.join(dir, 'ROOT_CAUSE_REPORT.md'), 'utf8')
const refs = new Set()
for (const m of report.matchAll(/`([a-zA-Z0-9._-]+\.(?:txt|json|tap|md|csv|log|cpuprofile|heapprofile|heapsnapshot|patch))`/g)) {
  refs.add(m[1])
}
const missing = []
const found = []
for (const r of [...refs].sort()) {
  if (existsSync(path.join(dir, r))) found.push(r)
  else missing.push(r)
}
console.log(`Found: ${found.length}, Missing: ${missing.length}`)
if (missing.length) {
  console.log('MISSING:', missing)
  process.exitCode = 1
}
