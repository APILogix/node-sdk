// S18 — Restart after an outage: thousands of undelivered events are waiting in the offline
// queue. The app does heavy synchronous startup work at the same time (module loading, cache
// warm-up). Are the persisted events delivered, or deleted without being sent?
import { readdirSync } from 'node:fs'
import { init, flush } from '../../../dist/index.js'
import { API_KEY, opts, emit, sleep } from './common.mjs'

const directory = process.env.AUDIT_QUEUE_DIR
const filesBefore = readdirSync(directory)

// Simulated busy startup: ~40 ms of synchronous work per macrotask for ~4 s.
let busy = true
const busyUntil = Date.now() + 4000
;(function hog() {
  const end = Date.now() + 40
  while (Date.now() < end) { /* CPU-bound startup work */ }
  if (busy && Date.now() < busyUntil) setImmediate(hog)
})()

await init(opts({ offlineQueue: { directory, ioTimeoutMs: 500 } }))
busy = false
await sleep(6000) // let any background replay finish
await flush()
await sleep(500)
emit({ filesBefore, filesAfter: readdirSync(directory) })
process.exit(0)
