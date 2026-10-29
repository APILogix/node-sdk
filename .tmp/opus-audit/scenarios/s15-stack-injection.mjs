// S15 — User-controlled text inside an error message ("Invalid username: <input>").
// If the input contains a line that looks like a stack frame, does the SDK read that file from
// disk and ship its contents to the backend as "source context"?
import { fileURLToPath } from 'node:url'
import { init, captureException, flush } from '../../../dist/index.js'
import { API_KEY, opts, emit, sleep } from './common.mjs'

const secretFile = fileURLToPath(new URL('../fixtures/prod-secrets.js', import.meta.url))
await init(opts())

const attackerInput = `bob\n    at loadConfig (${secretFile}:3:1)`
captureException(new Error(`Invalid username: ${attackerInput}`))
await sleep(800)
await flush()
await sleep(300)
emit({ secretFile })
process.exit(0)
