import { fork } from 'node:child_process'
import { once } from 'node:events'
import http from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { gunzipSync } from 'node:zlib'
import { pathToFileURL } from 'node:url'
import { setTimeout as wait } from 'node:timers/promises'

const DIST_ROOT = path.resolve(process.env.DIST_ROOT || 'dist')
const TEST_ROOT = path.resolve(process.env.TEST_ROOT || process.cwd())
const FLUSH_INTERVAL_MS = Number(process.env.FLUSH_INTERVAL_MS || 5000)
const RATE_RPS = Number(process.env.RATE_RPS || 50)
const KILL_AFTER_MS = Number(process.env.KILL_AFTER_MS || 7200)
const COLLECTOR_PORT = Number(process.env.COLLECTOR_PORT || 19331)
const APP_PORT = Number(process.env.APP_PORT || 19332)
const toUrl = (p) => pathToFileURL(p).href

const role = process.argv[2]

if (role === 'app') {
  const sdk = await import(toUrl(path.join(DIST_ROOT, 'index.js')))
  process.env.LYNKTRACE_ENDPOINT = `http://127.0.0.1:${COLLECTOR_PORT}`
  await sdk.init({ apiKey: 'local-sigkill-test', initTimeoutMs: 10000 })
  if (!sdk.getHealth().initialized) throw new Error('SDK init failed')
  const express = (await import('express')).default
  const { lynktraceMiddleware } = await import(toUrl(path.join(DIST_ROOT, 'instrumentation/express.js')))
  const app = express()
  app.use(lynktraceMiddleware())
  app.get('/work', (_req, res) => {
    res.setHeader('Content-Type', 'application/json')
    res.end('{"ok":true}')
  })
  app.listen(APP_PORT, '127.0.0.1', () => process.send('ready'))
} else {
  const tmpLocalAppData = mkdtempSync(path.join(os.tmpdir(), 'sdk-sigkill-'))
  const { TEST_REMOTE_CONFIG } = await import(toUrl(path.join(TEST_ROOT, 'dist-tests/tests/fixtures/remote-config.js')))
  const cfg = structuredClone(TEST_REMOTE_CONFIG)
  Object.assign(cfg.features, { tracing: true, requestCapture: true, errors: true, metrics: true })
  Object.assign(cfg.sampling, { traces: 1, requests: 1, errors: 1, metrics: 1, spans: 1 })
  for (const [name, r] of Object.entries(cfg.transport.routes)) {
    Object.assign(r, {
      url: `http://127.0.0.1:${COLLECTOR_PORT}/api/v1/${name}`,
      batchSize: 500,
      flushIntervalMs: FLUSH_INTERVAL_MS,
    })
  }

  let posts = 0
  let totalEvents = 0
  const byType = {}
  const postTimes = []
  const postDetails = []
  let startWall = Date.now()
  const server = http.createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    res.setHeader('Content-Type', 'application/json')
    if (req.url === '/v1/init') {
      return res.end(JSON.stringify({ success: true, ...cfg.sdk, config: cfg }))
    }
    const buf = Buffer.concat(chunks)
    const raw = buf.length && buf[0] === 31 ? gunzipSync(buf) : buf
    const body = raw.length ? JSON.parse(raw) : {}
    const evs = body.events ?? []
    posts++
    totalEvents += evs.length
    postTimes.push(Date.now() - startWall)
    postDetails.push({ t: Date.now() - startWall, route: (req.url || '').split('/').pop(), n: evs.length, raw: raw.length, wire: buf.length })
    for (const e of evs) byType[e.type] = (byType[e.type] ?? 0) + 1
    res.end('{"success":true}')
  })
  await new Promise((resolve) => server.listen(COLLECTOR_PORT, '127.0.0.1', resolve))

  const child = fork(new URL(import.meta.url), ['app'], {
    env: { ...process.env, LOCALAPPDATA: tmpLocalAppData },
  })
  await once(child, 'message')

  const agent = new http.Agent({ keepAlive: true, maxSockets: 32 })
  let sentRequests = 0
  let okRequests = 0
  const startLoad = Date.now()
  startWall = startLoad
  let lastReqAt = startLoad
  const stopAt = startLoad + KILL_AFTER_MS

  const inFlight = new Set()
  while (Date.now() < stopAt) {
    const due = Math.floor(((Date.now() - startLoad) * RATE_RPS) / 1000)
    while (sentRequests < due && Date.now() < stopAt) {
      sentRequests++
      const req = http.get({ host: '127.0.0.1', port: APP_PORT, path: '/work', agent }, (res) => {
        res.resume()
        res.once('end', () => {
          okRequests++
          lastReqAt = Date.now()
          inFlight.delete(req)
        })
      })
      req.on('error', () => inFlight.delete(req))
      inFlight.add(req)
    }
    await wait(5)
  }

  const exitPromise = once(child, 'exit')
  const killElapsedMs = Date.now() - startLoad
  child.kill('SIGKILL')
  const [exitCode, signal] = await exitPromise
  await wait(300)
  agent.destroy()
  server.closeAllConnections()
  await new Promise((resolve) => server.close(resolve))
  rmSync(tmpLocalAppData, { recursive: true, force: true })

  const expectedEvents = okRequests * 5 // 1 request + 3 spans + 1 trace
  const lostRequests = Math.max(0, okRequests - (byType.request ?? 0))
  const lostTraces = Math.max(0, okRequests - (byType.trace ?? 0))
  const lostEvents = Math.max(0, expectedEvents - totalEvents)
  const lostSecondsApprox = lostEvents / (RATE_RPS * 5)
  console.log(JSON.stringify({
    flushIntervalMs: FLUSH_INTERVAL_MS,
    rateRps: RATE_RPS,
    killElapsedMs,
    exitCode,
    signal,
    okRequests,
    expectedEvents,
    receivedPosts: posts,
    receivedEvents: totalEvents,
    byType,
    lostRequests,
    lostTraces,
    lostEvents,
    lostSecondsApprox: Number(lostSecondsApprox.toFixed(2)),
    withinOneFlushInterval: lostSecondsApprox <= (FLUSH_INTERVAL_MS / 1000) + 0.5,
    postDetails,
  }, null, 2))
}
