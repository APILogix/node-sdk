// Opus audit harness: runs each production scenario in an isolated child process against a mock
// backend, then reports what the host process did and what actually reached the backend.
// Usage: node .tmp/opus-audit/run.mjs [scenarioIdPrefix ...]
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, rmSync, writeFileSync, readdirSync, readFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { startMockBackend } from './mock-backend.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const sdkRoot = join(here, '..', '..')
const queuesRoot = join(here, 'queues')
const API_KEY = 'opus-audit-key'
const FEATURES_HTTP = { configPatch: { features: { tracing: true, requestCapture: true } } }
const FEATURES_LOGGING = { configPatch: { features: { logging: true } } }

const messages = (events, needle) => events.filter(e => String(e.message ?? '').includes(needle))

const scenarios = [
  {
    id: 'S01', title: 'Baseline uncaught exception', file: 's01-baseline-crash.mjs',
    evaluate: ({ run, backend }) => ({
      exitCode: run.code,
      fatalDelivered: messages(backend.events('errors'), 'S01').filter(e => e.severity === 'fatal').length,
      durationMs: run.durationMs,
    }),
  },
  {
    id: 'S02-control', title: 'Host uncaughtException handler, NO SDK', file: 's02-host-uncaught-handler.mjs', env: { AUDIT_WITH_SDK: '0' },
    evaluate: ({ run }) => ({ exitCode: run.code, survived: run.stdout.includes('SURVIVED') }),
  },
  {
    id: 'S02', title: 'Host uncaughtException handler, WITH SDK', file: 's02-host-uncaught-handler.mjs',
    evaluate: ({ run, backend }) => ({
      exitCode: run.code,
      survived: run.stdout.includes('SURVIVED'),
      hostHandlerRan: run.stdout.includes('HOST_HANDLED'),
      killedAfterMs: run.durationMs,
      fatalDelivered: messages(backend.events('errors'), 'S02').length,
    }),
  },
  {
    id: 'S03-control', title: 'Unhandled rejection, NO SDK', file: 's03-unhandled-rejection.mjs', env: { AUDIT_WITH_SDK: '0' },
    evaluate: ({ run }) => ({ exitCode: run.code, keptRunning: run.stdout.includes('STILL_RUNNING') }),
  },
  {
    id: 'S03', title: 'Unhandled rejection, WITH SDK', file: 's03-unhandled-rejection.mjs',
    evaluate: ({ run, backend }) => ({
      exitCode: run.code,
      keptRunning: run.stdout.includes('STILL_RUNNING'),
      rejectionEventsDelivered: messages(backend.events('errors'), 'S03').length,
    }),
  },
  {
    id: 'S04', title: 'SIGTERM with 1 host graceful-drain listener', file: 's04-sigterm-host-drain.mjs', env: { AUDIT_HOST_LISTENERS: '1' },
    evaluate: ({ run, backend }) => ({
      exitCode: run.code,
      hostDrainCompleted: run.stdout.includes('HOST_DRAIN_COMPLETE'),
      exitAtMs: run.results.find(r => 'exitAtMs' in r)?.exitAtMs,
      drainErrorDelivered: messages(backend.events('errors'), 'S04').length,
    }),
  },
  {
    id: 'S04b', title: 'SIGTERM with 2 host listeners', file: 's04-sigterm-host-drain.mjs', env: { AUDIT_HOST_LISTENERS: '2' },
    evaluate: ({ run, backend }) => ({
      exitCode: run.code,
      hostDrainCompleted: run.stdout.includes('HOST_DRAIN_COMPLETE'),
      drainErrorDelivered: messages(backend.events('errors'), 'S04').length,
    }),
  },
  ...[['S05', '0', 'flush() concurrent with capture (sync pipeline)'], ['S05b', '1', 'flush() concurrent with capture (async beforeSend)']].map(([id, asyncHook, title]) => ({
    id, title, file: 's05-flush-concurrent.mjs', env: { AUDIT_ASYNC_HOOK: asyncHook }, timeoutMs: 20_000,
    evaluate: ({ run, backend }) => {
      const r = run.results[0] ?? {}
      return { ...r, deliveredToBackend: messages(backend.events('events'), 'S05').length }
    },
  })),
  {
    id: 'S06', title: 'console.error(err) then throw err', file: 's06-fatal-dedup.mjs',
    evaluate: ({ run, backend }) => {
      const evs = messages(backend.events('errors'), 'S06 payment worker crashed')
      return {
        exitCode: run.code,
        errorEvents: evs.map(e => ({ severity: e.severity, mechanism: e.mechanism, handled: e.handled })),
        fatalDelivered: evs.filter(e => e.severity === 'fatal').length,
      }
    },
  },
  {
    id: 'S07', title: 'Recurring error, 400ms dedup window, every 250ms', file: 's07-dedup-sliding.mjs',
    evaluate: ({ run, backend }) => ({ ...(run.results[0] ?? {}), delivered: messages(backend.events('errors'), 'S07').length }),
  },
  {
    id: 'S08', title: 'beforeSend privacy guard throws / is slow', file: 's08-beforesend-fail-open.mjs',
    evaluate: ({ backend }) => {
      const evs = backend.events('errors')
      return {
        guardThrewButSent: messages(evs, 'S08-A').length,
        slowNullButSent: messages(evs, 'S08-B').length,
        normalSent: messages(evs, 'S08-C').length,
      }
    },
  },
  {
    id: 'S09', title: 'Fastify 200 OK body with `message`', file: 's09-fastify-200-message.mjs', backend: FEATURES_HTTP, timeoutMs: 30_000,
    evaluate: ({ run, backend }) => ({
      statuses: run.results[0]?.statuses,
      falseErrorEvents: backend.events('errors').filter(e => ['User created', 'healthy'].includes(String(e.message))).length,
    }),
  },
  {
    id: 'S10', title: 'Express one thrown error', file: 's10-express-double-capture.mjs', backend: FEATURES_HTTP, timeoutMs: 30_000,
    evaluate: ({ run, backend }) => {
      const evs = messages(backend.events('errors'), 'S10 inventory service timeout')
      return {
        httpStatus: run.results[0]?.status,
        errorEventsForOneException: evs.length,
        mechanisms: evs.map(e => e.mechanism),
        messageHeads: evs.map(e => String(e.message).split('\n')[0].slice(0, 60)),
      }
    },
  },
  {
    id: 'S11-html502', title: 'Control plane HTML 502 once, then healthy', file: 's11-control-plane-outage.mjs',
    backend: { initPlan: ['html502', 'ok'] }, env: { NODE_ENV: 'development', LYNKTRACE_TEST_RECOVERY_DELAY_MS: '200' },
    evaluate: ({ run, backend }) => ({ ...(run.results[0] ?? {}), initRequests: backend.initCalls }),
  },
  {
    id: 'S11-json503', title: 'Control plane JSON 503 once, then healthy', file: 's11-control-plane-outage.mjs',
    backend: { initPlan: ['json503', 'ok'] }, env: { NODE_ENV: 'development', LYNKTRACE_TEST_RECOVERY_DELAY_MS: '200' },
    evaluate: ({ run, backend }) => ({ ...(run.results[0] ?? {}), initRequests: backend.initCalls }),
  },
  {
    id: 'S12', title: 'Second init() without apiKey while running', file: 's12-invalid-second-init.mjs', backend: FEATURES_LOGGING,
    evaluate: ({ run, backend }) => ({
      ...(run.results[0] ?? {}),
      beforeDelivered: messages(backend.events('errors'), 'S12 before').length,
      afterDelivered: messages(backend.events('errors'), 'S12 after').length,
    }),
  },
  ...[0, 10, 25, 45, 60, 80, 120, 200, 400].map(delay => ({
    id: `S13-${delay}ms`, title: `shutdown() ${delay}ms into init()`, file: 's13-shutdown-during-startup.mjs',
    backend: { initDelayMs: 40, configPatch: { features: { tracing: true, requestCapture: true, logging: true, metrics: true } } },
    env: { AUDIT_SHUTDOWN_DELAY_MS: String(delay) }, timeoutMs: 15_000,
    evaluate: ({ run }) => ({ ...(run.results[0] ?? {}), exitedNaturally: !run.timedOut, exitCode: run.code, totalMs: run.durationMs }),
  })),
  {
    id: 'S14', title: 'Scrubber cost on attacker-shaped messages', file: 's14-redos-scrubber.mjs', timeoutMs: 120_000,
    evaluate: ({ run }) => run.results[0] ?? { timedOut: run.timedOut },
  },
  {
    id: 'S15', title: 'Fake stack frame in error message', file: 's15-stack-injection.mjs',
    evaluate: ({ backend }) => {
      const evs = messages(backend.events('errors'), 'Invalid username')
      const json = JSON.stringify(evs)
      return {
        errorEvents: evs.length,
        injectedFrameParsed: evs.some(e => Array.isArray(e.stack) && e.stack.some(f => String(f.filename).includes('prod-secrets.js'))),
        secretFileContentsShipped: json.includes('CANARY_SOURCE_LEAK_9f3a'),
      }
    },
  },
  {
    id: 'S16', title: 'configTtlSeconds = 30 days', file: 's16-ttl-overflow.mjs',
    backend: { configPatch: { runtime: { configTtlSeconds: 2_592_000 } } },
    evaluate: ({ run, backend }) => ({ sdkConfigRequestsIn3s: backend.configCalls, warnings: run.results[0]?.warnings }),
  },
  { id: 'S17', title: 'Crash while ingest backend is hung, then restart', special: 'crashThenRestart' },
  { id: 'S18', title: 'Restart with 20k queued events during busy startup', special: 'replayTimeout' },
  {
    id: 'S19', title: 'console.error after shutdown / re-init (errors+logging on)', file: 's19-console-error-after-shutdown.mjs',
    backend: FEATURES_LOGGING, timeoutMs: 30_000,
    evaluate: ({ run }) => ({ ...(run.results[0] ?? {}), exitCode: run.code, stderrTail: run.stderr.split('\n').filter(l => /RangeError|Maximum call stack/.test(l)).slice(0, 2) }),
  },
  {
    id: 'S20', title: 'HTTP 429 back-off before and after re-init', file: 's20-quota-after-reinit.mjs',
    backend: { routeModes: { errors: '429' } }, timeoutMs: 40_000,
    evaluate: ({ run }) => ({ ...(run.results.at(-1) ?? {}), exitCode: run.code }),
  },

  // ─── Fix-verification scenarios (target gaps in the applied fixes) ───────────
  {
    id: 'V01', title: 'C7 bypass: add 2 dots / 10 digits; fallback sanitizer', file: 'v01-redos-bypass.mjs', timeoutMs: 120_000,
    evaluate: ({ run }) => run.results[0] ?? { timedOut: run.timedOut },
  },
  {
    id: 'V02', title: 'C8 bypass: neutral file, rewritten message, custom error name', file: 'v02-stack-injection-bypass.mjs', timeoutMs: 30_000,
    evaluate: ({ run, backend }) => {
      const evs = backend.events('errors')
      const byCase = Object.fromEntries(['A', 'B', 'C', 'D', 'E'].map(k => {
        const e = evs.find(x => String(x.message).includes(`V02-${k}`))
        return [k, e ? {
          injectedFrameParsed: Array.isArray(e.stack) && e.stack.some(f => String(f.filename).includes('database.js')),
          fileContentsShipped: JSON.stringify(e).includes('CANARY_DB_PASSWORD_7c1e'),
        } : 'not delivered']
      }))
      return { ...byCase, stackHeaders: run.results[0]?.stackHeaders }
    },
  },
  { id: 'V03', title: 'C4 race: replay outlives timeout, finishes before slow activation', special: 'replayRace' },
  ...[['V04-default', undefined], ['V04-100ms', '100'], ['V04-500ms', '500']].map(([id, crashTimeout]) => ({
    id, title: `C5 crash persistence, crashTimeoutMs=${crashTimeout ?? 'default 2000'}`, special: 'crashThenRestart', crashTimeout,
  })),
  ...[['V05', '0'], ['V05b', '1']].map(([id, thirdParty]) => ({
    id, title: `C6 console.error after re-init${thirdParty === '1' ? ' (third-party wrapper)' : ''}`, file: 'v05-console-reinit-precise.mjs',
    backend: FEATURES_LOGGING, env: { AUDIT_THIRD_PARTY: thirdParty }, timeoutMs: 60_000,
    evaluate: ({ run, backend }) => ({
      ...(run.results[0] ?? { timedOut: run.timedOut }),
      exitCode: run.code,
      afterReinitErrorEvents: backend.events('errors').filter(e => String(e.message).includes('V05_AFTER_REINIT')).length,
    }),
  })),
  {
    id: 'V05c', title: 'C6: what really reaches stderr after re-init', file: 'v05c-console-reinit-real-stderr.mjs',
    backend: FEATURES_LOGGING, timeoutMs: 60_000,
    evaluate: ({ run }) => ({
      ...(run.results[0] ?? { timedOut: run.timedOut }),
      linesActuallyPrinted: [0, 1, 2].map(i => run.stderr.split('\n').filter(l => l.includes(`V05C_AFTER_REINIT_${i}`)).length),
      exitCode: run.code,
    }),
  },
  {
    id: 'V06-control', title: 'H4: --unhandled-rejections=warn, NO SDK', file: 'v06-rejection-warn-mode.mjs',
    env: { AUDIT_WITH_SDK: '0' }, nodeArgs: ['--unhandled-rejections=warn'],
    evaluate: ({ run }) => ({ exitCode: run.code, keptRunning: run.stdout.includes('STILL_RUNNING') }),
  },
  {
    id: 'V06', title: 'H4: --unhandled-rejections=warn, WITH SDK', file: 'v06-rejection-warn-mode.mjs', nodeArgs: ['--unhandled-rejections=warn'],
    evaluate: ({ run }) => ({ exitCode: run.code, keptRunning: run.stdout.includes('STILL_RUNNING') }),
  },
  {
    id: 'V07-control', title: 'H3: host survives then exits naturally, NO SDK', file: 'v07-host-survives-exitcode.mjs', env: { AUDIT_WITH_SDK: '0' },
    evaluate: ({ run }) => ({ exitCode: run.code, hostHandled: run.stdout.includes('HOST_HANDLED') }),
  },
  {
    id: 'V07', title: 'H3: host survives then exits naturally, WITH SDK', file: 'v07-host-survives-exitcode.mjs',
    evaluate: ({ run }) => ({ exitCode: run.code, hostHandled: run.stdout.includes('HOST_HANDLED') }),
  },
  {
    id: 'V08', title: 'H5: host SIGTERM drain + process.exit, 5 s events route', file: 'v08-sigterm-host-exit-loses-batch.mjs',
    backend: { configPatch: { transport: { routes: { events: { flushIntervalMs: 5000 } } } } },
    evaluate: ({ run, backend }) => ({
      exitCode: run.code,
      drainMessageDelivered: messages(backend.events('events'), 'V08').length,
      queueFilesAtExit: run.results[0]?.queueFilesAtExit,
    }),
  },
  {
    id: 'V09', title: 'C3: invalid init() while first init() in flight', file: 'v09-invalid-init-during-init.mjs',
    backend: { initDelayMs: 300 },
    evaluate: ({ run, backend }) => ({ ...(run.results[0] ?? {}), afterDelivered: messages(backend.events('errors'), 'V09').length }),
  },
  {
    id: 'V10', title: 'H6 trade-off: 150 ms beforeSend that ALLOWS events', file: 'v10-slow-beforesend-allow.mjs',
    evaluate: ({ backend }) => ({ captured: 5, delivered: messages(backend.events('errors'), 'V10').length }),
  },
  {
    id: 'V12', title: 'H8 follow-up: Fastify 404 / 401 / 422 client errors', file: 'v12-fastify-4xx.mjs', backend: FEATURES_HTTP, timeoutMs: 30_000,
    evaluate: ({ run, backend }) => ({
      statuses: run.results[0]?.statuses,
      clientErrorsReportedAsExceptions: backend.events('errors').map(e => `${e.statusCode ?? '?'} ${String(e.message).slice(0, 40)}`),
    }),
  },
  { id: 'V13', title: 'New risk: failed-then-retried events replayed again on restart', special: 'retryThenRestart' },
  {
    id: 'V14', title: 'Regression: fatal crash while in 429 back-off', file: 'v14-crash-while-rate-limited.mjs',
    backend: { failFirst: { errors: 1 }, failFirstMode: '429' }, timeoutMs: 20_000,
    evaluate: ({ run, backend, queueDir }) => ({
      exitCode: run.code,
      quotaBeforeCrash: run.results[0]?.quotaBeforeCrash,
      fatalPersistedToDisk: readdirSync(queueDir).filter(f => f.endsWith('.ndjson'))
        .some(f => readFileSync(join(queueDir, f), 'utf8').includes('V14 fatal crash')),
      fatalDeliveredBeforeExit: backend.events('errors').filter(e => String(e.message).includes('V14 fatal') && e.severity === 'fatal').length,
      crashDurationMs: run.durationMs,
    }),
  },
  {
    id: 'V11', title: 'Dedup entry left behind when an eventProcessor drops', file: 'v11-dedup-processor-drop.mjs',
    evaluate: ({ backend }) => ({ captures: 2, firstDroppedByProcessor: true, delivered: messages(backend.events('errors'), 'V11').length }),
  },
]

