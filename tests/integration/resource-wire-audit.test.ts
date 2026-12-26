/**
 * AUDIT (Phase 1.6 / Phase 3) — Does the detected resource reach the wire?
 *
 * Sets AWS_REGION + Kubernetes env BEFORE init, drives every telemetry type
 * through a mock backend, and inspects the actual gzip-decoded payloads.
 *
 * The `R-1` test asserts the DESIRED behavior (cloud.region on the wire) and
 * is expected to FAIL until the gap is fixed — it is the executable proof of
 * the finding. It is skipped by default so the suite stays green; run with
 * LYNKTRACE_AUDIT_EXPECT_FAILURES=1 to see it fail.
 */

import { after, before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { gunzipSync } from 'node:zlib'

import { init } from '../../src/core/init.js'
import { shutdown } from '../../src/core/lifecycle.js'
import { captureMessage } from '../../src/capture/captureMessage.js'
import { captureException } from '../../src/capture/captureException.js'
import { captureMetric } from '../../src/capture/captureMetric.js'
import { startSpan } from '../../src/tracing/tracer.js'
import { TEST_REMOTE_CONFIG as BAKED_IN_REMOTE_CONFIG } from '../fixtures/remote-config.js'

interface CapturedRequest { path: string; body: unknown }

const captured: CapturedRequest[] = []
let server: http.Server
let baseUrl: string

const ROUTE_PATHS: Record<string, string> = {
  errors: '/api/v1/errors', events: '/api/v1/events', traces: '/api/v1/traces',
  spans: '/api/v1/spans', requests: '/api/v1/requests', metrics: '/api/v1/metrics',
  logs: '/api/v1/logs', profiles: '/api/v1/profiles', crons: '/api/v1/checkins',
}

function configResponse(): string {
  const routes = Object.fromEntries(
    Object.entries(BAKED_IN_REMOTE_CONFIG.transport.routes).map(([name, route]) => [
      name,
      { ...route, url: `${baseUrl}${ROUTE_PATHS[name]}`, batchSize: 50, flushIntervalMs: 250, timeoutMs: 2_000 },
    ]),
  )
  const snapshot = {
    ...BAKED_IN_REMOTE_CONFIG,
    sdk: { projectId: 'proj-audit', service: 'resource-wire-audit', environment: 'test', release: '1.0.0' },
    features: { ...BAKED_IN_REMOTE_CONFIG.features, tracing: true, requestCapture: true, errors: true, metrics: true },
    sampling: { ...BAKED_IN_REMOTE_CONFIG.sampling, traces: 1, requests: 1, errors: 1, metrics: 1, messages: 1, events: 1, logs: 1, spans: 1 },
    killswitches: { ...BAKED_IN_REMOTE_CONFIG.killswitches, disableTransport: false },
    transport: { ...BAKED_IN_REMOTE_CONFIG.transport, routes },
    meta: { generatedAt: new Date().toISOString(), generatedBy: 'resource-wire-audit' },
  }
  return JSON.stringify({ success: true, projectId: 'proj-audit', environment: 'test', release: '1.0.0', config: snapshot })
}

before(async () => {
  process.env.AWS_REGION = 'ap-south-1'
  process.env.KUBERNETES_SERVICE_HOST = '10.0.0.1'
  process.env.KUBERNETES_POD_NAME = 'audit-pod'
  process.env.KUBERNETES_NAMESPACE = 'audit-ns'

  server = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', c => chunks.push(Buffer.from(c)))
    req.on('end', () => {
      const raw = Buffer.concat(chunks)
      const decoded = req.headers['content-encoding'] === 'gzip' ? gunzipSync(raw).toString('utf8') : raw.toString('utf8')
      try { captured.push({ path: req.url ?? '', body: decoded ? JSON.parse(decoded) : null }) }
      catch { captured.push({ path: req.url ?? '', body: decoded }) }

      if (req.url === '/v1/init' || req.url?.includes('init') || req.url?.includes('sdk-config')) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(configResponse())
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true }))
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  process.env.SDK_BASE_URL = baseUrl
})

after(async () => {
  delete process.env.SDK_BASE_URL
  delete process.env.AWS_REGION
  delete process.env.KUBERNETES_SERVICE_HOST
  delete process.env.KUBERNETES_POD_NAME
  delete process.env.KUBERNETES_NAMESPACE
  await new Promise<void>(resolve => server.close(() => resolve()))
})

