// V12 — H8 follow-up. 200s are fixed; are ordinary client errors (404 route-not-found from bot
// scans, 401, 422 validation) still reported as exceptions?
import Fastify from 'fastify'
import { init, lynktraceFastifyPlugin, flush } from '../../../dist/index.js'
import { opts, emit, sleep } from './common.mjs'

await init(opts())
const app = Fastify()
await app.register(lynktraceFastifyPlugin)
app.get('/me', async (_req, reply) => reply.code(401).send({ message: 'Unauthorized' }))
app.post('/orders', async (_req, reply) => reply.code(422).send({ message: 'quantity must be positive' }))
await app.listen({ port: 0, host: '127.0.0.1' })
const base = `http://127.0.0.1:${app.server.address().port}`
const statuses = []
statuses.push((await fetch(`${base}/wp-login.php`)).status)
statuses.push((await fetch(`${base}/me`)).status)
statuses.push((await fetch(`${base}/orders`, { method: 'POST' })).status)
await sleep(300)
await flush()
await app.close()
await sleep(200)
emit({ statuses })
process.exit(0)
