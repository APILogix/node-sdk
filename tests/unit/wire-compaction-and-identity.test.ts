import assert from 'node:assert/strict'
import { it } from 'node:test'
import { resolveResourceContext } from '../../src/utils/resource-context.js'
import { normalizeRemoteConfig } from '../../src/core/config-validator.js'
import { normalizeEvent } from '../../src/processors/normalizer.js'
import { compactEventForWire } from '../../src/transport/wire-snapshot.js'
import { LynkTraceMetricReader } from '../../src/metrics/pulse-metric-reader.js'
import { TEST_REMOTE_CONFIG } from '../fixtures/remote-config.js'
import type { EventMetadata, SDKEvent } from '../../src/types/event.js'

const baseMetadata: EventMetadata = Object.freeze({
  sdkName: '@lynktrace/node',
  sdkVersion: '3.3.4',
  applicationName: 'orders-pkg',
  applicationVersion: '1.2.3',
  projectId: 'a3fbf808-505d-41f1-a16a-65d95f63dc75',
  environment: 'production',
  release: '1.2.3',
  serverName: 'api-01',
  serviceName: 'orders-pkg',
  serviceVersion: '1.2.3',
})

it('resolveResourceContext defaults service.name to package.json name, never projectId UUID', () => {
  const withoutService = { ...TEST_REMOTE_CONFIG.sdk, service: undefined, projectId: 'a3fbf808-505d-41f1-a16a-65d95f63dc75', release: '1.2.3', environment: 'production' }
  const res = resolveResourceContext(
    { 'telemetry.sdk.name': '@lynktrace/node', 'telemetry.sdk.version': '3.3.4', 'telemetry.sdk.language': 'nodejs' },
    {},
    withoutService,
    { name: 'orders-pkg', version: '1.2.3' },
  )
  assert.equal(res['service.name'], 'orders-pkg')
  assert.equal(res['application.name'], undefined)
  assert.equal(res['application.version'], undefined)

  const withUuidService = resolveResourceContext(
    { 'telemetry.sdk.name': '@lynktrace/node', 'telemetry.sdk.version': '3.3.4', 'telemetry.sdk.language': 'nodejs' },
    {},
    { ...withoutService, service: withoutService.projectId },
    { name: 'orders-pkg', version: '2.0.0' },
  )
  assert.equal(withUuidService['service.name'], 'orders-pkg')
  assert.equal(withUuidService['application.version'], '2.0.0')

  const fallbackUnknown = resolveResourceContext(
    { 'telemetry.sdk.name': '@lynktrace/node', 'telemetry.sdk.version': '3.3.4', 'telemetry.sdk.language': 'nodejs' },
    {},
    withoutService,
  )
  assert.equal(fallbackUnknown['service.name'], 'unknown_service')
  assert.notEqual(fallbackUnknown['service.name'], withoutService.projectId)
})

it('normalizeRemoteConfig does not synthesize projectId into sdk.service', () => {
  const { service: _omitted, ...sdkWithoutService } = TEST_REMOTE_CONFIG.sdk
  const normalized = normalizeRemoteConfig({ ...TEST_REMOTE_CONFIG, sdk: sdkWithoutService })
  assert.equal(normalized.sdk.service, undefined)
})

it('compactEventForWire strips duplicate metadata and resource without mutating input', () => {
  const envelopeResource = {
    'service.name': 'orders-pkg',
    'service.version': '1.2.3',
    'deployment.environment.name': 'production',
    'host.name': 'api-01',
    'telemetry.sdk.name': '@lynktrace/node',
    'telemetry.sdk.version': '3.3.4',
  }
  const event = {
    type: 'span',
    eventId: 'e1',
    metadata: baseMetadata,
    resource: { ...envelopeResource },
  } as unknown as Record<string, unknown>

  const compact = compactEventForWire(event, envelopeResource, baseMetadata)
  assert.equal('metadata' in compact, false)
  assert.equal('resource' in compact, false)
  assert.equal('metadata' in event, true, 'source event must not be mutated')
  assert.equal('resource' in event, true, 'source event must not be mutated')

  const foreignResource = { ...envelopeResource, 'service.name': 'custom-provider' }
  const withForeign = compactEventForWire({ ...event, resource: foreignResource }, envelopeResource, baseMetadata)
  assert.equal('metadata' in withForeign, false)
  assert.deepEqual(withForeign['resource'], foreignResource)

  const cronOverride = {
    type: 'cron_checkin',
    eventId: 'c1',
    environment: 'staging',
    metadata: { ...baseMetadata, environment: 'staging' },
  } as unknown as Record<string, unknown>
  const compactCron = compactEventForWire(cronOverride, envelopeResource, baseMetadata)
  assert.equal('metadata' in compactCron, true, 'overridden metadata differs from canonicalMetadata')

  const emptyEnv = compactEventForWire(event, {}, baseMetadata)
  assert.equal(emptyEnv, event)
})

