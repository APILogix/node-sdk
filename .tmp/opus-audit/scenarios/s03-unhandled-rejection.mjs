// S03 — Unhandled promise rejection. Node >= 15 default (--unhandled-rejections=throw) crashes
// the process. Does installing the SDK silently change that host behaviour?
import { API_KEY, opts, emit } from './common.mjs'

if (process.env.AUDIT_WITH_SDK !== '0') {
  const { init } = await import('../../../dist/index.js')
  await init(opts())
}

// A missing `await` on a failing DB call — the classic production bug.
Promise.reject(new Error('S03 unhandled db failure'))

setTimeout(() => {
  emit({ stillRunning: true })
  console.log('STILL_RUNNING_AFTER_REJECTION')
  process.exit(0)
}, 1500)
