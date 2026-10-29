// S13 — SIGTERM arrives while the pod is still starting (k8s rolling deploy). init() is in flight
// when shutdown() is called after AUDIT_SHUTDOWN_DELAY_MS. After both settle the SDK must be fully
// stopped: no process listeners, no console patches, no live handles, no unhandled rejections.
import * as sdk from '../../../dist/index.js'
import { API_KEY, opts, emit, sleep, snapshot } from './common.mjs'

const delay = Number(process.env.AUDIT_SHUTDOWN_DELAY_MS ?? '0')
const hostRejections = []
process.on('unhandledRejection', reason => hostRejections.push(String(reason?.message ?? reason)))
const baseline = { uncaught: process.listenerCount('uncaughtException'), rejection: process.listenerCount('unhandledRejection') }

const initPromise = sdk.init(opts()).then(
  r => (r ? 'config' : 'undefined'),
  e => `threw:${e.code ?? e.message}`,
)
await sleep(delay)
const shutdownResult = await sdk.shutdown(3000)
const initResult = await initPromise
await sleep(500)

const snap = snapshot(sdk)
emit({
  delay,
  initResult,
  shutdownCompleted: shutdownResult.completed,
  shutdownStepErrors: shutdownResult.stepErrors.map(s => s.step),
  extraUncaughtListeners: snap.uncaughtListeners - baseline.uncaught,
  extraRejectionListeners: snap.rejectionListeners - baseline.rejection,
  sigtermListeners: snap.sigtermListeners,
  initializedAfterShutdown: snap.initialized,
  consoleStillPatched: snap.consoleLogWrappedBySdk || snap.consoleErrorWrappedBySdk,
  hostRejections,
  activeResources: process.getActiveResourcesInfo().filter(r => r !== 'TTYWrap'),
})
// Do NOT call process.exit: the harness measures whether the process can exit on its own.
