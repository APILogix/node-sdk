/**
 * @lynktrace/node — Enterprise observability SDK for Node.js.
 *
 * This file is the public API contract. Every symbol exported here is part
 * of the supported surface and follows semver.
 *
 * Internal engines (ConfigManager, KillswitchEngine, FeatureController,
 * SamplingEngine, LimitsEngine, SecurityScrubber, TransportRouter, etc.)
 * are deliberately NOT exported from this module. They are available via
 * the explicit, no-stability-guarantee sub-path:
 *
 *     import { KillswitchEngine } from '@lynktrace/node/internals'
 *
 * Typical usage:
 *
 *     import { init, captureException, lynktraceMiddleware } from '@lynktrace/node'
 *
 *     await init({ apiKey: process.env.LYNKTRACE_API_KEY ?? process.env.PULSE_API_KEY! })
 *     app.use(lynktraceMiddleware())
 */

import { createRequire } from 'node:module'
import { requireWithDiagnostics } from './utils/lazy-require.js'
const _req = createRequire(import.meta.url)

export { init } from './core/init.js'
export { BACKEND_BASE_URL } from './constants/defaults.js'
import { init } from './core/init.js'
import { flush, shutdown, emergencyFlush } from './core/lifecycle.js'
import { captureException } from './capture/captureException.js'
import { captureRequest } from './capture/captureRequest.js'
import { captureMessage } from './capture/captureMessage.js'
import { captureEvent } from './capture/captureEvent.js'
import { captureMetric } from './capture/captureMetric.js'
import { captureLog } from './capture/captureLog.js'
import { startProfile, stopProfile, startHeapProfile, stopHeapProfile } from './capture/captureProfile.js'
import { addBreadcrumb, getTraceId, getSpanId } from './core/context.js'
import { setUser, setTag, setTags, setContext } from './core/scope.js'
import {
  startSpan,
  withSpan,
  withSpanSync,
  withBackgroundSpan,
  startBackgroundSpan,
  trace,
  wrap,
} from './tracing/tracer.js'
import {
  incrementCounter,
  setGauge,
  recordHistogram,
  addUpDownCounter,
} from './capture/captureMetric.js'
import { startDbSpan, withDbSpan, withDbSpanSync } from './tracing/db-span.js'
import { lynktraceMiddleware, lynktraceExpressErrorHandler, expressErrorHandler } from './instrumentation/express.js'
import { lynktraceFastifyPlugin } from './instrumentation/fastify.js'
import { LynkTraceDrizzleLogger } from './instrumentation/drizzle.js'
import { wrapHandler } from './serverless/index.js'
import type { SDKInitOptions, RemoteConfigResponse } from './types/config.js'

// Bootstrap auto-instrumentation is intentionally NOT called here.
// It is called only from:
//   1. init() in src/core/init.ts (after config is validated)
//   2. src/register.ts (the --import @lynktrace/node/register preload entry)
// This keeps the main import side-effect-free (P0-1).

// ─── Lifecycle ──────────────────────────────────────────────────────────────

export { flush, shutdown, emergencyFlush } from './core/lifecycle.js'
export { wrapHandler } from './serverless/index.js'
export type { ServerlessHandler, ServerlessHandlerOptions } from './serverless/index.js'
export { getConfig } from './core/config.js'
export { SDKError } from './core/errors.js'
export { SDK_NAME, SDK_VERSION } from './constants/version.js'
export type { ResourceContext, ResourceValue } from './utils/resource-context.js'
/** Safe immutable deployment snapshot; empty before successful resource initialization. */
export function getResourceContext(): import('./utils/resource-context.js').ResourceContext {
  return client.initialized ? client.resource ?? Object.freeze({}) : Object.freeze({})
}

// ─── Capture (the canonical event API) ──────────────────────────────────────

