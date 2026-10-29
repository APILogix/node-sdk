// S11 — Control plane briefly unavailable at boot (deploy / LB overload). The first /v1/init
// answer is either an nginx HTML 502 page or a JSON 503; the next answer is healthy.
import { init, getHealth } from '../../../dist/index.js'
import { API_KEY, opts, emit, sleep } from './common.mjs'

await init(opts({ initTimeoutMs: 2000, initRetries: 2 }))
const afterInit = getHealth().initialized
await sleep(4000)
emit({ afterInit, afterWait: getHealth().initialized })
process.exit(0)
