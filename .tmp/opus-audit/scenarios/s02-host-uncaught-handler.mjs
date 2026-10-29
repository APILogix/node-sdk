// S02 — Host app already owns process.on('uncaughtException') and chooses to keep running.
// Node semantics: when any listener exists the process survives. Does the SDK preserve that?
import { API_KEY, opts, emit } from './common.mjs'

process.on('uncaughtException', err => {
  console.log('HOST_HANDLED:' + err.message)
})

if (process.env.AUDIT_WITH_SDK !== '0') {
  const { init } = await import('../../../dist/index.js')
  await init(opts())
}

const startedAt = Date.now()
setTimeout(() => { throw new Error('S02 recoverable background error') }, 50)
const heartbeat = setInterval(() => {}, 1000)
setTimeout(() => {
  emit({ survivedMs: Date.now() - startedAt })
  console.log('SURVIVED')
  clearInterval(heartbeat)
  process.exit(0)
}, 3000)
