// Shared helpers for audit scenarios (each scenario runs in its own child process).
export const API_KEY = process.env.AUDIT_API_KEY ?? 'opus-audit-key'
export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
// Every scenario keeps its offline queue in a private temp directory (never the user's real one).
export function opts(extra = {}) {
  const directory = process.env.AUDIT_QUEUE_DIR
  const { offlineQueue, ...rest } = extra
  return {
    apiKey: API_KEY,
    ...(directory ? { offlineQueue: { directory, ...(offlineQueue ?? {}) } } : {}),
    ...rest,
  }
}
export function emit(result) {
  process.stdout.write(`RESULT:${JSON.stringify(result)}\n`)
}
export function snapshot(sdk) {
  return {
    initialized: sdk.getHealth().initialized,
    uncaughtListeners: process.listenerCount('uncaughtException'),
    rejectionListeners: process.listenerCount('unhandledRejection'),
    sigtermListeners: process.listenerCount('SIGTERM'),
    consoleLogWrappedBySdk: Boolean(console.log[Symbol.for('lynktrace.logging-subsystem.wrapper')]),
    consoleErrorWrappedBySdk: Boolean(
      console.error[Symbol.for('lynktrace.global-errors.console-error-wrapper')] ||
      console.error[Symbol.for('lynktrace.logging-subsystem.wrapper')],
    ),
  }
}
