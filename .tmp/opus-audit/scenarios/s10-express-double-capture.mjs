// S10 — Express documented setup: lynktraceMiddleware + lynktraceExpressErrorHandler, one failing
// request. How many error events reach the backend for ONE exception?
import express from 'express'
import { once } from 'node:events'
import { init, lynktraceMiddleware, lynktraceExpressErrorHandler, flush } from '../../../dist/index.js'
import { API_KEY, opts, emit, sleep } from './common.mjs'

await init(opts())
const app = express()
app.use(lynktraceMiddleware())
app.get('/orders/:id', () => { throw new Error('S10 inventory service timeout') })
app.use(lynktraceExpressErrorHandler())
const server = app.listen(0, '127.0.0.1')
await once(server, 'listening')

const status = (await fetch(`http://127.0.0.1:${server.address().port}/orders/42`)).status
await sleep(300)
await flush()
server.close()
await sleep(200)
emit({ status })
process.exit(0)
