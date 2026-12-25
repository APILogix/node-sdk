import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import {
  getLogLevel,
  setDebugMode,
  setLogPrefix,
  warnRateLimited,
} from '../../src/utils/logger.js'
import { Severity } from '../../src/types/severity.js'

describe('Phase 1 terminal logging', () => {
  const prevEnv = process.env['LYNKTRACE_LOG_LEVEL']

  afterEach(() => {
    if (prevEnv === undefined) delete process.env['LYNKTRACE_LOG_LEVEL']
    else process.env['LYNKTRACE_LOG_LEVEL'] = prevEnv
    setDebugMode(false)
    setLogPrefix('Lynktrace')
  })

  it('respects LYNKTRACE_LOG_LEVEL=debug even when setDebugMode(false) is called', () => {
    process.env['LYNKTRACE_LOG_LEVEL'] = 'debug'
    setDebugMode(false)
    assert.equal(getLogLevel(), Severity.Debug)
  })

  it('rate-limits repeated warnings within the cooldown window', () => {
    const chunks: string[] = []
    const orig = process.stderr.write
    process.stderr.write = ((chunk: unknown) => {
      chunks.push(String(chunk))
      return true
    }) as typeof process.stderr.write
    try {
      const key = `phase1-rl-${Date.now()}`
      warnRateLimited(key, 'Repeated actionable warning test.', 60_000)
      warnRateLimited(key, 'Repeated actionable warning test.', 60_000)
      warnRateLimited(key, 'Repeated actionable warning test.', 60_000)
      assert.equal(chunks.length, 1)
      assert.ok(chunks[0]!.includes('[Lynktrace] WARN: Repeated actionable warning test.'))
    } finally {
      process.stderr.write = orig
    }
  })
})
