// S01 — Baseline: uncaught exception with default options must be captured as fatal and exit(1).
import { init } from '../../../dist/index.js'
import { API_KEY, opts, emit } from './common.mjs'

await init(opts())
emit({ phase: 'initialized' })
setTimeout(() => { throw new Error('S01 fatal crash in worker') }, 50)
setInterval(() => {}, 1000) // keep alive like a server
