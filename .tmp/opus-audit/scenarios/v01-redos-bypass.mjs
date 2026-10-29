// V01 — C7 follow-up. The JWT fix only skips the regex when the string has fewer than two dots,
// and the phone fix only skips it with fewer than ten digits. Add those characters and re-time.
// Also times the fallback sanitizer directly (used when SecurityScrubber is not initialized).
import { performance } from 'node:perf_hooks'
import { init, captureException, flush } from '../../../dist/index.js'
import { sanitizeEvent } from '../../../dist/processors/sanitizer.js'
import { opts, emit } from './common.mjs'

await init(opts())
function timed(label, message) {
  const t0 = performance.now()
  captureException(new Error(message))
  return { label, syncMs: Math.round(performance.now() - t0), chars: message.length }
}
const results = []
results.push(timed('jwt-flood-original', 'Invalid token ' + 'eyJ'.repeat(43_000)))
results.push(timed('jwt-flood-plus-two-dots', 'Invalid token ' + 'eyJ'.repeat(43_000) + '..'))
results.push(timed('whitespace-plus-ten-digits', 'Bad input' + ' '.repeat(120_000) + '1234567890'))

const t0 = performance.now()
sanitizeEvent({ type: 'error', message: 'eyJ-'.repeat(30_000), timestamp: Date.now() })
results.push({ label: 'fallback-sanitizer-jwt-dash-flood', syncMs: Math.round(performance.now() - t0), chars: 120_000 })

await flush()
emit({ results })
process.exit(0)
