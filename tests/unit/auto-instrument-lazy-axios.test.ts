import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import Module from 'node:module'
import {
  registerAutoInstrumentations,
  resetAutoInstrumentations,
} from '../../src/instrumentation/auto-instrument.js'
import { ConfigManager } from '../../src/core/config-manager.js'
import { EntitlementGate } from '../../src/core/entitlement-gate.js'
import { setLogger } from '../../src/utils/logger.js'
import type { RemoteConfigResponse } from '../../src/types/config.js'

const ACTIVE_REGISTRY = Symbol.for('lynktrace.auto-instrumentation.registry')

function stubConfig(instrumentation: unknown) {
  const prevGetConfig = ConfigManager.getInstance
  const fakeCfg = {
    instrumentation,
    privacy: {
      capture: { headers: false, query: false, body: false, response: false, cookies: false },
    },
  } as unknown as RemoteConfigResponse
  ;(ConfigManager as unknown as { getInstance: () => ConfigManager }).getInstance = () =>
    ({ getConfig: () => fakeCfg } as unknown as ConfigManager)
  EntitlementGate.initialize({
    errors: true, tracing: true, requestCapture: true, logging: true, metrics: true,
    profiling: true, crons: true, customSpans: true, customMetrics: true,
  })
  return () => {
    ;(ConfigManager as unknown as { getInstance: typeof prevGetConfig }).getInstance = prevGetConfig
  }
}

describe('Item I (#6): present-only Case 2 auto-instrumentation including axios', () => {
  afterEach(() => {
    setLogger(undefined)
    resetAutoInstrumentations()
  })

  it('instruments installed axios when enabled and respects explicit disable override', () => {
    const restoreOn = stubConfig({ axios: true, http: false, https: false, express: false, fastify: false, fetch: false, pg: false, redis: false })
    try {
      registerAutoInstrumentations()
      const regOn = (globalThis as Record<symbol, Record<string, unknown> | undefined>)[ACTIVE_REGISTRY]
      assert.ok(regOn?.axios, 'installed axios must be instrumented when enabled')
    } finally {
      restoreOn()
      resetAutoInstrumentations()
    }

    const restoreOff = stubConfig({ axios: false, http: false, https: false, express: false, fastify: false, fetch: false, pg: false, redis: false })
    try {
      registerAutoInstrumentations()
      const regOff = (globalThis as Record<symbol, Record<string, unknown> | undefined>)[ACTIVE_REGISTRY]
      assert.equal(regOff?.axios, undefined, 'explicit axios: false override must win')
    } finally {
      restoreOff()
    }
  })

  it('skips missing axios without error or warning spam, and registers after reset once installed (lazy require documented)', () => {
    const warns: string[] = []
    setLogger({
      debug: () => {},
      info: () => {},
      warn: (msg) => { warns.push(msg) },
      error: (msg) => { warns.push(`ERROR: ${msg}`) },
    })
    const restoreCfg = stubConfig({ axios: true, http: false, https: false, express: false, fastify: false, fetch: false, pg: false, redis: false })
    const modAny = Module as unknown as { _resolveFilename: (request: string, ...rest: unknown[]) => string }
    const origResolve = modAny._resolveFilename
    let hideAxios = true
    modAny._resolveFilename = function (request: string, ...rest: unknown[]) {
      if (hideAxios && request === 'axios') {
        const err = new Error(`Cannot find module '${request}'`) as NodeJS.ErrnoException
        err.code = 'MODULE_NOT_FOUND'
        throw err
      }
      return origResolve.call(this, request, ...rest)
    }

    try {
      // Phase 1: axios missing at init time -> skipped cleanly, no warn/error spam.
      registerAutoInstrumentations()
      const regMissing = (globalThis as Record<symbol, Record<string, unknown> | undefined>)[ACTIVE_REGISTRY]
      assert.equal(regMissing?.axios, undefined, 'missing axios must be skipped in Case 2')
      assert.equal(warns.length, 0, `unexpected warnings/errors when axios is missing: ${warns.join('; ')}`)

      // Phase 2: documented lazy-require behavior — modules missing at init are only picked up
      // when auto-instrumentation is re-registered after the module becomes resolvable.
      hideAxios = false
      resetAutoInstrumentations()
      registerAutoInstrumentations()
      const regInstalled = (globalThis as Record<symbol, Record<string, unknown> | undefined>)[ACTIVE_REGISTRY]
      assert.ok(regInstalled?.axios, 'axios must be registered once resolvable on re-registration')
    } finally {
      modAny._resolveFilename = origResolve
      restoreCfg()
    }
  })
})
