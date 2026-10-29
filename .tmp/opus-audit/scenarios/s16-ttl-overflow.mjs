// S16 — Backend sends runtime.configTtlSeconds = 2592000 (30 days, "effectively never refresh").
// Count how many /v1/sdk-config refreshes the SDK performs in 3 seconds.
import { init } from '../../../dist/index.js'
import { API_KEY, opts, emit, sleep } from './common.mjs'

const warnings = []
process.on('warning', w => warnings.push(w.name))
await init(opts())
await sleep(3000)
emit({ warnings: [...new Set(warnings)] })
process.exit(0)
