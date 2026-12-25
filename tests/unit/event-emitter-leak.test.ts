import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { context as otelContext, trace } from '@opentelemetry/api'
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node'
import { patchEventEmitter, unpatchEventEmitter } from '../../src/instrumentation/event-emitter-patch.js'

describe('EventEmitter context patch retention (M3)', () => {
  it('preserves context while span is active and releases span/context immediately on span.end()', async () => {
    const provider = new NodeTracerProvider()
    provider.register()
    const tracer = trace.getTracer('m3-test')
    patchEventEmitter()

    try {
      const emitter = new EventEmitter()
      emitter.setMaxListeners(0)

      // 1. Live propagation still works while span is open.
      let observedSpanId: string | undefined
      const liveSpan = tracer.startSpan('live-op')
      const liveCtx = trace.setSpan(otelContext.active(), liveSpan)
      otelContext.with(liveCtx, () => {
        emitter.on('ping', () => {
          observedSpanId = trace.getSpan(otelContext.active())?.spanContext().spanId
        })
      })
      emitter.emit('ping')
      assert.equal(observedSpanId, liveSpan.spanContext().spanId)
      liveSpan.end()

      // 2. Unfired listeners on a long-lived emitter do NOT retain ended spans or contexts.
      const refs: Array<WeakRef<object>> = []
      for (let i = 0; i < 200; i++) {
        const big = Buffer.alloc(8 * 1024, 0x42)
        const span = tracer.startSpan(`ended-${i}`, { attributes: { size: big.length } })
        const ctx = trace.setSpan(otelContext.active(), span).setValue(Symbol(`m-${i}`), big)
        refs.push(new WeakRef(span))
        refs.push(new WeakRef(ctx))
        otelContext.with(ctx, () => {
          emitter.on('never-fired', () => {})
          emitter.once('never-fired-once', () => {})
        })
        span.end()
      }

      if (typeof globalThis.gc === 'function') {
        globalThis.gc()
        await new Promise(r => setTimeout(r, 50))
        globalThis.gc()
        const alive = refs.filter(r => r.deref() !== undefined).length
        assert.ok(alive < 10, `expected ended spans/contexts to be collected, but ${alive}/${refs.length} stayed alive`)
      }
      emitter.removeAllListeners()
    } finally {
      unpatchEventEmitter()
      await provider.shutdown()
    }
  })
})
