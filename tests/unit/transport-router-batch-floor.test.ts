import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { clampRouteConfig, MIN_MAX_BATCH_BYTES } from '../../src/transport/transport-router.js'

describe('TransportRouter plan-quota maxBatchBytes clamping', () => {
  it('respects server-declared maxPayloadBytes <= MIN_MAX_BATCH_BYTES without spurious floor warnings', () => {
    for (const limit of [262_144, 524_288, 1_048_576]) {
      const resolved = clampRouteConfig('traces', 500, 5_000, limit)
      assert.equal(resolved.maxPayloadBytes, limit, `maxPayloadBytes must stay capped at ${limit}`)
      assert.equal(resolved.maxBatchBytes, Math.floor(limit * 0.9), `maxBatchBytes must scale to 90% of ${limit}`)
      assert.ok(resolved.maxBatchBytes < resolved.maxPayloadBytes)
      assert.equal(resolved.clampReasons.includes('maxBatchBytes_raised_to_floor'), false)
      assert.equal(resolved.clamped, false)
    }
  })

  it('keeps 4 MiB enterprise plans scaled cleanly at 90% with zero warnings', () => {
    const resolved = clampRouteConfig('requests', 500, 5_000, 4_194_304)
    assert.equal(resolved.maxPayloadBytes, 4_194_304)
    assert.equal(resolved.maxBatchBytes, Math.floor(4_194_304 * 0.9))
    assert.ok(resolved.maxBatchBytes >= MIN_MAX_BATCH_BYTES)
    assert.equal(resolved.clampReasons.includes('maxBatchBytes_raised_to_floor'), false)
    assert.equal(resolved.clamped, false)
  })

  it('handles tiny and invalid maxPayloadBytes safely without throwing or returning zero batch bytes', () => {
    const tiny = clampRouteConfig('events', 50, 2_000, 1)
    assert.equal(tiny.maxBatchBytes, 1)
    assert.equal(tiny.maxPayloadBytes, 1)

    const invalid = clampRouteConfig('events', 50, 2_000, 0)
    assert.equal(invalid.maxBatchBytes, MIN_MAX_BATCH_BYTES)
    assert.equal(invalid.clampReasons.includes('maxBatchBytes_raised_to_floor'), true)

    const nanVal = clampRouteConfig('events', 50, 2_000, Number.NaN)
    assert.equal(nanVal.maxBatchBytes, MIN_MAX_BATCH_BYTES)
    assert.equal(nanVal.clampReasons.includes('maxBatchBytes_raised_to_floor'), true)
  })
})
