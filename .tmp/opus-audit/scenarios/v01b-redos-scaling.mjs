// V01b — time ONE input shape at several sizes to show growth (linear vs quadratic).
import { performance } from 'node:perf_hooks'
import { init, captureException } from '../../../dist/index.js'
import { sanitizeEvent } from '../../../dist/processors/sanitizer.js'
import { opts, emit } from './common.mjs'

const shape = process.env.AUDIT_SHAPE
const sizes = (process.env.AUDIT_SIZES ?? '5000,10000,20000').split(',').map(Number)
const build = {
  jwtTwoDots: n => 'Invalid token ' + 'eyJ'.repeat(Math.floor(n / 3)) + '..',
  wsTenDigits: n => 'Bad input' + ' '.repeat(n) + '1234567890',
  sanitizerJwtDash: n => 'eyJ-'.repeat(Math.floor(n / 4)),
}[shape]

if (shape !== 'sanitizerJwtDash') await init(opts())
const timings = []
for (const n of sizes) {
  const msg = build(n)
  const t0 = performance.now()
  if (shape === 'sanitizerJwtDash') sanitizeEvent({ type: 'error', message: msg, timestamp: Date.now() })
  else captureException(new Error(msg))
  timings.push({ chars: msg.length, syncMs: Math.round(performance.now() - t0) })
  emit({ shape, partial: timings })
}
emit({ shape, timings })
process.exit(0)
