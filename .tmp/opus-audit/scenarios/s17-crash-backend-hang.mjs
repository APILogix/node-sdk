// S17 — The ingest backend is hung (accepts the TCP connection, never answers) at the moment the
// process crashes. AUDIT_PHASE=crash crashes; AUDIT_PHASE=restart is the next process start that
// should replay anything persisted to the offline queue.
import { readdirSync } from 'node:fs'
import { init, flush } from '../../../dist/index.js'
import { API_KEY, opts, emit, sleep } from './common.mjs'

const directory = process.env.AUDIT_QUEUE_DIR
const crashTimeoutMs = process.env.AUDIT_CRASH_TIMEOUT ? Number(process.env.AUDIT_CRASH_TIMEOUT) : undefined
await init(opts({ offlineQueue: { directory }, ...(crashTimeoutMs ? { crashTimeoutMs } : {}) }))

if (process.env.AUDIT_PHASE === 'crash') {
  setTimeout(() => { throw new Error('S17 fatal crash while backend is hung') }, 50)
  setInterval(() => {}, 1000)
} else {
  await sleep(1500)
  await flush()
  await sleep(300)
  emit({ filesAfterRestart: readdirSync(directory) })
  process.exit(0)
}
