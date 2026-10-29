// V03 — C4 follow-up. The fix sends late-finishing replays from inside replay() only when
// client.initialized is already true. If replay outlives its init timeout but finishes before
// activation completes (slow plugin setup), the events are neither returned nor sent.
import { readdirSync } from 'node:fs'
import { init, flush } from '../../../dist/index.js'
import { opts, emit, sleep } from './common.mjs'

const directory = process.env.AUDIT_QUEUE_DIR
const filesBefore = readdirSync(directory)
let busy = true
const busyUntil = Date.now() + 2000
;(function hog() {
  const end = Date.now() + 40
  while (Date.now() < end) { /* CPU-bound startup work */ }
  if (busy && Date.now() < busyUntil) setImmediate(hog)
})()

const slowPlugin = { meta: { name: 'slow-setup', version: '1.0.0' }, setup: () => sleep(4000) }
await init(opts({ offlineQueue: { ioTimeoutMs: 500 }, plugins: [slowPlugin] }))
busy = false
await sleep(4000)
await flush()
await sleep(500)
emit({ filesBefore, filesAfter: readdirSync(directory) })
process.exit(0)
