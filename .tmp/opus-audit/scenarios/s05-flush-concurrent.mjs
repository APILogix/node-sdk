// S05 — Public flush() is documented as "safe to call concurrently with regular event capture".
// Capture continuously from a busy loop while flush() is called periodically (e.g. a health
// probe, a per-request flush in Cloud Run, or a periodic flusher) and count rejections.
// AUDIT_ASYNC_HOOK=1 adds a beforeSend that awaits 2 ms (consent / feature-flag lookup), which
// makes each pipeline span more than one event-loop turn — the normal case for real hooks.
import { init, captureEvent, flush } from '../../../dist/index.js'
import { opts, emit, sleep } from './common.mjs'

const asyncHook = process.env.AUDIT_ASYNC_HOOK === '1'
await init(opts(asyncHook ? { beforeSend: async event => { await sleep(2); return event } } : {}))

let total = 0
let accepted = 0
const reasons = {}
const capture = setInterval(() => {
  for (let k = 0; k < 5; k++) {
    const receipt = captureEvent({ type: 'message', message: `S05 message ${total}`, severity: 'info', timestamp: Date.now() })
    total++
    if (receipt.accepted) accepted++
    else reasons[receipt.reason] = (reasons[receipt.reason] ?? 0) + 1
  }
}, 1)
const flusher = setInterval(() => { void flush() }, 50)

await sleep(2000)
clearInterval(capture)
clearInterval(flusher)
await flush()
await sleep(400)
emit({ asyncHook, total, accepted, reasons })
process.exit(0)
