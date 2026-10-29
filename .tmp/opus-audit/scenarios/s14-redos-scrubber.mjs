// S14 — Attacker-influenced error messages (e.g. `throw new Error('Invalid token ' + header)`).
// Measures how long captureException() blocks the caller and the worst event-loop stall.
import { monitorEventLoopDelay, performance } from 'node:perf_hooks'
import { init, captureException, flush } from '../../../dist/index.js'
import { API_KEY, opts, emit, sleep } from './common.mjs'

await init(opts())
const histogram = monitorEventLoopDelay({ resolution: 10 })

function timed(label, message) {
  const t0 = performance.now()
  captureException(new Error(message))
  return { label, syncMs: Math.round(performance.now() - t0), chars: message.length }
}

const results = []
results.push(timed('baseline', 'Invalid token for user 42'))
await sleep(200)
histogram.enable()
results.push(timed('jwt-prefix-flood', 'Invalid token ' + 'eyJ'.repeat(43_000)))
results.push(timed('phone-whitespace-flood', 'Bad input' + ' '.repeat(120_000) + '1'))
await sleep(3000)
histogram.disable()
await flush()
emit({ results, maxEventLoopStallMs: Math.round(histogram.max / 1e6) })
process.exit(0)
