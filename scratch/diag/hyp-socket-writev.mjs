// H-socket: count net.Socket write / _writev calls and bytes per write during 10s @ 1k RPS
// Compares OFF (plain Express) vs ON (full SDK).
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { performance } from 'node:perf_hooks'
import { setTimeout as wait } from 'node:timers/promises'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

if (process.send) process.on('disconnect', () => process.exit(0))
const role = process.argv[2]
const host = '127.0.0.1'
const WT_ROOT = path.resolve(process.env.WT_ROOT || 'C:/Users/vikas/AppData/Local/Temp/sdk-wt/be13483')
const COLLECTOR_PORT = 19261
const APP_PORT = 19262
const toUrl = (p) => pathToFileURL(p).href

if (role === 'collector') {
  const { TEST_REMOTE_CONFIG } = await import(toUrl(path.join(WT_ROOT, 'dist-tests/tests/fixtures/remote-config.js')))
  const c = structuredClone(TEST_REMOTE_CONFIG)
  Object.assign(c.features, { tracing: true, requestCapture: true, errors: true, metrics: true })
  Object.assign(c.sampling, { traces: 1, requests: 1, errors: 1, metrics: 1, spans: 1 })
  for (const [name, r] of Object.entries(c.transport.routes)) {
    Object.assign(r, { url: `http://${host}:${COLLECTOR_PORT}/api/v1/${name}`, flushIntervalMs: 100 })
  }
  const http = await import('node:http')
  http.createServer(async (req, res) => {
    const chunks = []
    for await (const ch of req) chunks.push(ch)
    res.setHeader('Content-Type', 'application/json')
    if (req.url === '/v1/init') return res.end(JSON.stringify({ success: true, ...c.sdk, config: c }))
    const b = Buffer.concat(chunks)
    if (b.length && b[0] === 31) try { gunzipSync(b) } catch {}
    res.end('{"success":true}')
  }).listen(COLLECTOR_PORT, host, () => process.send(true))
} else if (role === 'app') {
  const net = await import('node:net')
  let writeCalls = 0, writeBytes = 0, writevCalls = 0, writevChunks = 0, writevBytes = 0
  let measuring = false
  const origWrite = net.Socket.prototype._write
  const origWritev = net.Socket.prototype._writev
  net.Socket.prototype._write = function (chunk, enc, cb) {
    if (measuring) { writeCalls++; writeBytes += chunk?.length ?? 0 }
    return origWrite.call(this, chunk, enc, cb)
  }
  if (origWritev) {
    net.Socket.prototype._writev = function (chunks, cb) {
      if (measuring) {
        writevCalls++
        writevChunks += chunks.length
        for (const c of chunks) writevBytes += c.chunk?.length ?? 0
      }
      return origWritev.call(this, chunks, cb)
    }
  }
  const isOn = process.argv[3] === 'on'
  let sdk = null
  if (isOn) {
    sdk = await import(toUrl(path.join(WT_ROOT, 'dist/index.js')))
    process.env.LYNKTRACE_ENDPOINT = `http://${host}:${COLLECTOR_PORT}`
    await sdk.init({ apiKey: 'local-benchmark-synthetic', initTimeoutMs: 10000 })
  }
  const expressMod = await import('express')
  const app = expressMod.default()
  if (isOn) app.use((await import(toUrl(path.join(WT_ROOT, 'dist/instrumentation/express.js')))).lynktraceMiddleware())
  app.get('/api/v1/test-workload', (_, res) => {
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ status: 'ok', time: Date.now() }))
  })
  process.on('message', async (m) => {
    if (m === 'start') { writeCalls = 0; writeBytes = 0; writevCalls = 0; writevChunks = 0; writevBytes = 0; measuring = true; process.send(true) }
    else if (m === 'end') { measuring = false; process.send({ writeCalls, writeBytes, writevCalls, writevChunks, writevBytes, totalSyscalls: writeCalls + writevCalls, totalBytes: writeBytes + writevBytes }) }
    else if (m === 'stop') { await sdk?.shutdown(); process.exit(0) }
  })
  app.listen(APP_PORT, host, () => process.send(true))
} else {
  const http = await import('node:http')
  const out = {}
  for (const mode of ['off', 'on']) {
    const tmpLocal = mkdtempSync(path.join(os.tmpdir(), `lt-sock-${mode}-`))
    const env = { ...process.env, LOCALAPPDATA: tmpLocal, APPDATA: tmpLocal }
    const spawnRole = async (...a) => { const p = fork(new URL(import.meta.url), a, { env }); p.on('exit', c => { if (c) process.exit(c) }); await once(p, 'message'); return p }
    const col = await spawnRole('collector')
    const app = await spawnRole('app', mode)
    const agent = new http.Agent({ keepAlive: true, maxSockets: 256, maxFreeSockets: 256 })
    async function load(r, secs) {
      let active = 0, issued = 0, ok = 0
      const start = performance.now(), end = start + secs * 1000
      while (performance.now() < end) {
        const due = Math.floor(((performance.now() - start) * r) / 1000)
        while (issued < due && active < 256) {
          issued++; active++
          const rq = http.get({ host, port: APP_PORT, path: '/api/v1/test-workload', agent }, (res) => { res.resume(); res.once('end', () => { active--; if (res.statusCode === 200) ok++ }) })
          rq.on('error', () => active--)
        }
        await wait(1)
      }
      while (active) await wait(2)
      return ok
    }
    await load(1000, 3)
    app.send('start'); await once(app, 'message')
    const ok = await load(1000, 10)
    app.send('end'); const st = (await once(app, 'message'))[0]
    out[mode] = { ok, ...st, syscallsPerReq: st.totalSyscalls / ok, writevPerReq: st.writevCalls / ok, avgBytesPerWrite: st.totalSyscalls ? st.totalBytes / st.totalSyscalls : 0 }
    agent.destroy()
    app.send('stop'); await once(app, 'exit')
    col.kill(); await once(col, 'exit')
    rmSync(tmpLocal, { recursive: true, force: true })
  }
  writeFileSync(path.resolve('perf-results/root-cause/hyp-socket-writev.json'), JSON.stringify(out, null, 2), 'utf8')
  console.log(JSON.stringify(out, null, 2))
}
