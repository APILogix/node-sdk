// V07 — H3 follow-up. Host keeps running after an uncaught exception and later finishes its work
// and exits naturally (no explicit process.exit). What exit code does the orchestrator see?
import { opts } from './common.mjs'

process.on('uncaughtException', err => console.log('HOST_HANDLED:' + err.message))
if (process.env.AUDIT_WITH_SDK !== '0') {
  const { init, shutdown } = await import('../../../dist/index.js')
  await init(opts())
  setTimeout(() => { throw new Error('V07 recoverable error') }, 50)
  setTimeout(() => { void shutdown(2000) }, 1500) // host finishes and shuts down cleanly
} else {
  setTimeout(() => { throw new Error('V07 recoverable error') }, 50)
}
