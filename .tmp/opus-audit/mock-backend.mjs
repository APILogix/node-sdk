// Mock LynkTrace control plane + ingest backend used by the Opus audit harness.
// Records every request so scenarios can assert what actually reached the backend.
import http from 'node:http'
import { gunzipSync } from 'node:zlib'
import { TEST_REMOTE_CONFIG } from '../../tests/fixtures/remote-config.mjs'

const ROUTE_PATHS = {
  errors: '/ingest/errors', events: '/ingest/events', traces: '/ingest/traces',
  spans: '/ingest/spans', requests: '/ingest/requests', metrics: '/ingest/metrics',
  logs: '/ingest/logs', profiles: '/ingest/profiles', crons: '/ingest/crons',
}

function deepMerge(base, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return patch ?? base
  const out = { ...(base ?? {}) }
  for (const [k, v] of Object.entries(patch)) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v) ? deepMerge(base?.[k], v) : v
  }
  return out
}

export async function startMockBackend() {
  const state = {
    received: [],          // decoded ingest batches: { route, events, at }
    initCalls: 0,
    configCalls: 0,
    options: {},
    hangingSockets: new Set(),
  }

  const server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', c => chunks.push(c))
    req.on('end', () => {
      const raw = Buffer.concat(chunks)
      const url = req.url ?? ''
      const opts = state.options

      if (url.startsWith('/v1/init')) {
        const n = state.initCalls++
        const plan = opts.initPlan ?? ['ok']
        const mode = plan[Math.min(n, plan.length - 1)]
        const respond = () => {
          if (mode === 'html502') {
            res.writeHead(502, { 'Content-Type': 'text/html' })
            res.end('<html><body><h1>502 Bad Gateway</h1>nginx</body></html>')
            return
          }
          if (mode === 'json503') {
            res.writeHead(503, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ error: 'unavailable' }))
            return
          }
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify(buildInitResponse()))
        }
        if (opts.initDelayMs) setTimeout(respond, opts.initDelayMs)
        else respond()
        return
      }

      if (url.startsWith('/v1/sdk-config')) {
        state.configCalls++
        res.writeHead(304)
        res.end()
        return
      }

      if (url.startsWith('/ingest/')) {
        const route = url.slice('/ingest/'.length).split('?')[0]
        let body = null
        try {
          const text = req.headers['content-encoding'] === 'gzip' ? gunzipSync(raw).toString('utf8') : raw.toString('utf8')
          body = JSON.parse(text)
        } catch { /* ignore */ }
        let mode = opts.routeModes?.[route] ?? 'ok'
        if (opts.failFirst?.[route] > 0) {
          state.failCounts = state.failCounts ?? {}
          state.failCounts[route] = (state.failCounts[route] ?? 0) + 1
          if (state.failCounts[route] <= opts.failFirst[route]) mode = opts.failFirstMode ?? '503'
        }
        if (mode === 'hang') {
          // Accept the bytes, never answer (simulates a blackholed / overloaded backend).
          state.hangingSockets.add(res)
          return
        }
        state.received.push({ route, events: Array.isArray(body?.events) ? body.events : [], at: Date.now() })
        if (mode === '429') {
          res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '30' })
          res.end('{}')
          return
        }
        if (mode === '503') {
          res.writeHead(503, { 'Content-Type': 'application/json' })
          res.end('{}')
          return
        }
        res.writeHead(202, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ status: 202 }))
        return
      }

      res.writeHead(404)
      res.end()
    })
  })

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  const origin = `http://127.0.0.1:${port}`

  function buildInitResponse() {
    const opts = state.options
    const routes = Object.fromEntries(Object.entries(TEST_REMOTE_CONFIG.transport.routes).map(([name, route]) => [
      name,
      {
        ...route,
        url: `${origin}${ROUTE_PATHS[name]}`,
        batchSize: name === 'crons' ? 1 : 50,
        flushIntervalMs: name === 'crons' ? 0 : 200,
        timeoutMs: opts.routeTimeoutMs ?? 2_000,
      },
    ]))
    const base = {
      ...TEST_REMOTE_CONFIG,
      features: { ...TEST_REMOTE_CONFIG.features, errors: true },
      sampling: {
        ...TEST_REMOTE_CONFIG.sampling,
        traces: 1, requests: 1, spans: 1, errors: 1, messages: 1,
        profiles: 0, metrics: 1, logs: 1, events: 1, crons: 1,
      },
      transport: { ...TEST_REMOTE_CONFIG.transport, routes },
      meta: { generatedAt: new Date().toISOString(), generatedBy: 'opus-audit' },
    }
    const config = deepMerge(base, opts.configPatch ?? {})
    return {
      success: true,
      projectId: config.sdk.projectId,
      environment: config.sdk.environment,
      release: config.sdk.release,
      config,
    }
  }

  return {
    origin,
    configure(options) {
      state.options = options ?? {}
      state.received = []
      state.initCalls = 0
      state.configCalls = 0
      state.failCounts = {}
      for (const res of state.hangingSockets) { try { res.destroy() } catch {} }
      state.hangingSockets.clear()
    },
    get received() { return state.received },
    get initCalls() { return state.initCalls },
    get configCalls() { return state.configCalls },
    events(route) {
      return state.received.filter(b => !route || b.route === route).flatMap(b => b.events)
    },
    close() {
      for (const res of state.hangingSockets) { try { res.destroy() } catch {} }
      server.closeAllConnections?.()
      return new Promise(resolve => server.close(() => resolve()))
    },
  }
}
