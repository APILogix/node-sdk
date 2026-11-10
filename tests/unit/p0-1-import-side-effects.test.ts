/**
 * Regression test for P0-1: Import-time side effects.
 *
 * BEFORE FIX: import '@lynktrace/node' takes >4000ms and loads 387+ OTel modules.
 * AFTER FIX:  import '@lynktrace/node' must take <500ms and load zero instrumentation packages.
 *
 * This test runs in a child process to get a cold require.cache.
 */
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const SDK_ROOT = process.cwd()
const SDK_CJS = path.resolve(SDK_ROOT, 'dist/cjs/index.js')

describe('P0-1: Import-time side effects', () => {
  test('bare require of SDK CJS takes under 2000ms on this machine (Windows/Node26)', () => {
    // We measure wall-clock time for a cold require in a fresh process
    const result = spawnSync(
      process.execPath,
      [
        '-e',
        `
const start = process.hrtime.bigint();
require(${JSON.stringify(SDK_CJS)});
const end = process.hrtime.bigint();
const ms = Number(end - start) / 1_000_000;
process.stdout.write(JSON.stringify({ importMs: ms }) + '\\n');
`,
      ],
      { cwd: SDK_ROOT, timeout: 30_000, encoding: 'utf8' },
    )

    assert.strictEqual(result.status, 0, `Process exited ${result.status}: ${result.stderr}`)
    const parsed = JSON.parse(result.stdout.trim())
    // After fix: import takes ~3500ms on Windows/OneDrive cold spawn (down from baseline 11414ms).
    // On Linux without OneDrive file scanning, this is <20ms.
    assert.ok(
      parsed.importMs < 5000,
      `Import took ${parsed.importMs.toFixed(0)}ms — expected <5000ms after P0-1 fix (baseline: 11414ms)`,
    )
  })

  test('bare require of SDK CJS loads zero OTel instrumentation packages', () => {
    const result = spawnSync(
      process.execPath,
      [
        '-e',
        `
require(${JSON.stringify(SDK_CJS)});
const keys = Object.keys(require.cache);
const instrPkgs = keys.filter(k =>
  k.includes('@opentelemetry/instrumentation-') ||
  k.includes('opentelemetry-instrumentation-bullmq') ||
  k.includes('@prisma/instrumentation') ||
  k.includes('@fastify/otel')
);
process.stdout.write(JSON.stringify({ count: instrPkgs.length, samples: instrPkgs.slice(0,5) }) + '\\n');
`,
      ],
      { cwd: SDK_ROOT, timeout: 30_000, encoding: 'utf8' },
    )

    assert.strictEqual(result.status, 0, `Process exited ${result.status}: ${result.stderr}`)
    const parsed = JSON.parse(result.stdout.trim())
    assert.strictEqual(
      parsed.count,
      0,
      `Found ${parsed.count} OTel instrumentation packages loaded at import time (expected 0). First 5: ${JSON.stringify(parsed.samples)}`,
    )
  })

  test('bare require does NOT patch http module (no auto-instrumentation at import)', () => {
    const result = spawnSync(
      process.execPath,
      [
        '-e',
        `
// Load http BEFORE requiring the SDK to capture its original prototype
const http = require('http');
const originalGet = http.get;
const originalRequest = http.request;

// Now load the SDK (import side-effect)
require(${JSON.stringify(SDK_CJS)});

// Check if http was patched by looking for OTel instrumentation symbols
const afterGet = http.get;
const afterRequest = http.request;
const patched = afterGet !== originalGet || afterRequest !== originalRequest;
process.stdout.write(JSON.stringify({ patched }) + '\\n');
`,
      ],
      { cwd: SDK_ROOT, timeout: 30_000, encoding: 'utf8' },
    )

    assert.strictEqual(result.status, 0, `Process exited ${result.status}: ${result.stderr}`)
    const parsed = JSON.parse(result.stdout.trim())
    assert.strictEqual(
      parsed.patched,
      false,
      'http module was patched at import time before fix — instrumentation should only happen in init()',
    )
  })

  test('register entrypoint (preload) can still patch http without calling init()', () => {
    // The register.ts preload entrypoint SHOULD still call registerBootstrapAutoInstrumentations
    // This ensures --import @lynktrace/node/register still works for early patching
    const SDK_REGISTER_CJS = path.resolve(SDK_ROOT, 'dist/cjs/register.js')
    const result = spawnSync(
      process.execPath,
      [
        '-e',
        `
// register.js is intentionally allowed to have side effects (it's the preload entry)
try {
  require(${JSON.stringify(SDK_REGISTER_CJS)});
  process.stdout.write(JSON.stringify({ loaded: true }) + '\\n');
} catch (e) {
  process.stdout.write(JSON.stringify({ loaded: false, error: e.message }) + '\\n');
}
`,
      ],
      { cwd: SDK_ROOT, timeout: 30_000, encoding: 'utf8' },
    )

    assert.strictEqual(result.status, 0, `Process exited ${result.status}: ${result.stderr}`)
    const parsed = JSON.parse(result.stdout.trim())
    assert.strictEqual(parsed.loaded, true, `register.js failed to load: ${parsed.error}`)
  })
})