export { captureException } from './capture/captureException.js'
export { captureRequest } from './capture/captureRequest.js'
export { captureMessage } from './capture/captureMessage.js'
export { captureEvent } from './capture/captureEvent.js'
export { captureCronCheckIn } from './capture/captureCronCheckIn.js'
export type { CronCheckInOptions } from './capture/captureCronCheckIn.js'
export { captureLog } from './capture/captureLog.js'
export type { CaptureLogLevel } from './capture/captureLog.js'
export { startProfile, stopProfile, startHeapProfile, stopHeapProfile } from './capture/captureProfile.js'
export { cpuMonitor } from './utils/cpu-monitor.js'
export { StorageDetector } from './utils/storage-detector.js'
export { gpuMonitor } from './utils/gpu-monitor.js'
export { generateId, generateShortId, isValidUUID, isValidUUIDv7, extractTimestampFromUUIDv7 } from './utils/uuid.js'
export {
  captureMetric,
  incrementCounter,
  setGauge,
  recordHistogram,
  addUpDownCounter,
} from './capture/captureMetric.js'
export type { EventReceipt } from './core/event-receipt.js'

// ─── Context & breadcrumbs ──────────────────────────────────────────────────

export { addBreadcrumb, getRequestContext, getTraceId, getSpanId, withContext, createContextStore, bindContext } from './core/context.js'
export type { ContextStore } from './core/context.js'

// ─── Scope management ──────────────────────────────────────────────────────

export {
  setUser,
  setTag,
  setTags,
  removeTag,
  setExtra,
  setExtras,
  removeExtra,
  setContext,
  getScopeData,
  clearScope,
  withScope,
} from './core/scope.js'
export type { User, ScopeData } from './core/scope.js'

// ─── Tracing (manual span APIs) ─────────────────────────────────────────────

export {
  startSpan,
  withSpan,
  withSpanSync,
  withBackgroundSpan,
  startBackgroundSpan,
  trace,
  wrap,
  getActiveBackgroundSpanCount,
  getActiveSpan,
  flushTracer,
} from './tracing/tracer.js'
export { startDbSpan, withDbSpan, withDbSpanSync } from './tracing/db-span.js'
export { extractTraceContext, injectTraceContext } from './tracing/context-propagation.js'
export type { DbSpanOptions, DbSystem } from './tracing/db-span.js'
export { LynkTraceSpan } from './tracing/span.js'
export type { SpanStatus, SpanKindName, SpanOptions, SpanLink } from './tracing/span.js'
export type { BackgroundSpanOptions } from './tracing/tracer.js'

// ─── Framework instrumentation ──────────────────────────────────────────────

export { lynktraceMiddleware, lynktraceExpressErrorHandler, expressErrorHandler, instrumentExpress } from './instrumentation/express.js'
export type { LynkTraceExpressOptions } from './instrumentation/express.js'
export { lynktraceFastifyPlugin } from './instrumentation/fastify.js'
export type { LynkTraceFastifyOptions } from './instrumentation/fastify.js'
export { registerAutoInstrumentations } from './instrumentation/auto-instrument.js'
export { registerEsmLoaderHooks } from './instrumentation/esm-loader.js'
// Lazy framework instrumentation factory exports — loaded only when invoked
export const createGraphQLInstrumentation = (...args: any[]) =>
  requireWithDiagnostics(_req, './instrumentation/graphql.js').createGraphQLInstrumentation(...args)
export type { GraphQLInstrumentationOptions } from './instrumentation/graphql.js'

export const createPrismaInstrumentation = (...args: any[]) =>
  requireWithDiagnostics(_req, './instrumentation/prisma.js').createPrismaInstrumentation(...args)
export const lynktracePrismaExtension = (...args: any[]) =>
  requireWithDiagnostics(_req, './instrumentation/prisma.js').lynktracePrismaExtension(...args)
export const instrumentPrismaClientInstance = (...args: any[]) =>
  requireWithDiagnostics(_req, './instrumentation/prisma.js').instrumentPrismaClientInstance(...args)
export type { PrismaInstrumentationOptions } from './instrumentation/prisma.js'

export const createMongoDBInstrumentation = (...args: any[]) =>
  requireWithDiagnostics(_req, './instrumentation/mongodb.js').createMongoDBInstrumentation(...args)
export type { MongoDBInstrumentationOptions } from './instrumentation/mongodb.js'

