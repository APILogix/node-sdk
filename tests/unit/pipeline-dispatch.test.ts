import assert from 'node:assert/strict'
import { it, afterEach } from 'node:test'
import { SecurityScrubber } from '../../src/processors/security-scrubber.js'
import { closePipelineWorker, dispatchPipeline, dispatchWire, pipelineStats, warmPipelineWorker } from '../../src/processors/pipeline-dispatch.js'
import { encodeWire, snapshotBytes } from '../../src/transport/wire-snapshot.js'
import { normalizeEvent } from '../../src/processors/normalizer.js'
import { packForQueue, prepareScrubbedBatch, receiveWorkerEvent, restoreEvent, snapshotEventForExit } from '../../src/transport/wire-snapshot.js'
import type { SDKEvent, EventMetadata } from '../../src/types/event.js'
import type { ConfigDiff } from '../../src/types/config.js'
import { TEST_REMOTE_CONFIG as config } from '../fixtures/remote-config.js'

const metadata = { projectId: 'worker-test', sdkVersion: 'test' } as EventMetadata
const request = {
  type: 'request', eventId: 'id', timestamp: 100, url: '/payment?password=private',
  method: 'post', headers: { authorization: 'private' }, body: { password: 'private' },
} as unknown as SDKEvent

afterEach(() => closePipelineWorker())

it('primes the worker without sending data or fixing the first batch to a stale privacy policy', async () => {
  const policy = SecurityScrubber.createIsolated(config.privacy)
  const fixed = Object.freeze({ ...metadata })
  const initial = pipelineStats()
  warmPipelineWorker(policy, fixed)
  warmPipelineWorker(policy, fixed)
  assert.deepEqual(pipelineStats(), initial)
  policy.handleConfigChange({} as ConfigDiff, { ...config, privacy: { ...config.privacy,
    scrubbing: { ...config.privacy.scrubbing, enabled: true, fields: ['city'] } } })
  const event = { ...request, body: { city: 'Jaipur' } } as SDKEvent
  const result = await dispatchPipeline({ event }, fixed, policy)
  assert.ok(result && !result.includes('Jaipur'))
  assert.equal(pipelineStats().completed, initial.completed + 1)
  assert.equal(pipelineStats().pending, 0)
})

it('retains independent UTF-8 records for batching, policy rotation and retry', async () => {
  const policy = SecurityScrubber.createIsolated(config.privacy)
  const events = Array.from({ length: 64 }, (_, i) => ({
    ...request, eventId: String(i), body: { city: 'जयपुर\n🚀'.repeat(180), password: 'private' },
  } as SDKEvent))
  const replies = await Promise.all(events.map(event => dispatchWire({ event }, metadata, policy)))
  const records = replies.map((reply, index) => {
    assert.ok(reply instanceof Uint8Array)
    assert.equal(reply.byteLength, reply.buffer.byteLength)
    const record = receiveWorkerEvent(events[index]!, policy, reply)
    assert.equal(snapshotBytes(record), reply.byteLength)
    return record
  })
  const prepared = prepareScrubbedBatch(records, policy, 'requests', {})
  assert.ok(prepared)
  const wire = encodeWire(prepared).toString('utf8')
  assert.equal(wire.includes('private'), false)
  const expected = events.map(event => JSON.parse(JSON.stringify(policy.scrub(normalizeEvent(event, metadata)))))
  assert.deepEqual(JSON.parse(wire).events, expected)
  assert.deepEqual(records.map(snapshotEventForExit), expected)
  policy.handleConfigChange({} as ConfigDiff, { ...config, privacy: { ...config.privacy,
    scrubbing: { ...config.privacy.scrubbing, enabled: true, fields: ['city'] } } })
  assert.equal(prepareScrubbedBatch(records, policy, 'requests', {}), undefined)
  assert.deepEqual(records.map(restoreEvent), expected)
})