function allEvents(): Array<Record<string, unknown>> {
  const events: Array<Record<string, unknown>> = []
  for (const req of captured) {
    if (!req.path.startsWith('/api/')) continue
    const body = req.body as { events?: unknown } | null
    if (body && Array.isArray(body.events)) {
      for (const e of body.events) events.push(e as Record<string, unknown>)
    }
  }
  return events
}

describe('resource-wire audit', () => {
  it('drives all telemetry types through the mock backend and captures payloads', async () => {
    await init({ apiKey: 'resource-wire-audit-key', debug: false, initTimeoutMs: 15_000 })

    // Early-signal race probe: capture immediately after init resolves.
    captureMessage('early-signal-probe', 'info')

    const span = startSpan('audit-wire-span')
    span.setAttribute('audit', true)
    span.end()
    captureException(new Error('audit-wire-error'))
    captureMetric('audit.wire.counter', 1, 'counter')

    await new Promise(resolve => setTimeout(resolve, 200))
    const result = await shutdown(5_000)
    assert.equal(result.timedOut, false)

    const events = allEvents()
    if (process.env.LYNKTRACE_AUDIT_DUMP) console.error('WIRE EVENTS:', JSON.stringify(events, null, 2))
    assert.ok(events.length >= 3, `expected >=3 events on the wire, got ${events.length}`)

    // Early-signal probe must preserve canonical identity via per-event metadata or compacted batch resource.
    const earlyBatch = captured.find(r =>
      r.path.startsWith('/api/') &&
      Array.isArray((r.body as Record<string, unknown>)?.['events']) &&
      ((r.body as Record<string, unknown>)['events'] as Array<Record<string, unknown>>).some(
        e => e['type'] === 'message' && JSON.stringify(e).includes('early-signal-probe'),
      ),
    )
    assert.ok(earlyBatch, 'early-signal message must reach the wire')
    const earlyBody = earlyBatch!.body as Record<string, unknown>
    const earlyResource = earlyBody['resource'] as Record<string, unknown>
    const early = (earlyBody['events'] as Array<Record<string, unknown>>).find(
      e => e['type'] === 'message' && JSON.stringify(e).includes('early-signal-probe'),
    )!
    const earlyMeta = early['metadata'] as Record<string, unknown> | undefined
    if (earlyMeta) {
      assert.equal(earlyMeta['projectId'], 'proj-audit')
      assert.equal(earlyMeta['environment'], 'test')
    } else {
      assert.equal(earlyResource['deployment.environment.name'], 'test')
      assert.equal(earlyResource['telemetry.sdk.name'], '@lynktrace/node')
    }

    // Envelope shape: { events, route, timestamp, resource } — carries resource block (P0-1).
    const eventBatches = captured.filter(r => r.path.startsWith('/api/'))
    for (const batch of eventBatches) {
      const body = batch.body as Record<string, unknown>
      assert.ok(Array.isArray(body['events']), 'envelope must carry events array')
      const res = body['resource'] as Record<string, unknown> | undefined
      assert.ok(res, 'current envelope MUST carry a resource-level block')
      assert.equal(res!['telemetry.sdk.name'], '@lynktrace/node')
    }

    // Per-event metadata is compacted when covered by the envelope resource; if present it must match.
    for (const e of events) {
      const meta = e['metadata'] as Record<string, unknown> | undefined
      if (meta) {
        assert.equal(meta['sdkName'], '@lynktrace/node')
      }
    }
  })

  it('AUDIT GAP R-1: detected cloud.region / k8s.* never appear in any outgoing payload', async () => {
    // Re-run a capture cycle (previous test shut the SDK down).
    await init({ apiKey: 'resource-wire-audit-key-2', debug: false, initTimeoutMs: 15_000 })
    const span = startSpan('audit-region-span')
    span.end()
    captureMessage('region-probe', 'warning')
    await new Promise(resolve => setTimeout(resolve, 200))
    await shutdown(5_000)

    const wireJson = JSON.stringify(captured.filter(r => r.path.startsWith('/api/')))
    // RESOLVED: cloud.region and k8s.pod.name reach the wire (P0-1 & P1-8)
    assert.ok(wireJson.includes('ap-south-1'), 'cloud.region (AWS_REGION=ap-south-1) must reach the wire')
    assert.ok(wireJson.includes('audit-pod'), 'k8s.pod.name must reach the wire')
    assert.ok(wireJson.includes('cloud.region'), 'cloud.region attribute key must reach the wire')
  })
})