function prefillQueue(queueDir, total, prefix) {
  const hash8 = createHash('sha256').update(API_KEY).digest('hex').slice(0, 8)
  const now = Date.now()
  const lines = []
  for (let i = 0; i < total; i++) {
    lines.push(JSON.stringify({
      event: { type: 'error', message: `${prefix} ${i}`, name: 'Error', severity: 'error', handled: true, fingerprint: `${prefix}-${i}`, eventId: randomUUID(), timestamp: now - 60_000 },
      persistedAt: now - 60_000,
    }))
  }
  writeFileSync(join(queueDir, `lynktrace-events-${hash8}-4194301.ndjson`), lines.join('\n') + '\n')
}

function runChild(file, env, timeoutMs, nodeArgs = []) {
  return new Promise(resolve => {
    const startedAt = Date.now()
    const childEnv = { ...process.env, NODE_ENV: 'production', ...env }
    for (const key of ['LYNKTRACE_API_KEY', 'PULSE_API_KEY', 'PULSE_KEY']) delete childEnv[key]
    const child = spawn(process.execPath, [...nodeArgs, join(here, 'scenarios', file)], { cwd: sdkRoot, env: childEnv })
    let stdout = ''
    let stderr = ''
    let timedOut = false
    child.stdout.on('data', d => { stdout += d })
    child.stderr.on('data', d => { stderr += d })
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL') }, timeoutMs)
    child.on('close', code => {
      clearTimeout(timer)
      const results = stdout.split('\n').filter(l => l.startsWith('RESULT:')).map(l => {
        try { return JSON.parse(l.slice('RESULT:'.length)) } catch { return { unparsable: l } }
      })
      resolve({ code, stdout, stderr, timedOut, durationMs: Date.now() - startedAt, results })
    })
  })
}

