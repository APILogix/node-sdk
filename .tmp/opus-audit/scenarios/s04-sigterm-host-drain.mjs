// S04 — SIGTERM during a rolling deploy. The host owns a graceful-drain SIGTERM handler that
// finishes in-flight work for 1.5s and then exits 0. Does the SDK cut the drain short, and is
// telemetry produced during the drain delivered?
import { init, captureException } from '../../../dist/index.js'
import { API_KEY, opts, emit } from './common.mjs'

const hostListeners = Number(process.env.AUDIT_HOST_LISTENERS ?? '1')
const startedAt = Date.now()

process.on('SIGTERM', () => {
  console.log('HOST_DRAIN_START')
  // An in-flight request fails while the host is draining.
  setTimeout(() => captureException(new Error('S04 error during graceful drain')), 300)
  setTimeout(() => {
    emit({ hostDrainCompleteMs: Date.now() - startedAt })
    console.log('HOST_DRAIN_COMPLETE')
    process.exit(0)
  }, 1500)
})
if (hostListeners >= 2) process.on('SIGTERM', () => console.log('HOST_SECOND_LISTENER'))

await init(opts())
process.on('exit', code => {
  process.stdout.write(`RESULT:${JSON.stringify({ exitAtMs: Date.now() - startedAt, code })}\n`)
})
// Windows cannot deliver a catchable SIGTERM to a child, so dispatch it to the listeners directly.
setTimeout(() => process.emit('SIGTERM', 'SIGTERM'), 200)
setInterval(() => {}, 1000) // keep alive like an HTTP server
