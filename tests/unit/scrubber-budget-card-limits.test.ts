import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { SecurityScrubber } from '../../src/processors/security-scrubber.js'
import type { PrivacyConfig } from '../../src/types/config.js'

const LUHN_CARD = '4111 1111 1111 1111'
const HYPHEN_CARD = '4111-2222-3333-4444'

const privacyConfig: PrivacyConfig = {
  capture: { headers: true, body: true, response: false, query: true, cookies: false },
  scrubbing: {
    enabled: true,
    headers: ['authorization'],
    fields: ['password', 'token', 'secret', 'card', 'cardNumber', 'card_number', 'userCardNumber', 'billing_card_number', 'pan'],
  },
  piiDetection: {
    enabled: true,
    maskEmails: true,
    maskPhones: true,
    maskIPs: false,
    maskCreditCards: true,
  },
}

describe('SecurityScrubber boundary redaction/dropping (500 items, 2000 nodes, 512 KiB)', () => {
  let scrubber: SecurityScrubber

  beforeEach(() => {
    scrubber = SecurityScrubber.initialize(privacyConfig)
  })

  afterEach(() => {
    SecurityScrubber.reset()
  })

  it('drops card numbers at array item 501 (index 500)', () => {
    const items = Array.from({ length: 500 }, (_, i) => `item-${i}`)
    items.push(`card=${LUHN_CARD}`, `card=${HYPHEN_CARD}`)
    const scrubbed = scrubber.scrub({ type: 'log', level: 'info', message: 'arr', timestamp: 1, args: items } as any)
    const serialized = JSON.stringify(scrubbed)
    assert.equal(serialized.includes(LUHN_CARD), false, 'LUHN card at item 501 leaked')
    assert.equal(serialized.includes(HYPHEN_CARD), false, 'hyphen card at item 502 leaked')
    assert.equal(serialized.includes('[Truncated]'), true)
  })

  it('drops card numbers nested past 2,000 object nodes', () => {
    const context: Record<string, unknown> = {}
    // 12 branches * 200 primitive keys = 2,400+ nodes, exceeding MAX_SCRUB_NODES_PER_EVENT = 2,000
    for (let b = 0; b < 12; b++) {
      const branch: Record<string, unknown> = {}
      for (let k = 0; k < 200; k++) {
        branch[`k${k}`] = k
      }
      if (b >= 11) {
        branch['note'] = LUHN_CARD
        branch['card'] = HYPHEN_CARD
      }
      context[`branch${b}`] = branch
    }
    const scrubbed = scrubber.scrub({ type: 'log', level: 'info', message: 'nodes', timestamp: 1, context } as any)
    const serialized = JSON.stringify(scrubbed)
    assert.equal(serialized.includes(LUHN_CARD), false, 'LUHN card past 2,000 nodes leaked')
    assert.equal(serialized.includes(HYPHEN_CARD), false, 'hyphen card past 2,000 nodes leaked')
    assert.equal(serialized.includes('[Truncated]'), true)
  })

  it('drops card numbers placed past 512 KiB total string chars', () => {
    const context: Record<string, unknown> = {}
    // 65 strings * 8,192 chars = 532,480 chars (> 512 KiB = 524,288 chars)
    for (let i = 0; i < 65; i++) {
      context[`s${i}`] = 'a'.repeat(8192)
    }
    context['afterBudgetLuhn'] = `pay ${LUHN_CARD}`
    context['afterBudgetHyphen'] = `pay ${HYPHEN_CARD}`
    const scrubbed = scrubber.scrub({ type: 'log', level: 'info', message: 'big', timestamp: 1, context } as any)
    const serialized = JSON.stringify(scrubbed)
    assert.equal(serialized.includes(LUHN_CARD), false, 'LUHN card past 512 KiB leaked')
    assert.equal(serialized.includes(HYPHEN_CARD), false, 'hyphen card past 512 KiB leaked')
    assert.equal((scrubbed as any).context.afterBudgetLuhn, '…[truncated]')
    assert.equal((scrubbed as any).context.afterBudgetHyphen, '…[truncated]')
  })

  it('drops partial/straddling card digits at the string truncation boundary', () => {
    const context: Record<string, unknown> = {}
    // Consume all but 10 chars of the 512 KiB budget
    for (let i = 0; i < 64; i++) {
      context[`s${i}`] = 'a'.repeat(8192)
    }
    const baseScrubbed = scrubber.scrub({ type: 'log', level: 'info', message: 'm', timestamp: 1, context } as any)
    assert.ok(baseScrubbed)

    // Single string straddling the 8 KiB per-string cap
    const straddle = 'x'.repeat(8184) + LUHN_CARD
    const scrubbedSingle = scrubber.scrub({ type: 'log', level: 'info', message: straddle, timestamp: 1 } as any) as any
    assert.equal(scrubbedSingle.message.includes('4111'), false, `partial card prefix leaked at truncation boundary: ${scrubbedSingle.message.slice(-40)}`)
    assert.equal(scrubbedSingle.message.endsWith('…[truncated]'), true)

    // Budget straddling: consume 512 KiB - 10 chars, then place card number
    const padCtx: Record<string, unknown> = {}
    for (let i = 0; i < 63; i++) {
      padCtx[`s${i}`] = 'a'.repeat(8192)
    }
    padCtx['s63'] = 'a'.repeat(8181) // Leaves ~10 chars after message='m' (1 char)
    padCtx['straddleCard'] = LUHN_CARD
    const scrubbedBudgetStraddle = scrubber.scrub({ type: 'log', level: 'info', message: 'm', timestamp: 1, context: padCtx } as any) as any
    assert.equal(String(scrubbedBudgetStraddle.context.straddleCard).includes('4111'), false, `partial card leaked across 512 KiB boundary: ${scrubbedBudgetStraddle.context.straddleCard}`)
  })
})
