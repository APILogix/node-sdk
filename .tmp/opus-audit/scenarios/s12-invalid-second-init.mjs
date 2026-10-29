// S12 — A second module (worker, library, plugin) calls init() without an API key while the SDK
// is already running. That call should be rejected without touching the running SDK.
import * as sdk from '../../../dist/index.js'
import { API_KEY, opts, emit, sleep, snapshot } from './common.mjs'

await sdk.init(opts())
sdk.captureException(new Error('S12 before invalid init'))
await sdk.flush()
const before = snapshot(sdk)

let second
try { second = (await sdk.init({ apiKey: '' })) ? 'config' : 'undefined' } catch (e) { second = `threw:${e.code ?? e.message}` }
const mid = snapshot(sdk)

sdk.captureException(new Error('S12 after invalid init'))
await sdk.flush()
await sleep(300)

let third
try { third = (await sdk.init(opts())) ? 'config' : 'undefined' } catch (e) { third = `threw:${e.code ?? e.message}` }
const after = snapshot(sdk)

emit({ before, second, mid, third, after })
process.exit(0)
