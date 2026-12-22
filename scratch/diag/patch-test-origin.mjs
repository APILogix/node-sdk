import fs from 'node:fs'

const files = [
  'tests/unit/auto-bootstrap.test.ts',
  'tests/unit/db-request-tracing.test.ts',
  'tests/unit/event-loop-safety.test.ts',
  'tests/unit/express-middleware-timing.test.ts',
  'tests/unit/final-init-recovery.test.ts',
  'tests/unit/global-errors.test.ts',
  'tests/unit/init-e2e-wiring.test.ts',
  'tests/unit/lifecycle-state-machine.test.ts',
  'tests/unit/pg-pool-timing.test.ts',
  'tests/unit/runtime-metrics-subsystem.test.ts',
  'tests/unit/sec-02-api-key-safety.test.ts',
  'tests/unit/serverless-resilience.test.ts',
  'tests/unit/single-flight.test.ts',
  'tests/unit/slow-query-tagging.test.ts',
  'tests/unit/startup-resilience.test.ts',
  'tests/unit/trace-deduplication.test.ts',
  'tests/unit/trace-span.test.ts',
  'tests/unit/trace-wrap.test.ts',
  'tests/integration/final-adversarial-audit.test.ts',
]

for (const f of files) {
  let s = fs.readFileSync(f, 'utf8')
  const eol = s.includes('\r\n') ? '\r\n' : '\n'
  if (s.includes('__origPulseBaseUrl')) continue
  const impMatch = s.match(/import\s*\{([^}]+)\}\s*from\s*'node:test'/)
  if (!impMatch) {
    console.error('NO node:test import:', f)
    process.exitCode = 1
    continue
  }
  const items = impMatch[1].split(',').map(x => x.trim()).filter(Boolean)
  if (!items.includes('beforeEach')) items.push('beforeEach')
  if (!items.includes('afterEach')) items.push('afterEach')
  s = s.replace(impMatch[0], `import { ${items.join(', ')} } from 'node:test'`)
  const m = s.match(/describe\([^)]+,\s*(?:async\s*)?\(\)\s*=>\s*\{/)
  if (!m) {
    console.error('NO describe:', f)
    process.exitCode = 1
    continue
  }
  const idx = m.index + m[0].length
  const hook =
    eol +
    "  const __origPulseBaseUrl = process.env['PULSE_BASE_URL']" +
    eol +
    "  beforeEach(() => { process.env['PULSE_BASE_URL'] = 'http://localhost:8000' })" +
    eol +
    "  afterEach(() => { if (__origPulseBaseUrl === undefined) delete process.env['PULSE_BASE_URL']; else process.env['PULSE_BASE_URL'] = __origPulseBaseUrl })" +
    eol
  s = s.slice(0, idx) + hook + s.slice(idx)
  fs.writeFileSync(f, s, 'utf8')
  console.log('updated:', f)
}
