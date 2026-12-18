import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { SecurityScrubber } from '../../src/processors/security-scrubber.js'
import { DEFAULT_PRIVACY } from '../../src/constants/defaults.js'

describe('P1-5: Scrubber false positives prevention', () => {
  it('does NOT redact error.code or standard error code fields (ENOENT, ECONNRESET)', () => {
    SecurityScrubber.reset()
    const scrubber = SecurityScrubber.initialize(DEFAULT_PRIVACY)

    const event = {
      type: 'error',
      'error.code': 'ENOENT',
      error: {
        name: 'SystemError',
        message: 'File not found',
        code: 'ENOENT',
      },
      context: {
        code: 'ECONNRESET',
        errorCode: 'ETIMEDOUT',
        error_code: 'EADDRINUSE',
        password: 'my-secret-password', // real secret
      },
    }

    const scrubbed = scrubber.scrub(event as any)

    // error codes must be preserved
    assert.equal((scrubbed as any)['error.code'], 'ENOENT')
    assert.equal((scrubbed as any).error.code, 'ENOENT')
    assert.equal((scrubbed as any).context.code, 'ECONNRESET')
    assert.equal((scrubbed as any).context.errorCode, 'ETIMEDOUT')
    assert.equal((scrubbed as any).context.error_code, 'EADDRINUSE')

    // real secret must still be redacted
    assert.equal((scrubbed as any).context.password, '[Redacted]')
  })

  it('preserves infrastructure and loopback IPs when maskIPs is false', () => {
    SecurityScrubber.reset()
    const scrubber = SecurityScrubber.initialize({
      ...DEFAULT_PRIVACY,
      piiDetection: {
        ...DEFAULT_PRIVACY.piiDetection,
        maskIPs: false,
      },
    })

    const event = {
      type: 'message',
      message: 'Connected to database on 127.0.0.1:5432 and DNS 8.8.8.8 with loopback ::1',
      context: {
        host: '127.0.0.1',
        dns: '8.8.8.8',
      },
    }

    const scrubbed = scrubber.scrub(event as any)

    assert.ok(scrubbed.message.includes('127.0.0.1'))
    assert.ok(scrubbed.message.includes('8.8.8.8'))
    assert.equal((scrubbed as any).context.host, '127.0.0.1')
    assert.equal((scrubbed as any).context.dns, '8.8.8.8')
  })

  it('masks IP addresses when maskIPs is explicitly enabled in config', () => {
    SecurityScrubber.reset()
    const scrubber = SecurityScrubber.initialize({
      ...DEFAULT_PRIVACY,
      piiDetection: {
        ...DEFAULT_PRIVACY.piiDetection,
        maskIPs: true,
      },
    })

    const event = {
      type: 'message',
      message: 'Client connected from 198.51.100.42',
    }

    const scrubbed = scrubber.scrub(event as any)
    assert.ok(!scrubbed.message.includes('198.51.100.42'))
    assert.ok(scrubbed.message.includes('[ip]'))
  })
})
