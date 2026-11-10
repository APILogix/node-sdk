/**
 * Measures init() time against a running mock server.
 * Usage: node audit/measure-init.mjs <delayLabel>
 * Outputs JSON: { label, wallClockMs, settled }
 */
import { createRequire } from 'module'
const require = createRequire(import.meta.url)

const label = process.argv[2] ?? 'unknown'
const start = Date.now()

let settled = false
let wallClockMs = -1

const timeoutHandle = setTimeout(() => {
  if (!settled) {
    wallClockMs = Date.now() - start
    process.stdout.write(JSON.stringify({ label, wallClockMs, settled: false, reason: 'outer-timeout-15s' }) + '\n')
    process.exit(0)
  }
}, 15_000)
timeoutHandle.unref()

try {
  // Use CJS require for deterministic module load order
  const sdk = require('../dist/cjs/index.js')
  await sdk.init({ apiKey: 'test-key-1234567890' })
  settled = true
  wallClockMs = Date.now() - start
  process.stdout.write(JSON.stringify({ label, wallClockMs, settled: true }) + '\n')
} catch (err) {
  settled = true
  wallClockMs = Date.now() - start
  process.stdout.write(JSON.stringify({ label, wallClockMs, settled: true, error: err?.message ?? String(err) }) + '\n')
}
process.exit(0)
