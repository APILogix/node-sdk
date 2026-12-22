// Parses node:test TAP output into perf-results/root-cause/test-inventory.md and tests-passed.txt
import { readFileSync, writeFileSync, readdirSync } from 'node:fs'
import path from 'node:path'

const unitTapPath = process.argv[2]
const intTapPath = process.argv[3]
const outDir = process.argv[4] || 'perf-results/root-cause'
const wtRoot = process.argv[5] || process.cwd()

function parseTap(content, kind) {
  const lines = content.split(/\r?\n/)
  const passed = []
  const failed = []
  const skipped = []
  const todo = []
  const totals = { tests: 0, suites: 0, pass: 0, fail: 0, cancelled: 0, skipped: 0, todo: 0, durationMs: null }
  const stack = []
  let pendingTest = null

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const summaryMatch = line.match(/^# (tests|suites|pass|fail|cancelled|skipped|todo|duration_ms) (.+)$/)
    if (summaryMatch) {
      const k = summaryMatch[1]
      const v = Number(summaryMatch[2])
      if (k === 'duration_ms') totals.durationMs = v
      else totals[k] = v
      continue
    }
    const testMatch = line.match(/^(\s*)(ok|not ok) (\d+) - (.*?)(?: # (SKIP|TODO)(?: (.*))?)?$/)
    if (testMatch) {
      const indent = testMatch[1].length
      const status = testMatch[2]
      const name = testMatch[4]
      const directive = testMatch[5] || null
      // Peek YAML block to check type: 'test' vs 'suite'
      let isSuite = false
      let durMs = null
      let file = null
      if (lines[i + 1]?.trim() === '---') {
        for (let j = i + 2; j < lines.length && lines[j].trim() !== '...'; j++) {
          const ym = lines[j].trim()
          if (ym === "type: 'suite'" || ym === 'type: suite') isSuite = true
          const dm = ym.match(/^duration_ms:\s*([\d.]+)/)
          if (dm) durMs = Number(dm[1])
          const lm = ym.match(/^location:\s*'([^']+)'/)
          if (lm) file = lm[1]
        }
      }
      const depth = Math.floor(indent / 4)
      stack.length = depth
      const fullName = [...stack, name].join(' > ')
      if (isSuite) {
        stack[depth] = name
        continue
      }
      const entry = { kind, name: fullName, status, directive, durMs, file }
      if (directive === 'SKIP') skipped.push(entry)
      else if (directive === 'TODO') todo.push(entry)
      else if (status === 'ok') passed.push(entry)
      else failed.push(entry)
    }
  }
  return { totals, passed, failed, skipped, todo }
}

// Parse per-file TAP if we also run per-file? Instead, check if node --test prints file locations, or parse test-file counts by running node --test? Wait: Node 26 TAP includes `location` on failures, not always on passing tests! Let's check when run.
function readAutoEncoding(filePath) {
  const buf = readFileSync(filePath)
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return buf.toString('utf16le').replace(/^\uFEFF/, '')
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return buf.toString('utf8').replace(/^\uFEFF/, '')
  return buf.toString('utf8')
}

const unit = parseTap(readAutoEncoding(unitTapPath), 'unit')
const integ = parseTap(readAutoEncoding(intTapPath), 'integration')

const allPassed = [...unit.passed, ...integ.passed]
writeFileSync(
  path.join(outDir, 'tests-passed.txt'),
  allPassed.map((t) => `${t.kind}::${t.name}`).join('\n') + '\n',
  'utf8',
)

// Count test files in wtRoot
const unitFiles = readdirSync(path.join(wtRoot, 'tests/unit')).filter((f) => f.endsWith('.test.ts')).sort()
const intFiles = readdirSync(path.join(wtRoot, 'tests/integration')).filter((f) => f.endsWith('.test.ts')).sort()

const summary = {
  unit: {
    totals: unit.totals,
    parsedPassed: unit.passed.length,
    parsedFailed: unit.failed.length,
    parsedSkipped: unit.skipped.length,
    parsedTodo: unit.todo.length,
    failedItems: unit.failed,
    fileCount: unitFiles.length,
  },
  integration: {
    totals: integ.totals,
    parsedPassed: integ.passed.length,
    parsedFailed: integ.failed.length,
    parsedSkipped: integ.skipped.length,
    parsedTodo: integ.todo.length,
    failedItems: integ.failed,
    fileCount: intFiles.length,
  },
  combinedPassed: unit.passed.length + integ.passed.length,
  combinedTests: unit.totals.tests + integ.totals.tests,
  slowestTests: [...unit.passed, ...integ.passed]
    .filter((t) => t.durMs !== null)
    .sort((a, b) => b.durMs - a.durMs)
    .slice(0, 20),
}
writeFileSync(path.join(outDir, 'phase1-tap-summary.json'), JSON.stringify(summary, null, 2), 'utf8')
console.log(JSON.stringify({
  unit: summary.unit.totals,
  integration: summary.integration.totals,
  combinedTests: summary.combinedTests,
  combinedPassed: summary.combinedPassed,
  unitParsed: summary.unit.parsedPassed,
  intParsed: summary.integration.parsedPassed,
  failed: [...unit.failed, ...integ.failed].map(f => `${f.kind}::${f.name}`),
}, null, 2))
