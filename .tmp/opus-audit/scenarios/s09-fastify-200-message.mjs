// S09 — Fastify: successful 200 responses whose JSON body contains a `message` field.
import Fastify from 'fastify'
import { init, lynktraceFastifyPlugin, flush } from '../../../dist/index.js'
import { API_KEY, opts, emit, sleep } from './common.mjs'

await init(opts())
const app = Fastify()
await app.register(lynktraceFastifyPlugin)
app.post('/users', async () => ({ success: true, message: 'User created' }))
app.get('/health', async () => ({ status: 'ok', message: 'healthy' }))
await app.listen({ port: 0, host: '127.0.0.1' })
const base = `http://127.0.0.1:${app.server.address().port}`

const statuses = []
for (let i = 0; i < 3; i++) statuses.push((await fetch(`${base}/users`, { method: 'POST' })).status)
statuses.push((await fetch(`${base}/health`)).status)

await sleep(300)
await flush()
await app.close()
await sleep(200)
emit({ statuses })
process.exit(0)
