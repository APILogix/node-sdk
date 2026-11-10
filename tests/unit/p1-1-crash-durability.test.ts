import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { writeCrashDumpSync } from '../../src/instrumentation/global-errors.js'
import { persistentStorage } from '../../src/storage/persistent-storage.js'

describe('P1-1: Crash durability: synchronous write before network', () => {
  const tmpDir = path.join(os.tmpdir(), `p1-1-test-${Date.now()}`)
  const crashFile = path.join(tmpDir, 'lynktrace-crash.json')

  afterEach(() => {
    try {
      if (fs.existsSync(crashFile)) fs.unlinkSync(crashFile)
      if (fs.existsSync(tmpDir)) fs.rmSync(tmpDir, { recursive: true, force: true })
    } catch {}
  })

  it('synchronously writes crash payload to disk file before async network operations', () => {
    fs.mkdirSync(tmpDir, { recursive: true })
    persistentStorage.configure({ directory: tmpDir, enabled: true })

    const testError = new Error('P1-1 Fatal crash simulation')
    testError.stack = 'Error: P1-1 Fatal crash simulation\n    at TestContext.<anonymous>'

    const resultPath = writeCrashDumpSync(testError)
    assert.notEqual(resultPath, null)
    assert.ok(fs.existsSync(resultPath!), 'Crash dump file must exist synchronously immediately after call')

    const content = JSON.parse(fs.readFileSync(resultPath!, 'utf8'))
    assert.equal(content.type, 'uncaughtException')
    assert.equal(content.error.message, 'P1-1 Fatal crash simulation')
    assert.equal(content.error.name, 'Error')
    assert.ok(content.error.stack.includes('P1-1 Fatal crash simulation'))
    assert.ok(typeof content.timestamp === 'string')
    assert.equal(content.pid, process.pid)
  })

  it('fail-open: survives invalid or unwriteable error objects without throwing', () => {
    assert.doesNotThrow(() => {
      writeCrashDumpSync(null)
      writeCrashDumpSync(undefined)
      writeCrashDumpSync('raw string error')
      writeCrashDumpSync({ circular: {} })
    })
  })
})
