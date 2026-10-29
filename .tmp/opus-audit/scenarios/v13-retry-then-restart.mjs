// V13 — new risk from the C5 fix. persistOnFailure() now writes failed batches with flushSync(),
// which does not record eventIds in persistedIds, so discard() after a successful retry may not
// remove them from disk. Phase "outage": first send fails (503), retry succeeds, clean shutdown.
// Phase "restart": next start — are the already-delivered events replayed again?
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { init, captureException, flush, shutdown } from '../../../dist/index.js'
import { opts, emit, sleep } from './common.mjs'

const directory = process.env.AUDIT_QUEUE_DIR
await init(opts())
if (process.env.AUDIT_PHASE === 'outage') {
  for (let i = 0; i < 3; i++) captureException(new Error(`V13 outage error ${i}`))
  await sleep(3500) // first attempt 503, retry ~500 ms later succeeds
  await flush()
  const files = readdirSync(directory).filter(f => f.endsWith('.ndjson'))
  const linesOnDisk = files.reduce((n, f) => n + readFileSync(join(directory, f), 'utf8').split('\n').filter(Boolean).length, 0)
  await shutdown(3000)
  emit({ phase: 'outage', linesOnDiskAfterSuccessfulRetry: linesOnDisk })
  process.exit(0)
} else {
  await sleep(2000)
  await flush()
  await sleep(300)
  emit({ phase: 'restart' })
  process.exit(0)
}
