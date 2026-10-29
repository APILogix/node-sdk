// V11 — C1/H2 follow-up. The dedup entry is now removed when beforeSend drops an event, but not
// when an eventProcessor drops it. First occurrence dropped by a processor, second allowed.
import { init, captureException, flush } from '../../../dist/index.js'
import { opts, emit, sleep } from './common.mjs'

let dropping = true
await init(opts({ eventProcessors: [event => (dropping ? null : event)] }))
const fire = () => captureException(new Error('V11 same error'))
fire()
await sleep(300)
dropping = false
fire()
await sleep(300)
await flush()
await sleep(300)
emit({ captures: 2 })
process.exit(0)
