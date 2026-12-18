import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import path from 'node:path'

describe('P1-3: Un-unref timer handles prevention', () => {
  it('allows a Node process to exit cleanly on its own when only the SDK is initialized', async () => {
    // Child script that imports SDK, initializes with nonBlocking: true, and finishes its script
    const script = `
      import { init } from './dist/index.js';
      await init({ apiKey: 'test_unref_key', nonBlocking: true, handleSignals: false });
    `

    const start = Date.now()
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
      cwd: path.resolve(process.cwd()),
      stdio: 'pipe',
    })

    const exitPromise = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
      child.on('exit', (code, signal) => resolve({ code, signal }))
    })

    // Wait for child to exit on its own; fail if it hangs beyond 8000ms
    const timeoutPromise = new Promise<'timeout'>((resolve) => {
      const t = setTimeout(() => resolve('timeout'), 8000)
      t.unref()
    })

    const outcome = await Promise.race([exitPromise, timeoutPromise])
    const elapsed = Date.now() - start

    if (outcome === 'timeout') {
      child.kill('SIGKILL')
      assert.fail(`Process hung due to active un-unref timer handles after ${elapsed}ms`)
    }

    assert.equal(outcome.code, 0, `Process should exit cleanly with code 0, got ${outcome.code}`)
  })
})
