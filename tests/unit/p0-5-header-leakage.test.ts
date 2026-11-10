/**
 * Regression test for P0-5: Outbound trace headers leak to third parties.
 *
 * Rules:
 * - Default: only inject standard W3C traceparent / tracestate to external destinations.
 * - Proprietary headers (x-lynktrace-*, x-pulse-*) must NEVER be sent to third-party domains
 *   (Stripe, GitHub, Twilio, AWS, etc.).
 * - If propagationTargets is configured, proprietary headers are restricted to matching targets.
 */
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { trace, context as otelContext } from '@opentelemetry/api'
import { injectTraceContext, TRACE_HEADERS } from '../../src/tracing/context-propagation.js'
import { client } from '../../src/core/client.js'

describe('P0-5: Outbound trace headers leak prevention', () => {
  const traceId = '4bf92f3577b34da6a3ce929d0e0e4736'
  const spanId = '00f067aa0ba902b7'
  const span = trace.wrapSpanContext({
    traceId,
    spanId,
    traceFlags: 1,
  })
  const ctx = trace.setSpan(otelContext.active(), span)

  test('does NOT leak x-lynktrace-* or x-pulse-* to third-party endpoints (Stripe, AWS, GitHub)', () => {
    const thirdPartyUrls = [
      'https://api.stripe.com/v1/charges',
      'https://s3.amazonaws.com/my-bucket/data',
      'https://api.github.com/repos/org/repo',
      'https://api.twilio.com/2010-04-01/Accounts',
      'https://hooks.slack.com/services/T00/B00/X00',
    ]

    for (const url of thirdPartyUrls) {
      const headers: Record<string, string> = {}
      injectTraceContext(headers, ctx, url)

      // Standard W3C traceparent should still be injected for distributed tracing
      assert.ok(headers[TRACE_HEADERS.TRACEPARENT], `Expected traceparent for ${url}`)

      // Proprietary internal headers must NOT be present
      assert.strictEqual(
        headers[TRACE_HEADERS.LYNKTRACE_TRACE_ID],
        undefined,
        `Leaked ${TRACE_HEADERS.LYNKTRACE_TRACE_ID} to ${url}`,
      )
      assert.strictEqual(
        headers[TRACE_HEADERS.PULSE_TRACE_ID],
        undefined,
        `Leaked ${TRACE_HEADERS.PULSE_TRACE_ID} to ${url}`,
      )
      assert.strictEqual(
        headers[TRACE_HEADERS.LYNKTRACE_SPAN_ID],
        undefined,
        `Leaked ${TRACE_HEADERS.LYNKTRACE_SPAN_ID} to ${url}`,
      )
      assert.strictEqual(
        headers[TRACE_HEADERS.PULSE_SPAN_ID],
        undefined,
        `Leaked ${TRACE_HEADERS.PULSE_SPAN_ID} to ${url}`,
      )
    }
  })

  test('injects proprietary headers for internal/local endpoints by default', () => {
    const headers: Record<string, string> = {}
    injectTraceContext(headers, ctx, 'http://127.0.0.1:8080/api/order')

    assert.ok(headers[TRACE_HEADERS.TRACEPARENT])
    assert.strictEqual(headers[TRACE_HEADERS.LYNKTRACE_TRACE_ID], traceId)
    assert.strictEqual(headers[TRACE_HEADERS.PULSE_TRACE_ID], traceId)
    assert.strictEqual(headers[TRACE_HEADERS.LYNKTRACE_SPAN_ID], spanId)
    assert.strictEqual(headers[TRACE_HEADERS.PULSE_SPAN_ID], spanId)
  })

  test('respects propagationTargets allowlist when configured', () => {
    client.setOptions({
      apiKey: 'test-key',
      propagationTargets: ['https://api.internal.company.com', /https:\/\/.*\.internal\.net/],
    } as any)

    try {
      // Matching string
      const headers1: Record<string, string> = {}
      injectTraceContext(headers1, ctx, 'https://api.internal.company.com/v1/users')
      assert.strictEqual(headers1[TRACE_HEADERS.LYNKTRACE_TRACE_ID], traceId)

      // Matching RegExp
      const headers2: Record<string, string> = {}
      injectTraceContext(headers2, ctx, 'https://billing.internal.net/invoices')
      assert.strictEqual(headers2[TRACE_HEADERS.LYNKTRACE_TRACE_ID], traceId)

      // Non-matching external endpoint
      const headers3: Record<string, string> = {}
      injectTraceContext(headers3, ctx, 'https://api.other-vendor.com/data')
      assert.ok(headers3[TRACE_HEADERS.TRACEPARENT])
      assert.strictEqual(headers3[TRACE_HEADERS.LYNKTRACE_TRACE_ID], undefined)
      assert.strictEqual(headers3[TRACE_HEADERS.PULSE_TRACE_ID], undefined)
    } finally {
      client.setOptions({ apiKey: 'test-key' })
    }
  })
})
