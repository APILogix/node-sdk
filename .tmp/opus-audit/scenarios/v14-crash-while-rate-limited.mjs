// V14 — regression check for the M2 fix (flush() now stops while QUOTA_EXHAUSTED). The backend
// rate-limits the first errors batch (429, Retry-After 30) and is healthy afterwards. The process
// then crashes. QuotaController promises P0 fatal events are never dropped during back-off.
import { init, captureException, getHealth } from '../../../dist/index.js'
import { opts, emit, sleep } from './common.mjs'

await init(opts())
captureException(new Error('V14 request failed before crash'))
await sleep(800)
emit({ quotaBeforeCrash: getHealth().quota.state })
setTimeout(() => { throw new Error('V14 fatal crash while rate limited') }, 50)
setInterval(() => {}, 1000)
