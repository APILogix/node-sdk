// V09 — C3 follow-up. The fix guards on client.initialized. What if the invalid init() arrives
// while the first init() is still in flight (two entrypoints booting concurrently)?
import * as sdk from '../../../dist/index.js'
import { opts, emit, sleep, snapshot } from './common.mjs'

const first = sdk.init(opts()).then(r => (r ? 'config' : 'undefined'), e => `threw:${e.code ?? e.message}`)
await sleep(20)
const second = await sdk.init({ apiKey: '' }).then(r => (r ? 'config' : 'undefined'), e => `threw:${e.code ?? e.message}`)
const firstResult = await first
await sleep(300)
sdk.captureException(new Error('V09 after concurrent invalid init'))
await sdk.flush()
await sleep(300)
emit({ firstResult, second, after: snapshot(sdk) })
process.exit(0)