export const createMongooseInstrumentation = (...args: any[]) =>
  requireWithDiagnostics(_req, './instrumentation/mongoose.js').createMongooseInstrumentation(...args)
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const MongooseInstrumentation: any = new Proxy(function () {}, {
  get: (_, p) => requireWithDiagnostics(_req, './instrumentation/mongoose.js').MongooseInstrumentation[p],
  construct: (_, args) => new (requireWithDiagnostics(_req, './instrumentation/mongoose.js').MongooseInstrumentation)(...args),
})
export const LynkTraceMongooseInstrumentation: any = MongooseInstrumentation
export type { MongooseInstrumentationOptions } from './instrumentation/mongoose.js'

export const createRedisInstrumentation = (...args: any[]) =>
  requireWithDiagnostics(_req, './instrumentation/redis.js').createRedisInstrumentation(...args)
export type { RedisInstrumentationOptions } from './instrumentation/redis.js'

export const createBullMQInstrumentation = (...args: any[]) =>
  requireWithDiagnostics(_req, './instrumentation/bullmq.js').createBullMQInstrumentation(...args)
export type { BullMQInstrumentationOptions } from './instrumentation/bullmq.js'

export const createAxiosInstrumentation = (...args: any[]) =>
  requireWithDiagnostics(_req, './instrumentation/axios.js').createAxiosInstrumentation(...args)
export type { AxiosInstrumentationOptions } from './instrumentation/axios.js'

export const createPgInstrumentation = (...args: any[]) =>
  requireWithDiagnostics(_req, './instrumentation/pg.js').createPgInstrumentation(...args)
export const patchPgPoolConnectOnce = (...args: any[]) =>
  requireWithDiagnostics(_req, './instrumentation/pg.js').patchPgPoolConnectOnce(...args)
export type { PgInstrumentationOptions } from './instrumentation/pg.js'

export const createMySQLInstrumentation = (...args: any[]) =>
  requireWithDiagnostics(_req, './instrumentation/mysql.js').createMySQLInstrumentation(...args)
export type { MySQLInstrumentationOptions } from './instrumentation/mysql.js'

export { patchEventEmitter, unpatchEventEmitter } from './instrumentation/event-emitter-patch.js'
export { installHttpLifecycleGuard, uninstallHttpLifecycleGuard, isOtelInstrumentationError } from './instrumentation/http-lifecycle-guard.js'
export { computeExclusiveDuration, SpanDurationTracker, spanDurationTracker } from './tracing/span-duration.js'
export type { SpanInterval, DurationBreakdown } from './tracing/span-duration.js'

export { LynkTraceDrizzleLogger, createDrizzleInstrumentation } from './instrumentation/drizzle.js'
export type { DrizzleInstrumentationOptions } from './instrumentation/drizzle.js'

// ─── Logger control & enterprise integrations ──────────────────────────────

export {
  setLogger,
  setDebugMode,
  setLogLevel,
  setLogFormat,
  getLogFormat,
  getLogger,
  isDebugMode,
  getLogLevel,
  setLogPrefix,
  getLogPrefix,
  getLoggerWriterStats,
} from './utils/logger.js'
export type { Logger, LogFormat } from './utils/logger.js'
export { createWinstonTransport, LynkTraceWinstonTransport } from './instrumentation/winston.js'
export type { LynkTraceWinstonOptions } from './instrumentation/winston.js'
export { createPinoStream, createPinoHooks, LynkTracePinoStream, pinoTraceMixin } from './instrumentation/pino.js'
export type { LynkTracePinoOptions } from './instrumentation/pino.js'
export { LoggingSubsystem, LogRateLimiter } from './subsystems/logging-subsystem.js'

// ─── Public types ───────────────────────────────────────────────────────────

export type {
  SDKInitOptions,
  RemoteConfigResponse,
  EntitlementsConfig,
  OfflineQueueConfig,
  OfflineQueueInitOptions,
} from './types/config.js'

export type {
  SDKEvent,
  RequestEvent,
  ErrorEvent,
  MessageEvent,
  MetricEvent,
  EventMetadata,
  StackFrame,
  LogEvent,
  ProfileEvent,
  CronCheckInEvent,
  SpanEvent,
  TraceEvent,
  AggregatedSpanEvent,
} from './types/event.js'

export type { Breadcrumb, BreadcrumbInput, BreadcrumbHint } from './types/breadcrumb.js'
export type { SeverityLevel } from './types/severity.js'
export { Severity, severityFromString, isSeverityGte, doesSeverityMeetThreshold } from './types/severity.js'
export type { SDKPlugin, PluginMeta, PluginContext, EventProcessor, BreadcrumbProcessor } from './types/plugin.js'
export type { ErrorSeverity, ErrorMechanism, ErrorClassification, ParsedError, ErrorGrouping } from './types/error.js'
export { classifyError } from './core/error-classifier.js'


