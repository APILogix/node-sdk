import { it } from 'node:test'
import assert from 'node:assert/strict'
import { activateSDK } from '../../src/core/init.js'
import { shutdown } from '../../src/core/lifecycle.js'
import { RemoteConfigClient } from '../../src/core/remote-config-client.js'
import { TransportRouter } from '../../src/transport/transport-router.js'
import { FeatureController } from '../../src/core/feature-controller.js'
import { TEST_REMOTE_CONFIG } from '../fixtures/remote-config.js'

it('stops registering features when activation is cancelled during transport setup', async t => {
  const apiKey = 'test-api-key-1234567890abcdef'
  let expired = false
  const initialize = TransportRouter.initialize.bind(TransportRouter)
  t.mock.method(TransportRouter, 'initialize', async (...args: Parameters<typeof initialize>) => {
    const router = await initialize(...args)
    expired = true
    return router
  })
  const register = t.mock.method(FeatureController.prototype, 'register')
  const { projectId, environment, release } = TEST_REMOTE_CONFIG.sdk
  try {
    const result = await activateSDK(new RemoteConfigClient({ apiKey, baseUrl: 'http://localhost:8000' }), {
      success: true, projectId, environment, release, config: TEST_REMOTE_CONFIG,
    }, { apiKey, offlineQueue: false, handleSignals: false }, 'manual', () => expired)
    assert.ok(expired)
    assert.equal(result, undefined)
    assert.equal(register.mock.callCount(), 0)
  } finally {
    await shutdown(2000)
  }
})
