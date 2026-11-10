import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createNestJSInstrumentation } from '../../src/instrumentation/nestjs.js'

describe('P0-6: NestJS Instrumentation', () => {
  it('returns null when nestjs instrumentation is explicitly disabled', () => {
    const inst = createNestJSInstrumentation(false)
    assert.equal(inst, null)
  })

  it('instantiates real @opentelemetry/instrumentation-nestjs-core when enabled', () => {
    const inst = createNestJSInstrumentation(true)
    assert.notEqual(inst, null)
    assert.equal(inst?.instrumentationName, '@opentelemetry/instrumentation-nestjs-core')
    assert.equal(typeof inst?.enable, 'function')
    assert.equal(typeof inst?.disable, 'function')
  })

  it('fail-open: does not throw into host app if instantiation or config is handled', () => {
    assert.doesNotThrow(() => {
      const inst = createNestJSInstrumentation(true)
      if (inst) {
        inst.disable()
      }
    })
  })
})
