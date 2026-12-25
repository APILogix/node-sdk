import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { classifyError, isRetryableError, isPermanentError } from '../../src/core/retry-classifier.js'
import { SDKError } from '../../src/core/errors.js'

describe('Central Retry Classifier', () => {
  it('classifies network errors as retryable', () => {
    const netErr = new SDKError('Network timeout', 'NETWORK_ERROR', { reason: 'timeout' })
    const decision = classifyError(netErr)
    assert.equal(decision.retryable, true)
    assert.equal(decision.permanent, false)
    assert.equal(isRetryableError(netErr), true)
    assert.equal(isPermanentError(netErr), false)

    const nativeTypeErr = new TypeError('fetch failed: getaddrinfo ENOTFOUND api.pulse.io')
    assert.equal(isRetryableError(nativeTypeErr), true)
  })

  it('classifies transient HTTP status codes as retryable', () => {
    for (const status of [408, 425, 429, 500, 502, 503, 504]) {
      const err = new SDKError('HTTP error', 'HTTP_ERROR', { statusCode: status })
      assert.equal(isRetryableError(err), true, `HTTP ${status} must be retryable`)
      assert.equal(isPermanentError(err), false)
    }

    const rateLimitErr = new SDKError('Rate limited', 'HTTP_ERROR', { statusCode: 429, retryAfterMs: 3000 })
    const decision = classifyError(rateLimitErr)
    assert.equal(decision.retryable, true)
    assert.equal(decision.retryAfterMs, 3000)
  })

  it('classifies authentication and forbidden errors as permanent non-retryable failures', () => {
    for (const status of [401, 403]) {
      const err = new SDKError('Auth error', 'HTTP_ERROR', { statusCode: status })
      assert.equal(isRetryableError(err), false, `HTTP ${status} must not be retryable`)
      assert.equal(isPermanentError(err), true)
    }
  })

  it('classifies 400 bad request as permanent failure and 404 not found as slow-backoff retryable', () => {
    const badReq = new SDKError('Bad request', 'HTTP_ERROR', { statusCode: 400 })
    assert.equal(isRetryableError(badReq), false)
    assert.equal(isPermanentError(badReq), true)

    const notFound = new SDKError('Not found', 'HTTP_ERROR', { statusCode: 404 })
    const decision = classifyError(notFound)
    assert.equal(decision.retryable, true)
    assert.equal(decision.permanent, false)
    assert.equal(decision.slowBackoff, true)
  })

  it('classifies non-transient invalid JSON as slow-backoff retryable', () => {
    const jsonErr = new SDKError('Response was not valid JSON', 'INVALID_JSON')
    const decision = classifyError(jsonErr)
    assert.equal(decision.retryable, true)
    assert.equal(decision.permanent, false)
    assert.equal(decision.slowBackoff, true)
  })

  it('classifies remote config/init validation errors as slow-backoff retryable and option/key errors as permanent', () => {
    for (const code of ['INVALID_INIT_RESPONSE', 'INVALID_REMOTE_CONFIG']) {
      const err = new SDKError('Validation error', code as any)
      const decision = classifyError(err)
      assert.equal(decision.retryable, true)
      assert.equal(decision.permanent, false)
      assert.equal(decision.slowBackoff, true)
    }
    for (const code of ['INVALID_INIT_OPTIONS', 'INVALID_API_KEY', 'SDK_API_KEY_MISSING']) {
      const err = new SDKError('Validation error', code as any)
      assert.equal(isRetryableError(err), false)
      assert.equal(isPermanentError(err), true)
    }
  })
})
