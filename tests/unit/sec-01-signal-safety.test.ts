import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { registerSignalHandlers, resetSignalHandlers } from '../../src/core/lifecycle.js'

describe('SEC-01: SIGTERM/SIGINT Graceful Shutdown & Deployment Safety', () => {
  it('registers and unregisters signal listeners cleanly without leaks', () => {
    const sigtermBefore = process.listenerCount('SIGTERM')
    const sigintBefore = process.listenerCount('SIGINT')

    registerSignalHandlers()
    assert.equal(process.listenerCount('SIGTERM'), sigtermBefore + 1)
    assert.equal(process.listenerCount('SIGINT'), sigintBefore + 1)

    // Idempotent call doesn't duplicate
    registerSignalHandlers()
    assert.equal(process.listenerCount('SIGTERM'), sigtermBefore + 1)
    assert.equal(process.listenerCount('SIGINT'), sigintBefore + 1)

    resetSignalHandlers()
    assert.equal(process.listenerCount('SIGTERM'), sigtermBefore)
    assert.equal(process.listenerCount('SIGINT'), sigintBefore)
  })

  it('flushes and shuts down without calling process.exit when SDK is the only handler in a process', (t, done) => {
    const child = spawn(process.execPath, [
      '--input-type=module',
      '-e',
      `
      import { registerSignalHandlers } from './dist/core/lifecycle.js'
      registerSignalHandlers()
      const origExit = process.exit
      let exitCalled = false
      process.exit = ((code) => { exitCalled = true; return origExit.call(process, code) })
      const keepAlive = setInterval(() => {}, 1000)
      setTimeout(() => {
        process.emit('SIGTERM', 'SIGTERM')
        setTimeout(() => {
          console.log('EXIT_CALLED:' + exitCalled + ' LISTENERS:' + process.listenerCount('SIGTERM'))
          clearInterval(keepAlive)
        }, 250)
      }, 50)
      `
    ], { stdio: ['pipe', 'pipe', 'pipe'] })

    let stdout = ''
    child.stdout.on('data', (data) => { stdout += data.toString() })
    child.on('exit', (code) => {
      assert.ok(stdout.includes('EXIT_CALLED:false'), `SDK must not call process.exit on SIGTERM; stdout=${stdout}`)
      assert.ok(stdout.includes('LISTENERS:0'), `SDK must clean up its SIGTERM listener; stdout=${stdout}`)
      assert.equal(code, 0)
      done()
    })
  })

  it('allows application custom SIGTERM handler to dictate exit code when present', (t, done) => {
    const child = spawn(process.execPath, [
      '--input-type=module',
      '-e',
      `
      import { registerSignalHandlers } from './dist/core/lifecycle.js'
      registerSignalHandlers()
      process.on('SIGTERM', () => {
        console.log('APP_SIGTERM_RECEIVED')
        process.exit(42)
      })
      const keepAlive = setInterval(() => {}, 1000)
      setTimeout(() => {
        process.emit('SIGTERM', 'SIGTERM')
      }, 50)
      `
    ], { stdio: ['pipe', 'pipe', 'pipe'] })

    let appHandlerCalled = false
    child.stdout.on('data', (data) => {
      const text = data.toString()
      if (text.includes('APP_SIGTERM_RECEIVED')) {
        appHandlerCalled = true
      }
    })

    child.on('exit', (code) => {
      assert.ok(appHandlerCalled, 'Application custom handler must be called')
      assert.equal(code, 42, `Expected custom exit code 42, got ${code}`)
      done()
    })
  })
})
