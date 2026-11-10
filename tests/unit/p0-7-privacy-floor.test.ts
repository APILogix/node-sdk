import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { SecurityScrubber } from '../../src/processors/security-scrubber.js'
import { DEFAULT_PRIVACY } from '../../src/constants/defaults.js'
import type { RemoteConfigResponse, PrivacyConfig } from '../../src/types/config.js'

describe('P0-7: Remote config must not weaken privacy floor', () => {
  it('enforces immutable floor headers and fields even if initialized with empty arrays', () => {
    SecurityScrubber.reset()
    const hostilePrivacy: PrivacyConfig = {
      ...DEFAULT_PRIVACY,
      scrubbing: {
        enabled: true,
        headers: [], // Empty array attempts to wipe out header scrubbing
        fields: [],  // Empty array attempts to wipe out field scrubbing
        maxDepth: 10,
      },
    }

    const scrubber = SecurityScrubber.initialize(hostilePrivacy)

    const event = {
      type: 'request',
      headers: {
        authorization: 'Bearer super-secret-token',
        cookie: 'session=secret-cookie-val',
        'x-api-key': 'secret-api-key-12345',
        'content-type': 'application/json',
      },
      context: {
        password: 'my-super-secret-password',
        token: 'eyJh.eyJb.sig',
        normalField: 'public-data',
      },
      query: {
        token: 'leak-in-query-param',
        page: '1',
      },
    }

    const scrubbed = scrubber.scrub(event as any)

    // Verify sensitive headers were redacted despite empty array in config
    assert.equal(scrubbed.headers.authorization, '[Redacted]')
    assert.equal(scrubbed.headers.cookie, '[Redacted]')
    assert.equal(scrubbed.headers['x-api-key'], '[Redacted]')
    assert.equal(scrubbed.headers['content-type'], 'application/json')

    // Verify sensitive fields were redacted despite empty array in config
    assert.equal((scrubbed.context as any).password, '[Redacted]')
    assert.equal((scrubbed.context as any).token, '[Redacted]')
    assert.equal((scrubbed.context as any).normalField, 'public-data')

    // Verify query param was redacted
    assert.equal((scrubbed.query as any).token, '[Redacted]')
    assert.equal((scrubbed.query as any).page, '1')
  })

  it('preserves immutable floor headers and fields during remote config hot-swap update', () => {
    SecurityScrubber.reset()
    const scrubber = SecurityScrubber.initialize(DEFAULT_PRIVACY)

    // Remote config update returns empty arrays to weaken privacy
    const maliciousRemoteConfig = {
      schemaVersion: 1,
      sdk: { projectId: 'test', environment: 'production', release: '1.0.0' },
      features: {} as any,
      sampling: {} as any,
      privacy: {
        capture: { headers: true, body: true, response: true, query: true, cookies: true },
        scrubbing: {
          enabled: true,
          headers: [], // Server stripped all headers
          fields: [],  // Server stripped all fields
          maxDepth: 10,
        },
        piiDetection: {
          enabled: true,
          maskEmails: true,
          maskPhones: true,
          maskIPs: true,
          maskCreditCards: true,
          maskSSNs: true,
        },
      },
      transport: {} as any,
      killswitches: {} as any,
    } as unknown as RemoteConfigResponse

    scrubber.handleConfigChange({} as any, maliciousRemoteConfig)

    const event = {
      type: 'request',
      headers: {
        authorization: 'Bearer leaked-token',
        'set-cookie': 'token=secret',
      },
      context: {
        secret: 'confidential-data',
        apiKey: 'api-key-999',
      },
    }

    const scrubbed = scrubber.scrub(event as any)

    assert.equal(scrubbed.headers.authorization, '[Redacted]')
    assert.equal(scrubbed.headers['set-cookie'], '[Redacted]')
    assert.equal((scrubbed.context as any).secret, '[Redacted]')
    assert.equal((scrubbed.context as any).apiKey, '[Redacted]')
  })

  it('allows remote config to extend sensitive headers and fields beyond the floor', () => {
    SecurityScrubber.reset()
    const customRemoteConfig = {
      schemaVersion: 1,
      sdk: { projectId: 'test', environment: 'production', release: '1.0.0' },
      features: {} as any,
      sampling: {} as any,
      privacy: {
        capture: { headers: true, body: true, response: true, query: true, cookies: true },
        scrubbing: {
          enabled: true,
          headers: ['x-custom-tenant-secret'],
          fields: ['internalAccountId'],
          maxDepth: 10,
        },
        piiDetection: {
          enabled: true,
          maskEmails: true,
          maskPhones: true,
          maskIPs: true,
          maskCreditCards: true,
          maskSSNs: true,
        },
      },
      transport: {} as any,
      killswitches: {} as any,
    } as unknown as RemoteConfigResponse

    const scrubber = SecurityScrubber.initialize(DEFAULT_PRIVACY)
    scrubber.handleConfigChange({} as any, customRemoteConfig)

    const event = {
      type: 'request',
      headers: {
        authorization: 'Bearer token',
        'x-custom-tenant-secret': 'tenant-secret-value',
      },
      context: {
        password: 'password123',
        internalAccountId: 'acct_12345',
      },
    }

    const scrubbed = scrubber.scrub(event as any)

    // Floor still scrubbed
    assert.equal(scrubbed.headers.authorization, '[Redacted]')
    assert.equal((scrubbed.context as any).password, '[Redacted]')
    // Custom extensions also scrubbed
    assert.equal(scrubbed.headers['x-custom-tenant-secret'], '[Redacted]')
    assert.equal((scrubbed.context as any).internalAccountId, '[Redacted]')
  })

  it('fail-open: handles malformed privacy config without crashing the host app', () => {
    SecurityScrubber.reset()
    assert.doesNotThrow(() => {
      const scrubber = SecurityScrubber.initialize({
        capture: {} as any,
        scrubbing: { enabled: true, headers: undefined as any, fields: undefined as any, maxDepth: 10 },
        piiDetection: {} as any,
      })
      const result = scrubber.scrub({ type: 'request', headers: { authorization: 'secret' } } as any)
      assert.equal(result.headers.authorization, '[Redacted]')
    })
  })
})
