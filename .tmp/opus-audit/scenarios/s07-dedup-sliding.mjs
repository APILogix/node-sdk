// S07 — A recurring error (e.g. an upstream that fails every few seconds). With a 400 ms
// suppression window, a fixed window should still report it roughly once per window.
import { init, captureException, flush } from '../../../dist/index.js'
import { errorDeduplicator } from '../../../dist/processors/deduplicator.js'
import { API_KEY, opts, emit, sleep } from './common.mjs'

await init(opts())
errorDeduplicator.configure({ suppressionWindowMs: 400 })

function callUpstream() {
  captureException(new Error('S07 recurring upstream timeout'))
}

const captures = 12
for (let i = 0; i < captures; i++) {
  callUpstream()
  await sleep(250)
}
await flush()
await sleep(300)
emit({ captures, windowMs: 400, intervalMs: 250, suppressed: errorDeduplicator.getStats().suppressedCount })
process.exit(0)