it('normalizeEvent preserves shared empty arrays without false [circular] while catching real cycles', () => {
  const empty = Object.freeze([])
  const traceEvent = {
    type: 'trace',
    eventId: 't1',
    traceId: 'a'.repeat(32),
    spanCount: 2,
    totalDuration: 10,
    rootSpan: {
      spanId: 's1',
      traceId: 'a'.repeat(32),
      name: 'root',
      kind: 'server',
      startTime: 1000,
      endTime: 1010,
      duration: 10,
      status: 'ok',
      attributes: {},
      events: empty,
      links: empty,
      children: [
        {
          spanId: 's2',
          traceId: 'a'.repeat(32),
          name: 'child',
          kind: 'client',
          startTime: 1001,
          endTime: 1005,
          duration: 4,
          status: 'ok',
          attributes: {},
          events: empty,
          links: empty,
          children: [],
        },
      ],
    },
  } as unknown as SDKEvent

  const normalized = normalizeEvent(traceEvent, baseMetadata) as unknown as {
    rootSpan: { events: unknown[]; links: unknown[]; children: Array<{ events: unknown[]; links: unknown[] }> }
  }
  assert.deepEqual(normalized.rootSpan.events, [])
  assert.deepEqual(normalized.rootSpan.links, [])
  assert.deepEqual(normalized.rootSpan.children[0]!.events, [])
  assert.deepEqual(normalized.rootSpan.children[0]!.links, [])

  const cyclic: Record<string, unknown> = { label: 'node' }
  cyclic['self'] = cyclic
  const errEvent = normalizeEvent({
    type: 'error',
    eventId: 'err1',
    message: 'boom',
    name: 'Error',
    stack: [],
    fingerprint: 'fp',
    timestamp: 1000,
    severity: 'error',
    context: { cyclic },
  } as unknown as SDKEvent, baseMetadata) as unknown as { context: { cyclic: { self: unknown } } }
  assert.equal(errEvent.context.cyclic.self, '[circular]')
})

it('normalizeEvent keeps >100 exponential histogram buckets intact without truncating general arrays', () => {
  const positiveCounts = Array.from({ length: 160 }, (_, i) => i % 3)
  const metric = normalizeEvent({
    type: 'metric',
    eventId: 'm1',
    metricName: 'runtime.gc.pause',
    metricType: 'histogram',
    value: 1.5,
    timestamp: 1000,
    buckets: { scale: 8, offset: 10, zeroCount: 0, positiveCounts, negativeCounts: [] },
  } as unknown as SDKEvent, baseMetadata) as unknown as { buckets: { positiveCounts: number[] } }

  assert.equal(metric.buckets.positiveCounts.length, 160)
  assert.equal(metric.buckets.positiveCounts.every(v => typeof v === 'number'), true)

  const log = normalizeEvent({
    type: 'log',
    eventId: 'l1',
    level: 'info',
    message: 'big array',
    timestamp: 1000,
    args: [{ items: Array.from({ length: 120 }, (_, i) => `item-${i}`) }],
  } as unknown as SDKEvent, baseMetadata) as unknown as { args: Array<{ items: unknown[] }> }
  assert.equal(log.args[0]!.items.length, 101)
  assert.equal(log.args[0]!.items[100], '[...20 more items]')
})

it('LynkTraceMetricReader omitResource drops redundant per-metric resource object', () => {
  const reader = new LynkTraceMetricReader({ omitResource: true }) as unknown as {
    dataPointToEvent: (point: Record<string, unknown>) => Record<string, unknown>
  }
  const ev = reader.dataPointToEvent({
    name: 'http.requests',
    metricType: 'counter',
    labels: {},
    timestamp: 1000,
    count: 1,
    sum: 1,
    min: 1,
    max: 1,
    avg: 1,
  })
  assert.equal('resource' in ev, false)
})