// ─── Health snapshot ────────────────────────────────────────────────────────

import { eventQueue } from './transport/queue.js'
import { TransportRouter } from './transport/transport-router.js'
import { peekSessionManager } from './session/session-manager.js'
import { MemoryPressureMonitor } from './utils/backpressure.js'
import { client } from './core/client.js'
import { errorDeduplicator } from './processors/deduplicator.js'
import { persistentStorage } from './storage/persistent-storage.js'
import { sourceMapResolver } from './processors/source-map-resolver.js'
import { metricsRegistry } from './metrics/registry.js'

import { adaptivePressure } from './utils/adaptive-pressure.js'
import { quotaController } from './core/quota-controller.js'
import { loadShedder } from './transport/load-shedder.js'

export type {
  TelemetryPriority,
  PressureState,
  QuotaState,
  DegradationInfo,
  CorrelationGroupInfo,
  OperationalMetricsSnapshot,
} from './types/telemetry-classes.js'

let sharedMemoryMonitor: MemoryPressureMonitor | null = null
function getSharedMemoryMonitor(): MemoryPressureMonitor {
  if (!sharedMemoryMonitor) {
    sharedMemoryMonitor = new MemoryPressureMonitor()
  }
  return sharedMemoryMonitor
}

/**
 * Comprehensive SDK health snapshot for operational dashboards. Safe to call
 * at any time — returns degraded info if the SDK is not yet initialized.
 */
