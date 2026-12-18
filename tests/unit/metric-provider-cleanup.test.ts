import assert from 'node:assert/strict'
import { it } from 'node:test'
import { OtelMetricsManager } from '../../src/metrics/otel-adapter.js'

it('releases borrowed instruments without unregistering the owner and coalesces teardown', async () => {
  const identity = { service: 'orders', environment: 'test', release: '1' }
  const owner = new OtelMetricsManager()
  const borrower = new OtelMetricsManager()
  try {
    owner.init(identity)
    borrower.init(identity)
    assert.ok(owner.isInitialized() && borrower.isInitialized())
    borrower.incrementCounter('checkouts', 1)
    await borrower.shutdown()
    assert.equal(borrower.isInitialized(), false)
    assert.ok(owner.isInitialized())
    const first = owner.shutdown()
    assert.equal(owner.shutdown(), first)
    await Promise.all([first, owner.flush()])
    assert.equal(owner.isInitialized(), false)
    borrower.init(identity)
    assert.ok(borrower.isInitialized())
    assert.ok(borrower.getStats().readerStats)
  } finally {
    await borrower.shutdown()
    await owner.shutdown()
  }
})
