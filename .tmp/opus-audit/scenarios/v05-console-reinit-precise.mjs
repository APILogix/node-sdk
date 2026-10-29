// V05 — C6 follow-up. Count how many times ONE console.error call prints and how long it takes,
// after init → shutdown → init, with and without a third-party wrapper installed in between.
import { performance } from 'node:perf_hooks'
import * as sdk from '../../../dist/index.js'
import { opts, emit, sleep } from './common.mjs'

const writes = []
const realWrite = process.stderr.write.bind(process.stderr)
process.stderr.write = (chunk, ...rest) => { writes.push(String(chunk)); return realWrite(chunk, ...rest) }
const count = marker => writes.filter(w => w.includes(marker)).length

function probe(marker) {
  const t0 = performance.now()
  let threw = null
  try { console.error(marker) } catch (e) { threw = e?.constructor?.name ?? String(e) }
  return { prints: count(marker), ms: Math.round(performance.now() - t0), threw }
}

const thirdParty = process.env.AUDIT_THIRD_PARTY === '1'
await sdk.init(opts())
if (thirdParty) {
  // e.g. a logging library or test framework wrapping console.error after the SDK started
  const prev = console.error
  console.error = function libraryWrapper(...args) { return prev.apply(this, args) }
}
const running = probe('V05_RUNNING')
await sdk.shutdown(3000)
const afterShutdown = probe('V05_AFTER_SHUTDOWN')
await sdk.init(opts())
const afterReinit = probe('V05_AFTER_REINIT')
await sleep(300)
await sdk.flush()
await sleep(300)
emit({ thirdParty, running, afterShutdown, afterReinit })
process.exit(0)
