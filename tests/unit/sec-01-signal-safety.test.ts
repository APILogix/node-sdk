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

  it('flushes, removes its listener, and re-raises SIGTERM when SDK is the sole listener (POSIX 143 / SIGTERM)', (t, done) => {
    const child = spawn(process.execPath, [
      '--input-type=module',
      '-e',
      `
      import { registerSignalHandlers } from './dist/core/lifecycle.js'
      registerSignalHandlers()
      const origExit = process.exit
      process.exit = ((code) => { console.log('EXIT_CALLED:' + code); return origExit.call(process, code) })
      const keepAlive = setInterval(() => {}, 1000)
      setTimeout(() => {
        process.emit('SIGTERM', 'SIGTERM')
      }, 50)
      `
    ], { stdio: ['pipe', 'pipe', 'pipe'] })

    let stdout = ''
    child.stdout.on('data', (data) => { stdout += data.toString() })
    child.on('exit', (code, signal) => {
      assert.equal(stdout.includes('EXIT_CALLED:'), false, `SDK must re-raise signal instead of calling process.exit; stdout=${stdout}`)
      if (process.platform === 'win32') {
        // Windows libuv implements process.kill(pid, 'SIGTERM') via TerminateProcess(pid, 1).
        assert.equal(code, 1, `Expected Windows TerminateProcess exit code 1 on re-raised SIGTERM, got code=${code} signal=${signal}`)
      } else {
        assert.ok(signal === 'SIGTERM' || code === 143, `Expected SIGTERM / 143, got code=${code} signal=${signal}`)
      }
      done()
    })
  })

  it('flushes without exiting or touching existing listeners when other SIGTERM handlers exist', (t, done) => {
    const child = spawn(process.execPath, [
      '--input-type=module',
      '-e',
      `
      import { registerSignalHandlers } from './dist/core/lifecycle.js'
      let hostCalled = 0
      const hostHandler = () => { hostCalled++ }
      process.on('SIGTERM', hostHandler)
      registerSignalHandlers()
      const origExit = process.exit
      let exitCalled = false
      process.exit = ((code) => { exitCalled = true; return origExit.call(process, code) })
      const keepAlive = setInterval(() => {}, 1000)
      setTimeout(() => {
        process.emit('SIGTERM', 'SIGTERM')
        setTimeout(() => {
          const remaining = process.listeners('SIGTERM')
          console.log(JSON.stringify({ hostCalled, exitCalled, count: remaining.length, sameFn: remaining[0] === hostHandler }))
          clearInterval(keepAlive)
        }, 200)
      }, 50)
      `
    ], { stdio: ['pipe', 'pipe', 'pipe'] })

    let stdout = ''
    child.stdout.on('data', (data) => { stdout += data.toString() })
    child.on('exit', (code) => {
      assert.equal(code, 0)
      const line = stdout.trim().split(/\r?\n/).pop() || '{}'
      const parsed = JSON.parse(line)
      assert.equal(parsed.hostCalled, 1)
      assert.equal(parsed.exitCalled, false)
      assert.equal(parsed.count, 1)
      assert.equal(parsed.sameFn, true)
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
