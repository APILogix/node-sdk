// V08 — H5 follow-up. The SDK now does nothing on SIGTERM when the host has a handler. The host
// drains for 1.5 s and calls process.exit(0) itself (the usual pattern). Telemetry captured during
// the drain sits in a route whose flush interval is 5 s (production default for events).
import { readdirSync } from 'node:fs'
import { init, captureMessage } from '../../../dist/index.js'
import { opts } from './common.mjs'

process.on('SIGTERM', () => {
  setTimeout(() => captureMessage('V08 drain-time message', 'warning'), 300)
  setTimeout(() => {
    process.stdout.write(`RESULT:${JSON.stringify({ queueFilesAtExit: readdirSync(process.env.AUDIT_QUEUE_DIR) })}\n`)
    process.exit(0)
  }, 1500)
})
await init(opts())
setTimeout(() => process.emit('SIGTERM', 'SIGTERM'), 200)
setInterval(() => {}, 1000)