it('settles every admitted worker result once across sustained bursts', async () => {
  const policy = SecurityScrubber.createIsolated(config.privacy)
  const start = pipelineStats()
  const jobs = []
  for (let i = 0; i < 960; i++) {
    const event = { ...request, eventId: String(i) } as SDKEvent
    jobs.push(dispatchPipeline({ event }, metadata, policy))
  }
  const results = await Promise.all(jobs)
  for (const [index, json] of results.entries()) {
    assert.ok(json)
    assert.equal(JSON.parse(json).eventId, String(index))
    assert.equal(json.includes('private'), false)
  }
  assert.equal(pipelineStats().completed - start.completed, jobs.length)
  assert.equal(pipelineStats().pending, 0)
})

it('preserves order, UTF-8, escaped delimiters and privacy across large worker replies', async () => {
  const policy = SecurityScrubber.createIsolated(config.privacy)
  const events = Array.from({ length: 64 }, (_, index) => ({
    ...request, eventId: String(index), body: { city: 'जयपुर\n🚀'.repeat(180), password: 'private' },
  } as SDKEvent))
  const results = await Promise.all(events.map(event => dispatchPipeline({ event }, metadata, policy)))
  let size = 0
  for (const [i, result] of results.entries()) {
    assert.ok(result)
    size += result.length
    assert.equal(result.includes('private'), false)
    assert.equal(result, JSON.stringify(policy.scrub(normalizeEvent(events[i]!, metadata))))
  }
  assert.ok(size >= 65536)
})

it('reuses stable settings and rotates privacy and metadata without leaking old labels', async () => {
  const policy = SecurityScrubber.createIsolated(config.privacy)
  const fixed = Object.freeze({ ...metadata })
  const event = { ...request, body: { city: 'Jaipur' } } as SDKEvent
  const first = await dispatchPipeline({ event, labels: { region: 'west' } }, fixed, policy)
  assert.ok(first)
  assert.equal(JSON.parse(first).resource.region, 'west')
  const second = await dispatchPipeline({ event }, fixed, policy)
  assert.ok(second)
  assert.equal(JSON.parse(second).body.city, 'Jaipur')
  assert.equal(JSON.parse(second).resource, undefined)
  const record = receiveWorkerEvent(event, policy, second)
  assert.equal(packForQueue(record), record)
  assert.equal('body' in record, false)
  assert.deepEqual(snapshotEventForExit(record), JSON.parse(second))
  assert.equal(prepareScrubbedBatch([record], policy, 'requests', {})?.parts[0], second)
  policy.handleConfigChange({} as ConfigDiff, { ...config, privacy: { ...config.privacy,
    scrubbing: { ...config.privacy.scrubbing, enabled: true, fields: ['city'] } } })
  assert.equal(prepareScrubbedBatch([record], policy, 'requests', {}), undefined)
  assert.deepEqual(restoreEvent(record), JSON.parse(second))
  const rotated = await dispatchPipeline({ event }, fixed, policy)
  assert.ok(rotated && !rotated.includes('Jaipur'))
  const next = await dispatchPipeline({ event }, Object.freeze({ ...fixed, projectId: 'second' }), policy)
  assert.ok(next)
  assert.equal(JSON.parse(next).metadata.projectId, 'second')
})

it('keeps oversized worker output available to the bounded transport serializer', () => {
  const policy = SecurityScrubber.createIsolated(config.privacy)
  const json = JSON.stringify({ type: 'request', eventId: 'id', body: 'x'.repeat(16384) })
  const event = receiveWorkerEvent(request, policy, json)
  assert.deepEqual(event, JSON.parse(json))
  assert.equal(prepareScrubbedBatch([event], policy, 'requests', {}), undefined)
})

it('matches local normalization, redaction and JSON across worker batches', async () => {
  const policy = SecurityScrubber.createIsolated(config.privacy)
  const values = await Promise.all(Array.from({ length: 99 }, (_, i) => {
    const event = { ...request, eventId: String(i) } as SDKEvent
    return dispatchPipeline({ event }, metadata, policy)
  }))
  values.forEach((value, i) => {
    assert.ok(value)
    const event = { ...request, eventId: String(i) } as SDKEvent
    const expected = { ...policy.scrub(normalizeEvent(event, metadata)), metadata }
    assert.deepEqual(JSON.parse(value), JSON.parse(JSON.stringify(expected)))
    assert.equal(value.includes('private'), false)
  })
  assert.equal(pipelineStats().pending, 0)
})

