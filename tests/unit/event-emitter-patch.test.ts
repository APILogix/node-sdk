import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { context, trace, ROOT_CONTEXT, type Span } from '@opentelemetry/api'
import { TracingContextManager } from '../../src/tracing/tracer.js'
import { patchEventEmitter, unpatchEventEmitter } from '../../src/instrumentation/event-emitter-patch.js'

afterEach(() => unpatchEventEmitter())

describe('EventEmitter context patch', () => {
  it('preserves bound callback arity, receiver, extra arguments and async context', async () => {
    const manager = new TracingContextManager().enable()
    const bound = trace.setSpan(ROOT_CONTEXT, {} as Span)
    const receiver = {}
    try {
      const callback = manager.bind(bound, async function (this: object, value: number, ...rest: number[]) {
        await Promise.resolve()
        assert.equal(manager.active(), bound)
        assert.equal(this, receiver)
        return value + rest[0]!
      })
      assert.equal(callback.length, 1)
      assert.equal(await callback.call(receiver, 2, 3), 5)
      assert.equal(manager.active(), ROOT_CONTEXT)
      const fail = manager.bind(bound, () => { throw new Error('from listener') })
      assert.throws(fail, /from listener/)
      assert.equal(manager.active(), ROOT_CONTEXT)
    } finally {
      manager.disable()
    }
  })

  it('respects OTel instance binding while preserving ordinary registration context', () => {
    const manager = new TracingContextManager().enable()
    const first = { isRecording: () => true } as Span
    const second = { isRecording: () => true } as Span
    const seen: (Span | undefined)[] = []
    const listener = () => seen.push(trace.getActiveSpan())
    assert.ok(context.setGlobalContextManager(manager))
    try {
      patchEventEmitter()
      const bound = context.bind(trace.setSpan(ROOT_CONTEXT, first), new EventEmitter())
      const ordinary = new EventEmitter()
      context.with(trace.setSpan(ROOT_CONTEXT, second), () => {
        bound.once('fire', listener)
        bound.on('remove', listener)
        ordinary.once('fire', listener)
      })
      bound.off('remove', listener)
      assert.equal(bound.listenerCount('remove'), 0)
      bound.emit('fire')
      bound.emit('fire')
      ordinary.emit('fire')
      assert.equal(seen.length, 2)
      assert.equal(seen[0], first)
      assert.equal(seen[1], second)
    } finally {
      context.disable()
      manager.disable()
    }
  })

  it('removes wrapped listeners through their original callback', () => {
    patchEventEmitter()
    const emitter = new EventEmitter()
    const methods = ['on', 'once', 'prependListener', 'prependOnceListener'] as const

    for (const method of methods) {
      const listener = () => undefined
      emitter[method]('event', listener)
      assert.deepEqual(emitter.listeners('event'), [listener])
      emitter.removeListener('event', listener)
      assert.equal(emitter.listenerCount('event'), 0, `${method} listener leaked`)
    }
  })

  it('keeps once semantics during recursive emission', () => {
    patchEventEmitter()
    const emitter = new EventEmitter()
    let calls = 0
    emitter.once('event', () => {
      calls++
      emitter.emit('event')
    })

    emitter.emit('event')
    assert.equal(calls, 1)
    assert.equal(emitter.listenerCount('event'), 0)
  })

  it('does not leak process listeners registered while patched', () => {
    patchEventEmitter()
    const baseline = process.listenerCount('uncaughtException')
    const listener = () => undefined
    process.on('uncaughtException', listener)
    process.removeListener('uncaughtException', listener)
    assert.equal(process.listenerCount('uncaughtException'), baseline)
  })

  it('BUG-06: binds reusable listener independently across emitters without cross-emitter bleed', () => {
    patchEventEmitter()
    const emitter1 = new EventEmitter()
    const emitter2 = new EventEmitter()
    let invocationCount = 0
    const sharedListener = () => { invocationCount++ }

    emitter1.on('test', sharedListener)
    emitter2.on('test', sharedListener)

    assert.equal(emitter1.listenerCount('test'), 1)
    assert.equal(emitter2.listenerCount('test'), 1)

    // Removing from emitter1 does not remove from emitter2
    emitter1.removeListener('test', sharedListener)
    assert.equal(emitter1.listenerCount('test'), 0)
    assert.equal(emitter2.listenerCount('test'), 1)

    emitter2.emit('test')
    assert.equal(invocationCount, 1)

    emitter2.removeListener('test', sharedListener)
    assert.equal(emitter2.listenerCount('test'), 0)
  })
})
