// V10 — H6 trade-off. beforeSend is now fail-closed with a fixed 100 ms budget. A guard that does
// a legitimate 150 ms lookup and ALLOWS the event: how many events survive?
import { init, captureException, flush } from '../../../dist/index.js'
import { opts, emit, sleep } from './common.mjs'

await init(opts({ beforeSend: async event => { await sleep(150); return event } }))
for (let i = 0; i < 5; i++) captureException(new Error(`V10 allowed event ${i}`))
await sleep(800)
await flush()
await sleep(300)
emit({ captured: 5 })
process.exit(0)
