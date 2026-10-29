// S08 — beforeSend used as a privacy guard. A guard that throws, or that needs >100 ms to decide
// (async policy lookup) and returns null, must not let the event through.
import { init, captureException, flush } from '../../../dist/index.js'
import { API_KEY, opts, emit, sleep } from './common.mjs'

await init(opts({
  beforeSend: async event => {
    const message = String(event.message ?? '')
    if (message.includes('S08-A')) throw new Error('PII guard crashed')
    if (message.includes('S08-B')) {
      await sleep(150)
      return null
    }
    return event
  },
}))

captureException(new Error('S08-A guard throws: CANARY_PII customer 4111-xxxx'))
captureException(new Error('S08-B slow policy says drop'))
captureException(new Error('S08-C normal event'))
await sleep(600)
await flush()
await sleep(300)
emit({ done: true })
process.exit(0)
