import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { setupGlobalErrorHandlers, resetGlobalErrorHandlers } from '../../src/instrumentation/global-errors.js'

describe('P1-4: Console patch reentrancy guard', () => {
  const origConsoleError = console.error

  afterEach(() => {
    resetGlobalErrorHandlers()
    console.error = origConsoleError
  })

  it('prevents infinite recursion when console.error is reentrantly invoked', () => {
    let rawCalls = 0
    const rawConsole = origConsoleError

    // A formatter or custom logging layer that formats and logs to console.error
    const customHostLogger = (...args: unknown[]) => {
      rawCalls++
      // Formatter itself writes using console.error
      console.error('[FORMATTED]', ...args)
    }

    console.error = customHostLogger

    // Install SDK console.error interceptor
    setupGlobalErrorHandlers()

    // Trigger console.error — before fix, this will cause RangeError: Maximum call stack size exceeded!
    assert.doesNotThrow(() => {
      console.error('Trigger reentrant console.error')
    })
  })
})
