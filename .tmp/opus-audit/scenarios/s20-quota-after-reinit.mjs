// S20 — Backend answers HTTP 429 (rate limited). The SDK should enter quota back-off. Repeat the
// same thing after shutdown() + init() (serverless warm start / hot reload).
import * as sdk from '../../../dist/index.js'
import { API_KEY, opts, emit, sleep } from './common.mjs'

async function session(label) {
  await sdk.init(opts())
  sdk.captureException(new Error(`S20 ${label} rate limited`))
  await sleep(700)
  const quota = sdk.getHealth().quota.state
  const sd = await sdk.shutdown(2000)
  return { quota, shutdownCompleted: sd.completed, timedOut: sd.timedOut }
}

const first = await session('first')
emit({ phase: 'first-done', first })
const second = await session('second')
emit({ first, second })
process.exit(0)
