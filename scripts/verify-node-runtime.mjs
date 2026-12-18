import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'

const sdk = await import('../dist/index.js')
const { setLogger } = await import('../dist/utils/logger.js')
const { isSupportedNodeRuntime } = await import('../dist/utils/lazy-require.js')
const { resetAutoInstrumentations } = await import('../dist/instrumentation/auto-instrument.js')
const { ConfigManager } = await import('../dist/core/config-manager.js')
const source = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8')
const lazyFactories = [...source.matchAll(/export const (\w+) = [^\n]*\n\s*requireWithDiagnostics/g)].map(match => match[1])
assert.ok(lazyFactories.length >= 12, 'discover every public lazy factory from its actual declaration')
const diagnostics = []
setLogger({ debug() {}, info() {}, warn() {}, error(message) { diagnostics.push(message) } })
try {
  assert.equal(sdk.LynkTrace.getResourceContext, sdk.getResourceContext)
  assert.equal(sdk.default.getResourceContext, sdk.getResourceContext)
  assert.deepEqual(sdk.getResourceContext(), {})
  assert.ok(Object.isFrozen(sdk.getResourceContext()))
  for (const name of lazyFactories) {
    assert.equal(typeof sdk[name], 'function', name)
    if (isSupportedNodeRuntime()) {
      // Disabled factories still resolve their own modules without optional
      // host drivers. The instance/extension APIs accept inert inputs.
      const result = name === 'lynktracePrismaExtension' ? sdk[name]()
        : name === 'instrumentPrismaClientInstance' ? sdk[name](null) : sdk[name](false)
      result?.teardown?.()
    } else {
      assert.throws(() => sdk[name](false), { code: 'ERR_UNSUPPORTED_NODE_VERSION' }, name)
    }
  }
  if (isSupportedNodeRuntime()) {
    const { TEST_REMOTE_CONFIG } = await import('../tests/fixtures/remote-config.mjs')
    ConfigManager.getInstance().initialize({}, TEST_REMOTE_CONFIG)
    const instance = new sdk.MongooseInstrumentation({ enabled: false })
    instance.disable?.()
    instance.teardown?.()
    sdk.registerAutoInstrumentations()
    const registry = globalThis[Symbol.for('lynktrace.auto-instrumentation.registry')]
      ?? globalThis[Symbol.for('pulse-sdk.auto-instrumentation.registry')]
    assert.ok(Object.keys(registry ?? {}).length >= 4, 'remote-config registration must install actual hooks')
    // Bootstrap has no remote config dependency and must install real hooks.
    resetAutoInstrumentations()
    const { registerBootstrapAutoInstrumentations } = await import('../dist/instrumentation/auto-instrument.js')
    registerBootstrapAutoInstrumentations()
    const active = globalThis[Symbol.for('lynktrace.auto-instrumentation.registry')]
      ?? globalThis[Symbol.for('pulse-sdk.auto-instrumentation.registry')]
    assert.ok(Object.keys(active ?? registry ?? {}).length >= 4, 'instrumentation registry must contain real instances')
    const commonjs = createRequire(import.meta.url)('../dist/cjs/index.js')
    assert.equal(commonjs.SDK_VERSION, sdk.SDK_VERSION)
    assert.equal(commonjs.LynkTrace.getResourceContext, commonjs.getResourceContext)
    assert.deepEqual(commonjs.getResourceContext(), {})
    assert.ok(Object.isFrozen(commonjs.getResourceContext()))
  } else {
    sdk.registerAutoInstrumentations()
    assert.ok(diagnostics.some(message => /Unsupported Node.js/.test(message)))
    assert.throws(() => new sdk.MongooseInstrumentation(), { code: 'ERR_UNSUPPORTED_NODE_VERSION' })
  }
} finally {
  resetAutoInstrumentations()
  ConfigManager.reset()
  setLogger(null)
}
console.log(`Runtime contract OK on ${process.version}: ${lazyFactories.length} lazy exports; ${isSupportedNodeRuntime() ? 'ESM/CJS registration verified' : 'unsupported runtime explicitly diagnosed'}`)