export function getHealth(): {
  initialized: boolean
  disabledReason: string | null
  circuitState: string
  queueSize: number
  queueDropped: number
  queueDeadLetter: number
  memory: { level: string; heapUsedMb: number; heapUtilization: number; effectiveLimitMb: number; effectiveUtilization: number }
  pressure: { state: string; score: number; level: string }
  quota: { state: string; isExhausted: boolean; droppedEventsCount: number; droppedByPriority?: Record<string, number> }
  routeCircuits?: Record<string, string>
  loadShedder: { totalShed: number; totalAdmitted: number; groupsAdmitted: number; groupsShed: number }
  session: { totalSessions: number; crashFreeRate: number; currentSessionId: string | null }
  pluginCount: number
  dedup: { trackedErrors: number; suppressedCount: number }
  persistence: {
    initialized: boolean
    eventCount: number
    fileSizeBytes: number
    /** Events confirmed delivered and removed from disk. */
    totalDiscarded: number
    /** Number of replay() runs since this process started. */
    replayCount: number
    /** Epoch ms of the most recent replay completion (0 if never replayed). */
    lastReplayAt: number
    /** Events surfaced by the most recent replay (undelivered from prior session). */
    totalReplayed: number
  }
  sourceMaps: { cacheSize: number; hitRate: number }
  metrics: { histogramCount: number; counterCount: number; gaugeCount: number; totalFlushed: number; totalRecorded: number }
} {
  const memState = getSharedMemoryMonitor().getState()
  const sessionMgr = peekSessionManager()
  const sessionHealth = sessionMgr?.getSessionHealth()
  const dedupStats = errorDeduplicator.getStats()
  const persistenceStats = persistentStorage.getStats()
  const sourceMapStats = sourceMapResolver.getStats()
  const metricsStats = metricsRegistry.getStats()
  const transportHealth = TransportRouter.getInstance()?.getHealth()
  const pressureSnapshot = adaptivePressure.getSnapshot()
  const quotaSnapshot = quotaController.getSnapshot()
  const shedderStats = loadShedder.getStats()

  const transportRoutes = transportHealth ? Object.values(transportHealth.routes) : []
  const routerQueueSize = transportRoutes.reduce((acc, r) => acc + r.queueSize, 0)
  const routerDropped = transportRoutes.reduce((acc, r) => acc + r.totalDropped, 0)

  return {
    initialized: client.initialized,
    disabledReason: client.getDisabledReason(),
    circuitState: transportRoutes.length === 0 ? 'uninitialized'
      : transportRoutes.some(route => route.circuitState === 'OPEN') ? 'OPEN'
      : transportRoutes.some(route => route.circuitState === 'HALF_OPEN') ? 'HALF_OPEN' : 'CLOSED',
    queueSize: eventQueue.size() + routerQueueSize,
    queueDropped: eventQueue.getDroppedCount() + routerDropped,
    queueDeadLetter: eventQueue.getDeadLetterCount(),
    memory: {
      level: memState.level,
      heapUsedMb: Math.round(memState.heapUsedMb * 100) / 100,
      heapUtilization: Math.round(memState.heapUtilization * 1000) / 1000,
      effectiveLimitMb: Math.round(memState.effectiveLimitMb),
      effectiveUtilization: Math.round(memState.effectiveUtilization * 1000) / 1000,
    },
    pressure: {
      state: pressureSnapshot.state,
      score: pressureSnapshot.score,
      level: pressureSnapshot.level,
    },
    quota: {
      state: quotaSnapshot.state,
      isExhausted: quotaSnapshot.isExhausted,
      droppedEventsCount: quotaSnapshot.droppedEventsCount,
      droppedByPriority: quotaSnapshot.droppedByPriority,
    },
    routeCircuits: transportHealth
      ? Object.fromEntries(Object.entries(transportHealth.routes).map(([k, r]) => [k, r.circuitState]))
      : {},
    loadShedder: {
      totalShed: shedderStats.totalShed,
      totalAdmitted: shedderStats.totalAdmitted,
      groupsAdmitted: shedderStats.groupsAdmitted,
      groupsShed: shedderStats.groupsShed,
    },
    session: {
      totalSessions: sessionHealth?.totalSessions ?? 0,
      crashFreeRate: sessionHealth?.crashFreeRate ?? 1.0,
      currentSessionId: sessionHealth?.currentSessionId ?? null,
    },
    pluginCount: client.initialized ? client.plugins.length : 0,
    dedup: {
      trackedErrors: dedupStats.trackedErrors,
      suppressedCount: dedupStats.suppressedCount,
    },
    persistence: {
      initialized: persistenceStats.initialized,
      eventCount: persistenceStats.eventCount,
      fileSizeBytes: persistenceStats.fileSizeBytes,
      totalDiscarded: persistenceStats.totalDiscarded,
      replayCount: persistenceStats.replayCount,
      lastReplayAt: persistenceStats.lastReplayAt,
      totalReplayed: persistenceStats.totalReplayed,
    },
    sourceMaps: {
      cacheSize: sourceMapStats.cacheSize,
      hitRate: sourceMapStats.hitRate,
    },
    metrics: {
      histogramCount: metricsStats.otelStats?.histogramCount ?? 0,
      counterCount: metricsStats.otelStats?.counterCount ?? 0,
      gaugeCount: metricsStats.otelStats?.gaugeCount ?? 0,
      totalFlushed: metricsStats.totalFlushed,
      totalRecorded: metricsStats.totalRecorded,
    },
  }
}

/**
 * Canonical LynkTrace SDK facade namespace.
 * Enables both `import { LynkTrace } from '@lynktrace/node'` and `import LynkTrace from '@lynktrace/node'`.
 */
export const LynkTrace = {
  init,
  flush,
  shutdown,
  emergencyFlush,
  wrapHandler,
  captureException,
  captureRequest,
  captureMessage,
  captureEvent,
  captureMetric,
  captureLog,
  incrementCounter,
  setGauge,
  recordHistogram,
  addUpDownCounter,
  startProfile,
  stopProfile,
  startHeapProfile,
  stopHeapProfile,
  addBreadcrumb,
  setUser,
  setTag,
  setTags,
  setContext,
  startSpan,
  withSpan,
  withSpanSync,
  withBackgroundSpan,
  startBackgroundSpan,
  trace,
  wrap,
  startDbSpan,
  withDbSpan,
  withDbSpanSync,
  getTraceId,
  getSpanId,
  getHealth,
  getResourceContext,
  lynktraceMiddleware,
  expressErrorHandler: lynktraceExpressErrorHandler,
  lynktraceExpressErrorHandler,
  lynktraceFastifyPlugin,
  LynkTraceDrizzleLogger,
}


export default LynkTrace

