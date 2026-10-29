// V05c — same as V05 but without intercepting process.stderr, so the harness sees what really
// reaches the terminal. Also times three consecutive console.error calls after re-init.
import { performance } from 'node:perf_hooks'
import * as sdk from '../../../dist/index.js'
import { opts, emit, sleep } from './common.mjs'

await sdk.init(opts())
await sdk.shutdown(3000)
await sdk.init(opts())
const timings = []
for (let i = 0; i < 3; i++) {
  const t0 = performance.now()
  let threw = null
  try { console.error(`V05C_AFTER_REINIT_${i}`) } catch (e) { threw = e?.constructor?.name ?? String(e) }
  timings.push({ ms: Math.round(performance.now() - t0), threw })
}
await sleep(300)
emit({ timings })
process.exit(0)
