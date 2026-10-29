// V02 — C8 follow-up. The parser fix strips "<name>: <message>" from the stack only when the
// stack still starts with it. Three common patterns break that assumption.
import { fileURLToPath } from 'node:url'
import { init, captureException, flush } from '../../../dist/index.js'
import { opts, emit, sleep } from './common.mjs'

const target = fileURLToPath(new URL('../fixtures/config/database.js', import.meta.url))
const injected = `bob\n    at loadConfig (${target}:3:1)`
await init(opts())

// A: neutral file name, plain Error (checks whether the denylist was the only protection)
captureException(new Error(`V02-A Invalid username: ${injected}`))

// B: message rewritten after construction (wrapping/annotation pattern)
const b = new Error(`Invalid username: ${injected}`)
b.message = `V02-B Login failed: ${b.message}`
captureException(b)

// C: custom error class that sets name in its constructor
class ValidationError extends Error {
  constructor(message) { super(message); this.name = 'ValidationError' }
}
captureException(new ValidationError(`V02-C Invalid username: ${injected}`))

// D: name assigned after construction
const d = new Error(`V02-D Invalid username: ${injected}`)
d.name = 'AuthError'
captureException(d)

// E: stack already read (e.g. by a logger) BEFORE the message is annotated and the error captured
const e = new Error(`Invalid username: ${injected}`)
void e.stack
e.message = `V02-E Login failed: ${e.message}`
captureException(e)

await sleep(800)
await flush()
await sleep(300)
emit({ target, stackHeaders: { C: new ValidationError('x').stack.split('\n')[0], D: d.stack.split('\n')[0] } })
process.exit(0)
