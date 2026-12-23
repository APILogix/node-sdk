import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import {
  _setEntropyFillerForTesting,
  fillEntropyWithFallback,
  generateId,
  isValidUUIDv7,
  extractTimestampFromUUIDv7,
} from '../../src/utils/uuid.js'

describe('Item C (#18): UUIDv7 comprehensive edge cases', () => {
  afterEach(() => {
    _setEntropyFillerForTesting(null)
  })

  it('preserves strict monotonicity and zero duplicates across 1,000,000 IDs within a single frozen millisecond (counter overflow)', () => {
    const origNow = Date.now
    const FROZEN = 1_735_000_000_000
    Date.now = () => FROZEN
    try {
      const total = 1_000_000
      const seen = new Set<string>()
      let prev = ''
      for (let i = 0; i < total; i++) {
        const id = generateId()
        assert.equal(id.length, 36)
        assert.equal(id[14], '7')
        const variant = id[19]
        assert.ok(variant === '8' || variant === '9' || variant === 'a' || variant === 'b', `invalid variant nibble: ${variant}`)
        if (prev) {
          assert.ok(id > prev, `monotonicity broken at ${i}: ${prev} >= ${id}`)
        }
        assert.equal(seen.has(id), false, `duplicate UUIDv7 at ${i}: ${id}`)
        seen.add(id)
        prev = id
      }
      assert.equal(seen.size, total)
      const endTs = extractTimestampFromUUIDv7(prev)
      assert.ok(endTs !== null && endTs > FROZEN, 'virtual clock must advance past frozen ms on 12-bit counter overflow')
    } finally {
      Date.now = origNow
    }
  })

  it('keeps IDs monotonic across severe clock rollback and counter rollover during rollback', () => {
    const origNow = Date.now
    let fakeMs = 1_800_000_000_000
    Date.now = () => fakeMs
    try {
      const first = generateId()
      assert.equal(extractTimestampFromUUIDv7(first), fakeMs)

      // Roll clock backward by 1 hour and generate >4096 IDs to force rollover
      fakeMs -= 3_600_000
      let prev = first
      const seen = new Set<string>([first])
      for (let i = 0; i < 10_000; i++) {
        const id = generateId()
        assert.ok(id > prev, `rollback monotonicity broken at ${i}: ${prev} >= ${id}`)
        assert.equal(seen.has(id), false, `duplicate during rollback at ${i}: ${id}`)
        seen.add(id)
        prev = id
      }

      // Corrupted clock (NaN / negative) must never emit malformed UUIDs
      fakeMs = Number.NaN
      const nanId = generateId()
      assert.equal(isValidUUIDv7(nanId), true)
      assert.ok(nanId > prev)

      fakeMs = -1000
      const negId = generateId()
      assert.equal(isValidUUIDv7(negId), true)
      assert.ok(negId > nanId)
    } finally {
      Date.now = origNow
    }
  })

  it('falls back from node randomFillSync to Web Crypto and then fail-open Math.random without crashing', () => {
    const buf = new Uint8Array(32)
    const src1 = fillEntropyWithFallback(
      buf,
      () => { throw new Error('primary CSPRNG unavailable') },
      (b) => { b.fill(0x5a) },
    )
    assert.equal(src1, 'web-crypto')
    assert.ok(buf.every(v => v === 0x5a))

    const buf2 = new Uint8Array(32)
    const src2 = fillEntropyWithFallback(
      buf2,
      () => { throw new Error('primary CSPRNG unavailable') },
      () => { throw new Error('web crypto unavailable') },
    )
    assert.equal(src2, 'math-random')
    assert.ok(buf2.some(v => v !== 0), 'fallback must populate entropy buffer')

    // End-to-end through generateId() using the fallback function
    _setEntropyFillerForTesting((target) => {
      fillEntropyWithFallback(
        target,
        () => { throw new Error('forced failure') },
        () => { throw new Error('forced web crypto failure') },
      )
    })
    const ids = Array.from({ length: 1_000 }, () => generateId())
    assert.equal(new Set(ids).size, 1_000)
    for (const id of ids) {
      assert.equal(isValidUUIDv7(id), true)
      assert.equal(id.length, 36)
      assert.equal(id[8], '-')
      assert.equal(id[13], '-')
      assert.equal(id[18], '-')
      assert.equal(id[23], '-')
      assert.equal(id[14], '7')
      assert.ok('89ab'.includes(id[19]!))
    }
  })
})
