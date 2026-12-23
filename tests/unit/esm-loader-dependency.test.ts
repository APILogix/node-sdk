import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { registerEsmLoaderHooks, isEsmLoaderHookRegistered } from '../../src/instrumentation/esm-loader.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
// Works both from src/tests/unit and dist-tests/tests/unit
const REPO_ROOT = path.resolve(HERE, '..', '..', '..')

describe('Item A (#16): import-in-the-middle direct dependency & ESM loader resolution', () => {
  it('declares import-in-the-middle directly in package.json dependencies', () => {
    const pkgPath = path.join(REPO_ROOT, 'package.json')
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { dependencies?: Record<string, string> }
    const range = pkg.dependencies?.['import-in-the-middle']
    assert.equal(typeof range, 'string', 'import-in-the-middle must be declared in dependencies (not transitive only)')
    assert.match(range!, /^\^?\d+\.\d+\.\d+/, `expected compatible semver range, got: ${range}`)
  })

  it('resolves import-in-the-middle loader entrypoints and registers hooks without missing-module errors', () => {
    const req = createRequire(import.meta.url)
    const regHooksPath = req.resolve('import-in-the-middle/register-hooks.mjs')
    const hookPath = req.resolve('import-in-the-middle/hook.mjs')
    assert.ok(regHooksPath.includes('import-in-the-middle'))
    assert.ok(hookPath.includes('import-in-the-middle'))

    assert.equal(registerEsmLoaderHooks(), true)
    assert.equal(isEsmLoaderHookRegistered(), true)
  })
})
