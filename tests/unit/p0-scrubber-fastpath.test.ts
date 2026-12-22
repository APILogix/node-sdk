import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { SecurityScrubber } from '../../src/processors/security-scrubber.js'
import { TEST_REMOTE_CONFIG } from '../fixtures/remote-config.js'
import type { ConfigDiff } from '../../src/types/config.js'
import type { SDKEvent } from '../../src/types/event.js'

const VALID_PAN_DIGITS = '4111111111111111'
const VALID_PAN_SPACED = '4111 1111 1111 1111'
const VALID_PAN_HYPHEN = '4111-1111-1111-1111'
const VALID_PAN_NBSP = '4111\u00a01111\u00a01111\u00a01111'
const FAKE_JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmno'

describe('P0 scrubber fast-path & cache parity', () => {
  it('redacts spaced, hyphenated, and NBSP-separated cards, bearer/basic/JWT/API keys, and Unicode/control whitespace secrets', () => {
    const scrubber = SecurityScrubber.createIsolated({
      ...TEST_REMOTE_CONFIG.privacy,
      piiDetection: { ...TEST_REMOTE_CONFIG.privacy.piiDetection, enabled: true, maskCreditCards: true, maskSSNs: true, maskEmails: true, maskPhones: true, maskIPs: true },
      scrubbing: { ...TEST_REMOTE_CONFIG.privacy.scrubbing, enabled: true },
    })

    const out = scrubber.scrub({
      type: 'event',
      eventId: 'sc-1',
      name: 'scrub-check',
      timestamp: 1,
      extra: {
        panRaw: `card=${VALID_PAN_DIGITS}`,
        panSpaced: `card=${VALID_PAN_SPACED}`,
        panHyphen: `card=${VALID_PAN_HYPHEN}`,
        panNbsp: `card=${VALID_PAN_NBSP}`,
        bearerMixed: 'BeArEr abcdefghijklmnop',
        basicMixed: 'bAsIc dXNlcjpwYXNzMTIzNA==',
        jwt: `auth=${FAKE_JWT}`,
        aws: 'AKIAIOSFODNN7EXAMPLE',
        stripe: 'sk_live_1234567890abcdefghijklmn',
        noteNbsp: 'token\u00a0supersecret123',
        noteFormFeed: 'password\fmysecret999',
        noteVtab: 'api-key\vxyz987654321',
        nested: { list: [{ msg: `contact alice@example.com or ${VALID_PAN_HYPHEN}` }] },
        unicodeClean: 'जयपुर 🚀 こんにちは café',
        unicodeDigits: 'order ४१११११११११११११११',
      },
    } as unknown as SDKEvent) as unknown as { extra: Record<string, any> }

    // Call twice to prove cleanStrings cache hit preserves identical output.
    const out2 = scrubber.scrub({
      type: 'event',
      eventId: 'sc-2',
      name: 'scrub-check',
      timestamp: 2,
      extra: {
        unicodeClean: 'जयपुर 🚀 こんにちは café',
        noteNbsp: 'token\u00a0supersecret123',
      },
    } as unknown as SDKEvent) as unknown as { extra: Record<string, any> }

    assert.equal(out.extra.panRaw, 'card=[Redacted]')
    assert.equal(out.extra.panSpaced, 'card=[Redacted]')
    assert.equal(out.extra.panHyphen, 'card=[Redacted]')
    assert.equal(out.extra.panNbsp, 'card=[Redacted]')
    assert.equal(out.extra.bearerMixed, 'Bearer [Redacted]')
    assert.equal(out.extra.basicMixed, 'Basic [Redacted]')
    assert.equal(out.extra.jwt, 'auth=[Redacted]')
    assert.equal(out.extra.aws, '[Redacted]')
    assert.equal(out.extra.stripe, '[Redacted]')
    assert.equal(out.extra.noteNbsp, 'token [Redacted]')
    assert.equal(out.extra.noteFormFeed, 'password [Redacted]')
    assert.equal(out.extra.noteVtab, 'api-key [Redacted]')
    assert.equal(out.extra.nested.list[0].msg, 'contact [email] or [Redacted]')
    assert.equal(out.extra.unicodeClean, 'जयपुर 🚀 こんにちは café')
    assert.equal(out.extra.unicodeDigits, 'order ४१११११११११११११११')
    assert.equal(out2.extra.unicodeClean, 'जयपुर 🚀 こんにちは café')
    assert.equal(out2.extra.noteNbsp, 'token [Redacted]')
  })

  it('handles case-variant keys and excluded code keys without leaking secrets or mutating cached values', () => {
    const scrubber = SecurityScrubber.createIsolated(TEST_REMOTE_CONFIG.privacy)
    const shared = { code: 'E_OK', ErrorCode: 500, statusCode: 200, AUTHORIZATION: 'raw', Password: 'raw', note: 'benign-value' }
    const out = scrubber.scrub({
      type: 'event',
      eventId: 'sc-3',
      name: 'case-check',
      timestamp: 1,
      extra: shared,
    } as unknown as SDKEvent) as unknown as { extra: Record<string, any> }

    assert.equal(out.extra.code, 'E_OK')
    assert.equal(out.extra.ErrorCode, 500)
    assert.equal(out.extra.statusCode, 200)
    assert.equal(out.extra.AUTHORIZATION, '[Redacted]')
    assert.equal(out.extra.Password, '[Redacted]')
    assert.equal(out.extra.note, 'benign-value')

    shared.note = 'token=topsecretvalue'
    const out2 = scrubber.scrub({
      type: 'event',
      eventId: 'sc-4',
      name: 'case-check',
      timestamp: 2,
      extra: shared,
    } as unknown as SDKEvent) as unknown as { extra: Record<string, any> }
    assert.equal(out2.extra.note, 'token=[Redacted]')
  })

  it('bounds cleanStrings cache at 1,024 entries, excludes JSON candidates, and clears on config change', () => {
    const scrubber = SecurityScrubber.createIsolated(TEST_REMOTE_CONFIG.privacy)
    const cache = (scrubber as unknown as { cleanStrings: Set<string> }).cleanStrings

    for (let i = 0; i < 1_500; i++) {
      scrubber.scrubValue(`clean-route-${i}`)
    }
    assert.equal(cache.size, 1_024)

    const jsonCandidate = '{"password":"plain"}'
    const scrubbedJson = scrubber.scrubValue(jsonCandidate)
    assert.equal(scrubbedJson, '{"password":"[Redacted]"}')
    assert.equal(cache.has(jsonCandidate), false)

    scrubber.handleConfigChange({ changes: new Set() } as unknown as ConfigDiff, {
      ...TEST_REMOTE_CONFIG,
      privacy: {
        ...TEST_REMOTE_CONFIG.privacy,
        scrubbing: { ...TEST_REMOTE_CONFIG.privacy.scrubbing, enabled: true, fields: ['clean-route-1499'] },
      },
    })
    assert.equal(cache.size, 0)
  })
})
