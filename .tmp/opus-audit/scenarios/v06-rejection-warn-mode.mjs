// V06 — H4 follow-up. The fix rethrows unhandled rejections when the SDK is the only listener.
// Run under --unhandled-rejections=warn (the operator explicitly chose "do not crash").
import { opts, emit } from './common.mjs'

if (process.env.AUDIT_WITH_SDK !== '0') {
  const { init } = await import('../../../dist/index.js')
  await init(opts())
}
Promise.reject(new Error('V06 rejection in warn mode'))
setTimeout(() => {
  emit({ stillRunning: true })
  console.log('STILL_RUNNING')
  process.exit(0)
}, 1500)
