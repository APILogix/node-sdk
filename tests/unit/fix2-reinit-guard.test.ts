import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import {
  registerAutoInstrumentations,
  registerBootstrapAutoInstrumentations,
  resetAutoInstrumentations,
} from '../../src/instrumentation/auto-instrument.js'
import { ConfigManager } from '../../src/core/config-manager.js'
import { RemoteConfigClient } from '../../src/core/remote-config-client.js'
import { EntitlementGate } from '../../src/core/entitlement-gate.js'
import { normalizeRemoteConfig } from '../../src/core/config-validator.js'
import { TEST_REMOTE_CONFIG } from '../fixtures/remote-config.js'

const req = createRequire(import.meta.url)
const MARKER = Symbol.for('lynktrace.instrumented')
const REGISTRY_SYM = Symbol.for('lynktrace.auto-instrumentation.registry')

function installConfig(overrides: Record<string, unknown> = {}) {
  const cfg = normalizeRemoteConfig({ ...TEST_REMOTE_CONFIG, ...overrides })
  const client = new RemoteConfigClient({ apiKey: 'test-api-key-1234567890abcdef', baseUrl: 'http://localhost:8000' })
  ConfigManager.getInstance().initialize(client, cfg)
  EntitlementGate.initialize(cfg.entitlements)
  return cfg
}

