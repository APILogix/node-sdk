import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { registerSignalHandlers, resetSignalHandlers } from '../../src/core/lifecycle.js'
import { client } from '../../src/core/client.js'

describe('P1-2: Signal handling evaluated at signal time', () => {
  const origExit = process.exit

  afterEach(() => {
    process.exit = origExit
    resetSignalHandlers()
    // Remove any test listeners attached to SIGTERM/SIGINT
    for (const sig of ['SIGTERM', 'SIGINT'] as const) {
      process.removeAllListeners(sig)
    }
  })

  it('runs SDK shutdown without calling process.exit when host listener is attached', async () => {
    let exitCalled = false
    process.exit = ((code?: number) => {
      exitCalled = true
      return undefined as never
    }) as any

    // 1. Register SDK signal handlers first
    registerSignalHandlers()

    // 2. Attach host handler AFTER SDK registration (simulating supervisor / orchestrator)
    let hostHandlerRan = false
    const hostHandler = () => {
      hostHandlerRan = true
    }
    process.on('SIGTERM', hostHandler)

    // Verify listener count > 1
    assert.ok(process.listenerCount('SIGTERM') > 1)

    // 3. Emit SIGTERM
    process.emit('SIGTERM')

    // Wait a tick for async signal handler to complete
    await new Promise(resolve => setTimeout(resolve, 100))

    // Assert host handler ran
    assert.equal(hostHandlerRan, true, 'Host SIGTERM listener must be allowed to run')

    // Assert SDK did NOT call process.exit because host owns lifecycle
    assert.equal(exitCalled, false, 'SDK must not call process.exit when host listener is present')
  })

  it('runs SDK shutdown without calling process.exit when SDK is the sole listener for SIGTERM', async () => {
    let exitCalled = false
    process.exit = ((_code?: number) => {
      exitCalled = true
      return undefined as never
    }) as any

    // Ensure no other listeners exist
    process.removeAllListeners('SIGTERM')

    registerSignalHandlers()
    assert.equal(process.listenerCount('SIGTERM'), 1)

    // Emit SIGTERM
    process.emit('SIGTERM')

    // Wait for shutdown and verify process.exit was NOT called (Fix 1 Decision 3)
    await new Promise(resolve => setTimeout(resolve, 200))

    assert.equal(exitCalled, false, 'SDK must not call process.exit on SIGTERM')
  })

  it('flushes on SIGINT without calling process.exit or overriding existing handlers', async () => {
    let exitCalled = false
    let hostRan = false
    process.exit = ((_code?: number) => {
      exitCalled = true
      return undefined as never
    }) as any
    process.removeAllListeners('SIGINT')
    const hostHandler = () => { hostRan = true }
    process.on('SIGINT', hostHandler)

    registerSignalHandlers()
    assert.equal(process.listenerCount('SIGINT'), 2)
    process.emit('SIGINT')
    await new Promise(resolve => setTimeout(resolve, 100))

    assert.equal(hostRan, true, 'existing SIGINT handler must still run')
    assert.equal(exitCalled, false, 'SDK must not call process.exit on SIGINT')
  })
})
