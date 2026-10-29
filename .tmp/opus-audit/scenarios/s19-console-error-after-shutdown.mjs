// S19 — errors + logging features both enabled (both patch console.error). After a graceful
// shutdown() console.error must still print; after a re-init it must not throw.
import * as sdk from '../../../dist/index.js'
import { API_KEY, opts, emit, sleep } from './common.mjs'

const stderrWrites = []
const realWrite = process.stderr.write.bind(process.stderr)
process.stderr.write = (chunk, ...rest) => {
  stderrWrites.push(String(chunk))
  return realWrite(chunk, ...rest)
}
const printed = marker => stderrWrites.some(w => w.includes(marker))

await sdk.init(opts())
console.error('S19_MARKER_WHILE_RUNNING')
await sleep(50)
const whileRunning = printed('S19_MARKER_WHILE_RUNNING')

await sdk.shutdown(3000)
console.error('S19_MARKER_AFTER_SHUTDOWN')
await sleep(50)
const afterShutdown = printed('S19_MARKER_AFTER_SHUTDOWN')

await sdk.init(opts())
let afterReinit
try {
  console.error('S19_MARKER_AFTER_REINIT')
  await sleep(50)
  afterReinit = printed('S19_MARKER_AFTER_REINIT') ? 'printed' : 'silent'
} catch (e) {
  afterReinit = `threw:${e?.constructor?.name}:${String(e?.message).slice(0, 60)}`
}

emit({ whileRunning, afterShutdown, afterReinit })
process.exit(0)