it('returns stale and cancelled work for local reprocessing', async () => {
  const policy = SecurityScrubber.createIsolated(config.privacy)
  const stale = dispatchPipeline({ event: request }, metadata, policy)
  policy.handleConfigChange({} as ConfigDiff, config)
  assert.equal(await stale, undefined)
  const pending = Array.from({ length: 1025 }, () => dispatchPipeline({ event: request }, metadata, policy))
  assert.equal(pending.at(-1), undefined)
  assert.equal(pipelineStats().pending, 1024)
  closePipelineWorker()
  assert.ok((await Promise.all(pending)).every(v => v === undefined))
  assert.equal(pipelineStats().pending, 0)
})

it('releases uncloneable inputs and continues using the worker', async () => {
  const policy = SecurityScrubber.createIsolated(config.privacy)
  const bad = { ...request, bad: () => {} }
  assert.equal(await dispatchPipeline({ event: bad }, metadata, policy), undefined)
  assert.ok(await dispatchPipeline({ event: request }, metadata, policy))
})

it('reserves bounded slots for owned spans and releases them on reset and completion', async () => {
  const policy = SecurityScrubber.createIsolated(config.privacy)
  const event = { type: 'span', name: 'test', eventId: 'owned', timestamp: 100 } as SDKEvent
  const submit = () => dispatchPipeline({ event }, metadata, policy, true)
  const jobs = Array.from({ length: 512 }, submit)
  for (let i = 0; i < 1024; i++) jobs.push(dispatchPipeline({ event: request }, metadata, policy))
  assert.equal(pipelineStats().pending, 1536)
  assert.equal(submit(), undefined)
  assert.equal(dispatchPipeline({ event: request }, metadata, policy, true), undefined)
  closePipelineWorker()
  assert.ok((await Promise.all(jobs)).every(v => v === undefined))
  assert.equal(pipelineStats().pending, 0)
  assert.ok(await submit())
  assert.equal(pipelineStats().pending, 0)
})

it('preserves uniform, omitted, and mixed labels in the same coalesced worker batch', async () => {
  const policy = SecurityScrubber.createIsolated(config.privacy)
  const shared = { region: 'ap-south-1' }
  const other = { region: 'us-east-1' }
  const uniform = await Promise.all([
    dispatchPipeline({ event: { ...request, eventId: 'u1' } as SDKEvent, labels: shared }, metadata, policy),
    dispatchPipeline({ event: { ...request, eventId: 'u2' } as SDKEvent, labels: shared }, metadata, policy),
  ])
  assert.deepEqual(uniform.map(r => JSON.parse(r!).resource), [shared, shared])

  const mixedLeadingUndefined = await Promise.all([
    dispatchPipeline({ event: { ...request, eventId: 'm0' } as SDKEvent }, metadata, policy),
    dispatchPipeline({ event: { ...request, eventId: 'm1' } as SDKEvent, labels: shared }, metadata, policy),
    dispatchPipeline({ event: { ...request, eventId: 'm2' } as SDKEvent, labels: other }, metadata, policy),
    dispatchPipeline({ event: { ...request, eventId: 'm3' } as SDKEvent }, metadata, policy),
  ])
  assert.deepEqual(mixedLeadingUndefined.map(r => JSON.parse(r!).resource), [undefined, shared, other, undefined])

  const mixedLeadingShared = await Promise.all([
    dispatchPipeline({ event: { ...request, eventId: 's0' } as SDKEvent, labels: shared }, metadata, policy),
    dispatchPipeline({ event: { ...request, eventId: 's1' } as SDKEvent, labels: shared }, metadata, policy),
    dispatchPipeline({ event: { ...request, eventId: 's2' } as SDKEvent }, metadata, policy),
  ])
  assert.deepEqual(mixedLeadingShared.map(r => JSON.parse(r!).resource), [shared, shared, undefined])
})