describe('Fix 2: SDK-owned instrumentation re-init guard', () => {
  afterEach(() => {
    resetAutoInstrumentations()
    ConfigManager.reset()
    EntitlementGate.reset()
  })

  it('handles double-init idempotently without duplicate http registration', () => {
    installConfig()
    registerAutoInstrumentations()
    const first = (globalThis as any)[REGISTRY_SYM]
    assert.ok(first?.http, 'first init must activate http')
    const httpMod = req('node:http') as Record<symbol, unknown>
    assert.equal(httpMod[MARKER], true, 'SDK marker must be set on node:http')

    registerAutoInstrumentations()
    const second = (globalThis as any)[REGISTRY_SYM]
    assert.equal(second, first, 'double-init must retain existing registry without re-registering')
  })

  it('clears SDK marker on reset and re-instruments http on reset-then-re-init even if __wrapped stays truthy', () => {
    const httpMod = req('node:http') as { request: { __wrapped?: boolean | undefined } } & Record<symbol, unknown>
    const hadWrapped = Object.prototype.hasOwnProperty.call(httpMod.request, '__wrapped')
    const prevWrapped = httpMod.request.__wrapped
    try {
      installConfig()
      registerAutoInstrumentations()
      assert.equal(httpMod[MARKER], true)
      assert.ok((globalThis as any)[REGISTRY_SYM]?.http)

      resetAutoInstrumentations()
      assert.equal(httpMod[MARKER], undefined, 'reset must clear SDK-owned marker')

      // Simulate Node v26.15.1 leaving private shimmer __wrapped truthy after reset
      httpMod.request.__wrapped = true

      ConfigManager.reset()
      EntitlementGate.reset()
      installConfig()
      registerAutoInstrumentations()
      assert.ok((globalThis as any)[REGISTRY_SYM]?.http, 're-init must not skip http due to stale __wrapped')
      assert.equal(httpMod[MARKER], true, 'SDK marker must be re-applied on re-init')
    } finally {
      if (hadWrapped) httpMod.request.__wrapped = prevWrapped
      else delete httpMod.request.__wrapped
    }
  })

  it('supports bootstrap -> hot-reload upgrade -> reset -> re-init with updated config', () => {
    registerBootstrapAutoInstrumentations()
    const boot = (globalThis as any)[REGISTRY_SYM]
    assert.ok(boot?.http, 'bootstrap must register http')

    installConfig({
      instrumentation: { ...TEST_REMOTE_CONFIG.instrumentation, redis: false, bullmq: false },
    })
    registerAutoInstrumentations()
    const upgraded = (globalThis as any)[REGISTRY_SYM]
    assert.ok(upgraded?.http, 'hot-reload upgrade must keep http active')
    assert.equal(upgraded.redis?.isEnabled?.(), false, 'disabled redis must be disabled in-place on upgrade')
    assert.equal(upgraded.bullmq, undefined, 'uninstalled bullmq must remain skipped during bootstrap upgrade')

    resetAutoInstrumentations()
    ConfigManager.reset()
    EntitlementGate.reset()

    installConfig({
      instrumentation: { ...TEST_REMOTE_CONFIG.instrumentation, http: true, https: true, express: { enabled: true } },
    })
    registerAutoInstrumentations()
    const reloaded = (globalThis as any)[REGISTRY_SYM]
    assert.ok(reloaded?.http, 'post-reset hot-reload must re-activate http')
    assert.ok(reloaded?.express, 'post-reset hot-reload must re-activate express')
  })

  it('uses SDK marker instead of diagnostics_channel hasSubscribers for undici reset-then-re-init', () => {
    const dc = req('node:diagnostics_channel') as {
      channel: (name: string) => Record<symbol, unknown> & { hasSubscribers: boolean }
      subscribe: (name: string, fn: () => void) => void
      unsubscribe: (name: string, fn: () => void) => void
    }
    const externalListener = () => {}
    dc.subscribe('undici:request:create', externalListener)
    try {
      const ch = dc.channel('undici:request:create')
      assert.equal(ch.hasSubscribers, true, 'external subscriber must be active')

      installConfig()
      registerAutoInstrumentations()
      const first = (globalThis as any)[REGISTRY_SYM]
      assert.ok(first?.undici, 'undici must register despite external diagnostics_channel subscriber')
      assert.equal(ch[MARKER], true, 'SDK marker must be set on undici diagnostics_channel')

      resetAutoInstrumentations()
      assert.equal(ch[MARKER], undefined, 'reset must clear SDK undici marker')
      assert.equal(ch.hasSubscribers, true, 'external subscriber must remain untouched')

      ConfigManager.reset()
      EntitlementGate.reset()
      installConfig()
      registerAutoInstrumentations()
      const second = (globalThis as any)[REGISTRY_SYM]
      assert.ok(second?.undici, 'reset-then-re-init must re-register undici even with hasSubscribers=true')
      assert.equal(ch[MARKER], true, 'SDK marker must be re-applied on undici')
    } finally {
      dc.unsubscribe('undici:request:create', externalListener)
    }
  })

  it('detects pre-existing host OTel HttpInstrumentation before patching, and preserves skip across reset + re-init', () => {
    const httpMod = req('node:http') as { request: { __wrapped?: boolean | undefined } } & Record<symbol, unknown>
    const origRequest = httpMod.request
    // Simulate a third-party OTel HttpInstrumentation replacing http.request with a wrapped function.
    const hostWrapped = Object.assign(function hostWrappedRequest(this: unknown, ...args: unknown[]) {
      return (origRequest as (...a: unknown[]) => unknown).apply(this, args)
    }, { __wrapped: true })
    httpMod.request = hostWrapped as unknown as typeof httpMod.request
    try {
      installConfig()
      registerAutoInstrumentations()
      assert.equal(httpMod[MARKER], undefined, 'must NOT mark http with SDK marker when host already wrapped it')
      assert.equal((globalThis as any)[REGISTRY_SYM]?.http, undefined, 'must skip http when host OTel wrapper is present')

      // Even after reset + re-init, because SDK did not own http, host wrapper must still prevent patching.
      resetAutoInstrumentations()
      ConfigManager.reset()
      EntitlementGate.reset()
      installConfig()
      registerAutoInstrumentations()
      assert.equal(httpMod[MARKER], undefined, 'post-reset re-init must still respect pre-existing host wrapper')
      assert.equal((globalThis as any)[REGISTRY_SYM]?.http, undefined, 'post-reset re-init must not double-patch host http')
    } finally {
      httpMod.request = origRequest
    }
  })
})
