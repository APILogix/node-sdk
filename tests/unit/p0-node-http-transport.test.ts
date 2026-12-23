import assert from 'node:assert/strict'
import http from 'node:http'
import https from 'node:https'
import { describe, it } from 'node:test'
import { once } from 'node:events'
import { BasicTracerProvider, InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace-base'
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks'
import { isTracingSuppressed } from '@opentelemetry/core'
import { context as otelContext, trace } from '@opentelemetry/api'
import { ConnectionManager } from '../../src/transport/connection-manager.js'
import { sendNodeHttpRequest } from '../../src/transport/node-http-client.js'
import { hasProxyForTarget } from '../../src/utils/proxy.js'

function makeConnectionManager(overrides: Partial<ConstructorParameters<typeof ConnectionManager>[0]> = {}) {
  return new ConnectionManager({
    maxTotalConnections: 8,
    maxConnectionsPerRoute: {
      errors: 4, events: 4, traces: 4, spans: 4, metrics: 4, logs: 4, profiles: 2, crons: 2, requests: 4,
    },
    connectionTimeoutMs: 2_000,
    socketTimeoutMs: 2_000,
    connectionTTLMs: 60_000,
    idleConnectionTimeoutMs: 5_000,
    ...overrides,
  })
}

describe('A3 node:http transport guardrails', () => {
  it('uses dedicated keep-alive agents without mutating globalAgent and reuses one socket', async () => {
    const origHttpMax = http.globalAgent.maxSockets
    const origHttpsMax = https.globalAgent.maxSockets
    let connections = 0
    const server = http.createServer(async (req, res) => {
      for await (const _chunk of req) { /* drain */ }
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end('{"success":true}')
    })
    server.on('connection', () => { connections++ })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const { port } = server.address() as { port: number }
    const cm = makeConnectionManager()

    try {
      const agents = cm.getNodeAgents()!
      assert.notEqual(agents.http, http.globalAgent)
      assert.notEqual(agents.https, https.globalAgent)
      assert.equal(http.globalAgent.maxSockets, origHttpMax)
      assert.equal(https.globalAgent.maxSockets, origHttpsMax)
      assert.equal((agents.http as unknown as { options: http.AgentOptions }).options.scheduling, 'lifo')

      const payload = Buffer.from('{"events":[]}', 'utf8')
      for (let i = 0; i < 4; i++) {
        const res = await sendNodeHttpRequest(
          `http://127.0.0.1:${port}/api/v1/spans`,
          { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-lynktrace-internal': '1' }, body: payload, keepAlive: true },
          agents,
          2_000,
        )
        assert.equal(res.status, 200)
        assert.equal(await res.clone().json().then((d: any) => d.success), true)
        assert.equal(await res.text(), '{"success":true}')
      }
      assert.equal(connections, 1)
    } finally {
      await cm.shutdown()
      server.close()
    }
  })

  it('drains oversized (>256 KiB) and 204/500 responses without leaking sockets', async () => {
    let connections = 0
    const server = http.createServer(async (req, res) => {
      for await (const _chunk of req) { /* drain */ }
      if (req.url === '/big') {
        res.writeHead(200, { 'Content-Type': 'text/plain' })
        res.end('x'.repeat(300 * 1024))
      } else if (req.url === '/empty') {
        res.writeHead(204)
        res.end()
      } else {
        res.writeHead(500, { 'Content-Type': 'application/json' })
        res.end('{"error":"boom"}')
      }
    })
    server.on('connection', () => { connections++ })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const { port } = server.address() as { port: number }
    const cm = makeConnectionManager()

    try {
      const agents = cm.getNodeAgents()!
      const payload = Buffer.from('{}', 'utf8')
      const r1 = await sendNodeHttpRequest(`http://127.0.0.1:${port}/big`, { method: 'POST', headers: {}, body: payload, keepAlive: true }, agents, 2_000)
      assert.equal(r1.status, 200)
      assert.equal((await r1.text()).length, 0)

      const r2 = await sendNodeHttpRequest(`http://127.0.0.1:${port}/empty`, { method: 'POST', headers: {}, body: payload, keepAlive: true }, agents, 2_000)
      assert.equal(r2.status, 204)
      await r2.body?.cancel()

      const r3 = await sendNodeHttpRequest(`http://127.0.0.1:${port}/err`, { method: 'POST', headers: {}, body: payload, keepAlive: true }, agents, 2_000)
      assert.equal(r3.status, 500)
      await r3.body?.cancel()

      assert.equal(connections, 1)
    } finally {
      await cm.shutdown()
      server.close()
    }
  })

  it('destroys request cleanly on timeout and AbortSignal', async () => {
    const server = http.createServer(async (req, res) => {
      for await (const _chunk of req) { /* hold open */ }
      setTimeout(() => { if (!res.destroyed) res.end('late') }, 1_000).unref()
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const { port } = server.address() as { port: number }
    const cm = makeConnectionManager()

    try {
      const agents = cm.getNodeAgents()!
      await assert.rejects(
        sendNodeHttpRequest(
          `http://127.0.0.1:${port}/slow`,
          { method: 'POST', headers: {}, body: Buffer.from('{}'), keepAlive: true },
          agents,
          80,
        ),
        (err: Error) => err.name === 'AbortError' && err.message.includes('timed out'),
      )

      const ac = new AbortController()
      setTimeout(() => ac.abort(new Error('shutdown abort')), 40).unref()
      await assert.rejects(
        sendNodeHttpRequest(
          `http://127.0.0.1:${port}/abort`,
          { method: 'POST', headers: {}, body: Buffer.from('{}'), signal: ac.signal, keepAlive: true },
          agents,
          2_000,
        ),
        /shutdown abort/,
      )
    } finally {
      await cm.shutdown()
      server.close()
    }
  })

  it('retries once on ECONNRESET from a stale reused keep-alive socket', async () => {
    let reqCount = 0
    const server = http.createServer(async (req, res) => {
      reqCount++
      if (reqCount === 2) {
        // Simulate stale reused keep-alive socket reset mid-request.
        req.socket.destroy()
        return
      }
      for await (const _chunk of req) { /* drain */ }
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: true, reqCount }))
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const { port } = server.address() as { port: number }
    const cm = makeConnectionManager()

    try {
      const agents = cm.getNodeAgents()!
      const payload = Buffer.from('{"events":[1]}', 'utf8')
      const r1 = await sendNodeHttpRequest(`http://127.0.0.1:${port}/ingest`, { method: 'POST', headers: {}, body: payload, keepAlive: true }, agents, 2_000)
      assert.equal(r1.status, 200)
      assert.equal(((await r1.json()) as { reqCount: number }).reqCount, 1)

      const r2 = await sendNodeHttpRequest(`http://127.0.0.1:${port}/ingest`, { method: 'POST', headers: {}, body: payload, keepAlive: true }, agents, 2_000)
      assert.equal(r2.status, 200)
      assert.equal(((await r2.json()) as { reqCount: number }).reqCount, 3)
    } finally {
      await cm.shutdown()
      server.close()
    }
  })

  it('suppresses OpenTelemetry tracing during outbound SDK requests and detects proxy env cleanly', async () => {
    const exporter = new InMemorySpanExporter()
    const provider = new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] })
    const contextManager = new AsyncLocalStorageContextManager().enable()
    otelContext.setGlobalContextManager(contextManager)
    const origRequest = http.request
    let sawSuppressed = false
    http.request = function (this: unknown, ...args: unknown[]) {
      sawSuppressed = isTracingSuppressed(otelContext.active())
      return (origRequest as (...a: unknown[]) => http.ClientRequest).apply(this, args)
    } as typeof http.request

    const server = http.createServer(async (req, res) => {
      for await (const _chunk of req) { /* drain */ }
      res.writeHead(200)
      res.end('ok')
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const { port } = server.address() as { port: number }
    const cm = makeConnectionManager()
    const origHttpProxy = process.env.HTTP_PROXY
    const origNoProxy = process.env.NO_PROXY
    const origUseEnv = process.env.NODE_USE_ENV_PROXY

    try {
      const tracer = provider.getTracer('test')
      const span = tracer.startSpan('parent')
      await otelContext.with(trace.setSpan(otelContext.active(), span), async () => {
        const res = await sendNodeHttpRequest(
          `http://127.0.0.1:${port}/ingest`,
          { method: 'POST', headers: {}, body: Buffer.from('{}'), keepAlive: true },
          cm.getNodeAgents(),
          2_000,
        )
        assert.equal(res.status, 200)
      })
      span.end()
      assert.equal(sawSuppressed, true)
      assert.equal(exporter.getFinishedSpans().length, 1)

      delete process.env.NODE_USE_ENV_PROXY
      delete process.env.HTTP_PROXY
      delete process.env.NO_PROXY
      assert.equal(hasProxyForTarget('http://ingest.example.com/v1/spans'), false)
      process.env.HTTP_PROXY = 'http://127.0.0.1:8080'
      assert.equal(hasProxyForTarget('http://ingest.example.com/v1/spans'), true)
      process.env.NO_PROXY = 'example.com'
      assert.equal(hasProxyForTarget('http://ingest.example.com/v1/spans'), false)
    } finally {
      http.request = origRequest
      if (origHttpProxy === undefined) delete process.env.HTTP_PROXY; else process.env.HTTP_PROXY = origHttpProxy
      if (origNoProxy === undefined) delete process.env.NO_PROXY; else process.env.NO_PROXY = origNoProxy
      if (origUseEnv === undefined) delete process.env.NODE_USE_ENV_PROXY; else process.env.NODE_USE_ENV_PROXY = origUseEnv
      otelContext.disable()
      contextManager.disable()
      await cm.shutdown()
      await provider.shutdown()
      server.close()
    }
  })
})