function freshQueueDir(id) {
  const dir = join(queuesRoot, id)
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  return dir
}

async function runScenario(backend, scenario) {
  const queueDir = freshQueueDir(scenario.id)
  const baseEnv = { LYNKTRACE_ENDPOINT: backend.origin, AUDIT_API_KEY: API_KEY, AUDIT_QUEUE_DIR: queueDir }

  if (scenario.special === 'retryThenRestart') {
    backend.configure({ failFirst: { errors: 1 } })
    const outage = await runChild('v13-retry-then-restart.mjs', { ...baseEnv, AUDIT_PHASE: 'outage' }, 20_000)
    const deliveredDuringOutagePhase = messages(backend.events('errors'), 'V13 outage error').length
    backend.configure({})
    const restart = await runChild('v13-retry-then-restart.mjs', { ...baseEnv, AUDIT_PHASE: 'restart' }, 20_000)
    return {
      capturedOnce: 3,
      deliveredDuringOutagePhase,
      linesOnDiskAfterSuccessfulRetry: outage.results[0]?.linesOnDiskAfterSuccessfulRetry,
      replayedAgainOnRestart: messages(backend.events('errors'), 'V13 outage error').length,
      exitCodes: [outage.code, restart.code],
    }
  }

  if (scenario.special === 'replayRace') {
    prefillQueue(queueDir, 20_000, 'V03 queued event')
    backend.configure({})
    const run = await runChild('v03-replay-race.mjs', baseEnv, 40_000)
    const r = run.results[0] ?? {}
    return {
      queuedOnDisk: 20_000,
      filesBefore: r.filesBefore,
      filesAfter: r.filesAfter,
      deliveredToBackend: messages(backend.events('errors'), 'V03 queued event').length,
      exitCode: run.code,
    }
  }

  if (scenario.special === 'crashThenRestart') {
    backend.configure({ routeModes: { errors: 'hang' }, routeTimeoutMs: 5_000 })
    const crashEnv = { ...baseEnv, AUDIT_PHASE: 'crash', ...(scenario.crashTimeout ? { AUDIT_CRASH_TIMEOUT: scenario.crashTimeout } : {}) }
    const crash = await runChild('s17-crash-backend-hang.mjs', crashEnv, 15_000)
    const filesAfterCrash = readdirSync(queueDir)
    backend.configure({})
    const restart = await runChild('s17-crash-backend-hang.mjs', { ...baseEnv, AUDIT_PHASE: 'restart' }, 15_000)
    return {
      crashExitCode: crash.code,
      crashDurationMs: crash.durationMs,
      filesInQueueAfterCrash: filesAfterCrash,
      fatalReplayedOnRestart: messages(backend.events('errors'), 'S17').length,
    }
  }

  if (scenario.special === 'replayTimeout') {
    const hash8 = createHash('sha256').update(API_KEY).digest('hex').slice(0, 8)
    const deadPid = 4_194_301
    const total = 20_000
    const now = Date.now()
    const lines = []
    for (let i = 0; i < total; i++) {
      lines.push(JSON.stringify({
        event: { type: 'error', message: `S18 queued event ${i}`, name: 'Error', severity: 'error', handled: true, fingerprint: `s18-${i}`, eventId: randomUUID(), timestamp: now - 60_000 },
        persistedAt: now - 60_000,
      }))
    }
    writeFileSync(join(queueDir, `lynktrace-events-${hash8}-${deadPid}.ndjson`), lines.join('\n') + '\n')
    backend.configure({})
    const run = await runChild('s18-replay-timeout-loss.mjs', baseEnv, 40_000)
    const r = run.results[0] ?? {}
    return {
      queuedOnDisk: total,
      filesBefore: r.filesBefore,
      filesAfter: r.filesAfter,
      deliveredToBackend: messages(backend.events('errors'), 'S18 queued event').length,
      replayTimedOutInLogs: /replay timed out/i.test(run.stdout + run.stderr),
      exitCode: run.code,
    }
  }

  backend.configure(scenario.backend ?? {})
  const run = await runChild(scenario.file, { ...baseEnv, ...(scenario.env ?? {}) }, scenario.timeoutMs ?? 12_000, scenario.nodeArgs ?? [])
  const outcome = scenario.evaluate({ run, backend, queueDir })
  if (process.env.AUDIT_VERBOSE) outcome._stderr = run.stderr.slice(-1500)
  return outcome
}

const filters = process.argv.slice(2)
const selected = filters.length ? scenarios.filter(s => filters.some(f => s.id.startsWith(f))) : scenarios
const backend = await startMockBackend()
const report = []
for (const scenario of selected) {
  const t0 = Date.now()
  let outcome
  try { outcome = await runScenario(backend, scenario) } catch (e) { outcome = { harnessError: String(e?.stack ?? e) } }
  report.push({ id: scenario.id, title: scenario.title, ms: Date.now() - t0, outcome })
  console.log(`${scenario.id.padEnd(12)} ${scenario.title}\n             ${JSON.stringify(outcome)}`)
}
await backend.close()
writeFileSync(join(here, 'report.json'), JSON.stringify({ node: process.version, platform: process.platform, at: new Date().toISOString(), report }, null, 2))
if (existsSync(queuesRoot)) rmSync(queuesRoot, { recursive: true, force: true })
