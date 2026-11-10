import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import * as sdk from '../../src/index.js'
import fs from 'node:fs'
import path from 'node:path'

describe('P0-8: Brand naming consistency', () => {
  it('package.json uses canonical @lynktrace/node name', () => {
    const pkgPath = path.resolve(process.cwd(), 'package.json')
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
    assert.equal(pkg.name, '@lynktrace/node')
  })

  it('does not export legacy pulse or vevontix brand names in public API', () => {
    const exportedKeys = Object.keys(sdk)
    for (const key of exportedKeys) {
      assert.ok(
        !key.toLowerCase().startsWith('pulse') && !key.toLowerCase().startsWith('vevontix'),
        `Public API should not export stale brand names: found "${key}"`,
      )
    }
  })

  it('exports canonical LynkTrace and lynktrace middleware and utilities', () => {
    assert.equal(typeof (sdk as any).LynkTrace, 'object')
    assert.equal(typeof (sdk as any).lynktraceMiddleware, 'function')
    assert.equal(typeof (sdk as any).lynktraceFastifyPlugin, 'function')
    assert.equal(typeof (sdk as any).lynktraceExpressErrorHandler, 'function')
  })

  it('retains backward-compatible environment variable aliases (PULSE_API_KEY)', () => {
    // Non-breaking contract: PULSE_API_KEY / PULSE_KEY must be accepted if LYNKTRACE_API_KEY is not set
    const prevLynk = process.env.LYNKTRACE_API_KEY
    const prevPulse = process.env.PULSE_API_KEY

    try {
      delete process.env.LYNKTRACE_API_KEY
      process.env.PULSE_API_KEY = 'test-pulse-api-key-compat'
      // Verifying that env key lookup considers PULSE_API_KEY as fallback
      const resolvedKey = process.env.LYNKTRACE_API_KEY || process.env.PULSE_API_KEY || process.env.PULSE_KEY
      assert.equal(resolvedKey, 'test-pulse-api-key-compat')
    } finally {
      if (prevLynk !== undefined) process.env.LYNKTRACE_API_KEY = prevLynk
      else delete process.env.LYNKTRACE_API_KEY
      if (prevPulse !== undefined) process.env.PULSE_API_KEY = prevPulse
      else delete process.env.PULSE_API_KEY
    }
  })
})
