// S06 — A background job logs the error and rethrows it (very common pattern).
// The crash must be reported as a FATAL event; is it suppressed by the deduplicator?
import { init } from '../../../dist/index.js'
import { opts } from './common.mjs'

await init(opts())

function runPaymentJob() {
  const err = new Error('S06 payment worker crashed')
  console.error('payment job failed:', err)
  throw err
}
setTimeout(runPaymentJob, 100)
setInterval(() => {}, 1000)
