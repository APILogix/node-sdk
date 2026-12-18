import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'

import {
  captureEvent,
  captureException,
  captureMessage,
  captureLog,
  captureMetric,
  incrementCounter,
  setGauge,
  recordHistogram,
  addUpDownCounter,
  addBreadcrumb,
  setUser,
  setTag,
  setTags,
  setExtra,
  setExtras,
  setContext,
  clearScope,
  createContextStore,
  withContext,
} from '../../src/index.js'
import { normalizeContextRecord, normalizeContextValue } from '../../src/processors/normalizer.js'

describe('Hostile input & fail-silent guarantees', () => {
  afterEach(() => {
    clearScope()
  })

  it('never throws from scope, breadcrumb, or capture APIs on throwing getters, null, circular, BigInt, or frozen objects', () => {
    const circular: Record<string, unknown> = { ok: 1 }
    circular.self = circular

    const throwingGetter = Object.defineProperty({ safeKey: 'kept' }, 'boom', {
      enumerable: true,
      get() {
        throw new Error('getter explosion')
      },
    })

    const nullProto = Object.assign(Object.create(null), { np: 'val' })
    const frozenObj = Object.freeze({ nested: Object.freeze({ token: 'secret' }) })
    let deep: Record<string, unknown> = { leaf: true }
    for (let i = 0; i < 150; i++) deep = { next: deep }

    const hostilePayloads: unknown[] = [
      null,
      undefined,
      circular,
      90071992547409931234n,
      Symbol('hostile'),
      throwingGetter,
      nullProto,
      frozenObj,
      deep,
    ]

    const store = createContextStore('req-hostile', 20)
    withContext(store, () => {
      for (const payload of hostilePayloads) {
        assert.doesNotThrow(() => setContext('ctx', payload as Record<string, unknown>))
        assert.doesNotThrow(() => setTags(payload as Record<string, string>))
        assert.doesNotThrow(() => setExtras(payload as Record<string, unknown>))
        assert.doesNotThrow(() => setExtra('k', payload))
        assert.doesNotThrow(() => setTag('k', payload as string))
        assert.doesNotThrow(() => setUser(payload as any))
        assert.doesNotThrow(() => addBreadcrumb(payload as any))
        assert.doesNotThrow(() => captureEvent(payload as any))
        assert.doesNotThrow(() => captureException(payload))
        assert.doesNotThrow(() => captureMessage(payload as string))
        assert.doesNotThrow(() => captureLog('info', 'hostile', payload))
        assert.doesNotThrow(() => captureMetric('hostile.metric', 1, 'counter', payload as any))
        assert.doesNotThrow(() => incrementCounter('hostile.c', 1, payload as any))
        assert.doesNotThrow(() => setGauge('hostile.g', 1, payload as any))
        assert.doesNotThrow(() => recordHistogram('hostile.h', 1, payload as any))
        assert.doesNotThrow(() => addUpDownCounter('hostile.u', 1, payload as any))
      }
    })
  })

  it('normalizer isolates throwing getters and converts BigInt safely without dropping sibling keys', () => {
    const obj = Object.defineProperty({ good: 'yes', big: 42n }, 'bad', {
      enumerable: true,
      get() {
        throw new Error('boom')
      },
    })
    const normalized = normalizeContextRecord(obj)
    assert.equal(normalized.good, 'yes')
    assert.equal(normalized.big, '42')
    assert.equal(normalized.bad, '[Unserializable]')

    const val = normalizeContextValue({ nested: 123n }) as Record<string, unknown>
    assert.equal(val.nested, '123')
  })
})
