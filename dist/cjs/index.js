"use strict";
const { pathToFileURL } = require('node:url');
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);
var index_exports = {};
__export(index_exports, {
  BACKEND_BASE_URL: () => import_defaults.BACKEND_BASE_URL,
  LogRateLimiter: () => import_logging_subsystem.LogRateLimiter,
  LoggingSubsystem: () => import_logging_subsystem.LoggingSubsystem,
  LynkTrace: () => LynkTrace,
  LynkTraceDrizzleLogger: () => import_drizzle2.LynkTraceDrizzleLogger,
  LynkTraceMongooseInstrumentation: () => LynkTraceMongooseInstrumentation,
  LynkTracePinoStream: () => import_pino.LynkTracePinoStream,
  LynkTraceSpan: () => import_span.LynkTraceSpan,
  LynkTraceWinstonTransport: () => import_winston.LynkTraceWinstonTransport,
  MongooseInstrumentation: () => MongooseInstrumentation,
  SDKError: () => import_errors.SDKError,
  SDK_NAME: () => import_version.SDK_NAME,
  SDK_VERSION: () => import_version.SDK_VERSION,
  Severity: () => import_severity.Severity,
  SpanDurationTracker: () => import_span_duration.SpanDurationTracker,
  StorageDetector: () => import_storage_detector.StorageDetector,
  addBreadcrumb: () => import_context2.addBreadcrumb,
  addUpDownCounter: () => import_captureMetric3.addUpDownCounter,
  bindContext: () => import_context2.bindContext,
  captureCronCheckIn: () => import_captureCronCheckIn.captureCronCheckIn,
  captureEvent: () => import_captureEvent2.captureEvent,
  captureException: () => import_captureException2.captureException,
  captureLog: () => import_captureLog2.captureLog,
  captureMessage: () => import_captureMessage2.captureMessage,
  captureMetric: () => import_captureMetric3.captureMetric,
  captureRequest: () => import_captureRequest2.captureRequest,
  classifyError: () => import_error_classifier.classifyError,
  clearScope: () => import_scope2.clearScope,
  computeExclusiveDuration: () => import_span_duration.computeExclusiveDuration,
  cpuMonitor: () => import_cpu_monitor.cpuMonitor,
  createAxiosInstrumentation: () => createAxiosInstrumentation,
  createBullMQInstrumentation: () => createBullMQInstrumentation,
  createContextStore: () => import_context2.createContextStore,
  createDrizzleInstrumentation: () => import_drizzle2.createDrizzleInstrumentation,
  createGraphQLInstrumentation: () => createGraphQLInstrumentation,
  createMongoDBInstrumentation: () => createMongoDBInstrumentation,
  createMongooseInstrumentation: () => createMongooseInstrumentation,
  createMySQLInstrumentation: () => createMySQLInstrumentation,
  createPgInstrumentation: () => createPgInstrumentation,
  createPinoHooks: () => import_pino.createPinoHooks,
  createPinoStream: () => import_pino.createPinoStream,
  createPrismaInstrumentation: () => createPrismaInstrumentation,
  createRedisInstrumentation: () => createRedisInstrumentation,
  createWinstonTransport: () => import_winston.createWinstonTransport,
  default: () => index_default,
  doesSeverityMeetThreshold: () => import_severity.doesSeverityMeetThreshold,
  emergencyFlush: () => import_lifecycle2.emergencyFlush,
  expressErrorHandler: () => import_express2.expressErrorHandler,
  extractTimestampFromUUIDv7: () => import_uuid.extractTimestampFromUUIDv7,
  extractTraceContext: () => import_context_propagation.extractTraceContext,
  flush: () => import_lifecycle2.flush,
  flushTracer: () => import_tracer2.flushTracer,
  generateId: () => import_uuid.generateId,
  generateShortId: () => import_uuid.generateShortId,
  getActiveBackgroundSpanCount: () => import_tracer2.getActiveBackgroundSpanCount,
  getActiveSpan: () => import_tracer2.getActiveSpan,
  getConfig: () => import_config.getConfig,
  getHealth: () => getHealth,
  getLogFormat: () => import_logger.getLogFormat,
  getLogLevel: () => import_logger.getLogLevel,
  getLogPrefix: () => import_logger.getLogPrefix,
  getLogger: () => import_logger.getLogger,
  getLoggerWriterStats: () => import_logger.getLoggerWriterStats,
  getRequestContext: () => import_context2.getRequestContext,
  getResourceContext: () => getResourceContext,
  getScopeData: () => import_scope2.getScopeData,
  getSpanId: () => import_context2.getSpanId,
  getTraceId: () => import_context2.getTraceId,
  gpuMonitor: () => import_gpu_monitor.gpuMonitor,
  incrementCounter: () => import_captureMetric3.incrementCounter,
  init: () => import_init.init,
  injectTraceContext: () => import_context_propagation.injectTraceContext,
  installHttpLifecycleGuard: () => import_http_lifecycle_guard.installHttpLifecycleGuard,
  instrumentExpress: () => import_express2.instrumentExpress,
  instrumentPrismaClientInstance: () => instrumentPrismaClientInstance,
  isDebugMode: () => import_logger.isDebugMode,
  isOtelInstrumentationError: () => import_http_lifecycle_guard.isOtelInstrumentationError,
  isSeverityGte: () => import_severity.isSeverityGte,
  isValidUUID: () => import_uuid.isValidUUID,
  isValidUUIDv7: () => import_uuid.isValidUUIDv7,
  lynktraceExpressErrorHandler: () => import_express2.lynktraceExpressErrorHandler,
  lynktraceFastifyPlugin: () => import_fastify2.lynktraceFastifyPlugin,
  lynktraceMiddleware: () => import_express2.lynktraceMiddleware,
  lynktracePrismaExtension: () => lynktracePrismaExtension,
  patchEventEmitter: () => import_event_emitter_patch.patchEventEmitter,
  patchPgPoolConnectOnce: () => patchPgPoolConnectOnce,
  pinoTraceMixin: () => import_pino.pinoTraceMixin,
  recordHistogram: () => import_captureMetric3.recordHistogram,
  registerAutoInstrumentations: () => import_auto_instrument.registerAutoInstrumentations,
  registerEsmLoaderHooks: () => import_esm_loader.registerEsmLoaderHooks,
  removeExtra: () => import_scope2.removeExtra,
  removeTag: () => import_scope2.removeTag,
  setContext: () => import_scope2.setContext,
  setDebugMode: () => import_logger.setDebugMode,
  setExtra: () => import_scope2.setExtra,
  setExtras: () => import_scope2.setExtras,
  setGauge: () => import_captureMetric3.setGauge,
  setLogFormat: () => import_logger.setLogFormat,
  setLogLevel: () => import_logger.setLogLevel,
  setLogPrefix: () => import_logger.setLogPrefix,
  setLogger: () => import_logger.setLogger,
  setTag: () => import_scope2.setTag,
  setTags: () => import_scope2.setTags,
  setUser: () => import_scope2.setUser,
  severityFromString: () => import_severity.severityFromString,
  shutdown: () => import_lifecycle2.shutdown,
  spanDurationTracker: () => import_span_duration.spanDurationTracker,
  startBackgroundSpan: () => import_tracer2.startBackgroundSpan,
  startDbSpan: () => import_db_span2.startDbSpan,
  startHeapProfile: () => import_captureProfile2.startHeapProfile,
  startProfile: () => import_captureProfile2.startProfile,
  startSpan: () => import_tracer2.startSpan,
  stopHeapProfile: () => import_captureProfile2.stopHeapProfile,
  stopProfile: () => import_captureProfile2.stopProfile,
  trace: () => import_tracer2.trace,
  uninstallHttpLifecycleGuard: () => import_http_lifecycle_guard.uninstallHttpLifecycleGuard,
  unpatchEventEmitter: () => import_event_emitter_patch.unpatchEventEmitter,
  withBackgroundSpan: () => import_tracer2.withBackgroundSpan,
  withContext: () => import_context2.withContext,
  withDbSpan: () => import_db_span2.withDbSpan,
  withDbSpanSync: () => import_db_span2.withDbSpanSync,
  withScope: () => import_scope2.withScope,
  withSpan: () => import_tracer2.withSpan,
  withSpanSync: () => import_tracer2.withSpanSync,
  wrap: () => import_tracer2.wrap,
  wrapHandler: () => import_serverless2.wrapHandler
});
module.exports = __toCommonJS(index_exports);
var import_node_module = require("node:module");
var import_lazy_require = require("./utils/lazy-require.js");
var import_init = require("./core/init.js");
var import_defaults = require("./constants/defaults.js");
var import_init2 = require("./core/init.js");
var import_lifecycle = require("./core/lifecycle.js");
var import_captureException = require("./capture/captureException.js");
var import_captureRequest = require("./capture/captureRequest.js");
var import_captureMessage = require("./capture/captureMessage.js");
var import_captureEvent = require("./capture/captureEvent.js");
var import_captureMetric = require("./capture/captureMetric.js");
var import_captureLog = require("./capture/captureLog.js");
var import_captureProfile = require("./capture/captureProfile.js");
var import_context = require("./core/context.js");
var import_scope = require("./core/scope.js");
var import_tracer = require("./tracing/tracer.js");
var import_captureMetric2 = require("./capture/captureMetric.js");
var import_db_span = require("./tracing/db-span.js");
var import_express = require("./instrumentation/express.js");
var import_fastify = require("./instrumentation/fastify.js");
var import_drizzle = require("./instrumentation/drizzle.js");
var import_serverless = require("./serverless/index.js");
var import_lifecycle2 = require("./core/lifecycle.js");
var import_serverless2 = require("./serverless/index.js");
var import_config = require("./core/config.js");
var import_errors = require("./core/errors.js");
var import_version = require("./constants/version.js");
var import_captureException2 = require("./capture/captureException.js");
var import_captureRequest2 = require("./capture/captureRequest.js");
var import_captureMessage2 = require("./capture/captureMessage.js");
var import_captureEvent2 = require("./capture/captureEvent.js");
var import_captureCronCheckIn = require("./capture/captureCronCheckIn.js");
var import_captureLog2 = require("./capture/captureLog.js");
var import_captureProfile2 = require("./capture/captureProfile.js");
var import_cpu_monitor = require("./utils/cpu-monitor.js");
var import_storage_detector = require("./utils/storage-detector.js");
var import_gpu_monitor = require("./utils/gpu-monitor.js");
var import_uuid = require("./utils/uuid.js");
var import_captureMetric3 = require("./capture/captureMetric.js");
var import_context2 = require("./core/context.js");
var import_scope2 = require("./core/scope.js");
var import_tracer2 = require("./tracing/tracer.js");
var import_db_span2 = require("./tracing/db-span.js");
var import_context_propagation = require("./tracing/context-propagation.js");
var import_span = require("./tracing/span.js");
var import_express2 = require("./instrumentation/express.js");
var import_fastify2 = require("./instrumentation/fastify.js");
var import_auto_instrument = require("./instrumentation/auto-instrument.js");
var import_esm_loader = require("./instrumentation/esm-loader.js");
var import_event_emitter_patch = require("./instrumentation/event-emitter-patch.js");
var import_http_lifecycle_guard = require("./instrumentation/http-lifecycle-guard.js");
var import_span_duration = require("./tracing/span-duration.js");
var import_drizzle2 = require("./instrumentation/drizzle.js");
var import_logger = require("./utils/logger.js");
var import_winston = require("./instrumentation/winston.js");
var import_pino = require("./instrumentation/pino.js");
var import_logging_subsystem = require("./subsystems/logging-subsystem.js");
var import_severity = require("./types/severity.js");
var import_error_classifier = require("./core/error-classifier.js");
var import_queue = require("./transport/queue.js");
var import_transport_router = require("./transport/transport-router.js");
var import_session_manager = require("./session/session-manager.js");
var import_backpressure = require("./utils/backpressure.js");
var import_client = require("./core/client.js");
var import_deduplicator = require("./processors/deduplicator.js");
var import_persistent_storage = require("./storage/persistent-storage.js");
var import_source_map_resolver = require("./processors/source-map-resolver.js");
var import_registry = require("./metrics/registry.js");
var import_adaptive_pressure = require("./utils/adaptive-pressure.js");
var import_quota_controller = require("./core/quota-controller.js");
var import_load_shedder = require("./transport/load-shedder.js");
const import_meta = { url: pathToFileURL(__filename).href };
const _req = (0, import_node_module.createRequire)(import_meta.url);
function getResourceContext() {
  return import_client.client.initialized ? import_client.client.resource ?? Object.freeze({}) : Object.freeze({});
}
const createGraphQLInstrumentation = (...args) => (0, import_lazy_require.requireWithDiagnostics)(_req, "./instrumentation/graphql.js").createGraphQLInstrumentation(...args);
const createPrismaInstrumentation = (...args) => (0, import_lazy_require.requireWithDiagnostics)(_req, "./instrumentation/prisma.js").createPrismaInstrumentation(...args);
const lynktracePrismaExtension = (...args) => (0, import_lazy_require.requireWithDiagnostics)(_req, "./instrumentation/prisma.js").lynktracePrismaExtension(...args);
const instrumentPrismaClientInstance = (...args) => (0, import_lazy_require.requireWithDiagnostics)(_req, "./instrumentation/prisma.js").instrumentPrismaClientInstance(...args);
const createMongoDBInstrumentation = (...args) => (0, import_lazy_require.requireWithDiagnostics)(_req, "./instrumentation/mongodb.js").createMongoDBInstrumentation(...args);
const createMongooseInstrumentation = (...args) => (0, import_lazy_require.requireWithDiagnostics)(_req, "./instrumentation/mongoose.js").createMongooseInstrumentation(...args);
const MongooseInstrumentation = new Proxy(function() {
}, {
  get: (_, p) => (0, import_lazy_require.requireWithDiagnostics)(_req, "./instrumentation/mongoose.js").MongooseInstrumentation[p],
  construct: (_, args) => new ((0, import_lazy_require.requireWithDiagnostics)(_req, "./instrumentation/mongoose.js")).MongooseInstrumentation(...args)
});
const LynkTraceMongooseInstrumentation = MongooseInstrumentation;
const createRedisInstrumentation = (...args) => (0, import_lazy_require.requireWithDiagnostics)(_req, "./instrumentation/redis.js").createRedisInstrumentation(...args);
const createBullMQInstrumentation = (...args) => (0, import_lazy_require.requireWithDiagnostics)(_req, "./instrumentation/bullmq.js").createBullMQInstrumentation(...args);
const createAxiosInstrumentation = (...args) => (0, import_lazy_require.requireWithDiagnostics)(_req, "./instrumentation/axios.js").createAxiosInstrumentation(...args);
const createPgInstrumentation = (...args) => (0, import_lazy_require.requireWithDiagnostics)(_req, "./instrumentation/pg.js").createPgInstrumentation(...args);
const patchPgPoolConnectOnce = (...args) => (0, import_lazy_require.requireWithDiagnostics)(_req, "./instrumentation/pg.js").patchPgPoolConnectOnce(...args);
const createMySQLInstrumentation = (...args) => (0, import_lazy_require.requireWithDiagnostics)(_req, "./instrumentation/mysql.js").createMySQLInstrumentation(...args);
let sharedMemoryMonitor = null;
function getSharedMemoryMonitor() {
  if (!sharedMemoryMonitor) {
    sharedMemoryMonitor = new import_backpressure.MemoryPressureMonitor();
  }
  return sharedMemoryMonitor;
}
function getHealth() {
  const memState = getSharedMemoryMonitor().getState();
  const sessionMgr = (0, import_session_manager.peekSessionManager)();
  const sessionHealth = sessionMgr?.getSessionHealth();
  const dedupStats = import_deduplicator.errorDeduplicator.getStats();
  const persistenceStats = import_persistent_storage.persistentStorage.getStats();
  const sourceMapStats = import_source_map_resolver.sourceMapResolver.getStats();
  const metricsStats = import_registry.metricsRegistry.getStats();
  const transportHealth = import_transport_router.TransportRouter.getInstance()?.getHealth();
  const pressureSnapshot = import_adaptive_pressure.adaptivePressure.getSnapshot();
  const quotaSnapshot = import_quota_controller.quotaController.getSnapshot();
  const shedderStats = import_load_shedder.loadShedder.getStats();
  const transportRoutes = transportHealth ? Object.values(transportHealth.routes) : [];
  const routerQueueSize = transportRoutes.reduce((acc, r) => acc + r.queueSize, 0);
  const routerDropped = transportRoutes.reduce((acc, r) => acc + r.totalDropped, 0);
  return {
    initialized: import_client.client.initialized,
    disabledReason: import_client.client.getDisabledReason(),
    circuitState: transportRoutes.length === 0 ? "uninitialized" : transportRoutes.some((route) => route.circuitState === "OPEN") ? "OPEN" : transportRoutes.some((route) => route.circuitState === "HALF_OPEN") ? "HALF_OPEN" : "CLOSED",
    queueSize: import_queue.eventQueue.size() + routerQueueSize,
    queueDropped: import_queue.eventQueue.getDroppedCount() + routerDropped,
    queueDeadLetter: import_queue.eventQueue.getDeadLetterCount(),
    memory: {
      level: memState.level,
      heapUsedMb: Math.round(memState.heapUsedMb * 100) / 100,
      heapUtilization: Math.round(memState.heapUtilization * 1e3) / 1e3,
      effectiveLimitMb: Math.round(memState.effectiveLimitMb),
      effectiveUtilization: Math.round(memState.effectiveUtilization * 1e3) / 1e3
    },
    pressure: {
      state: pressureSnapshot.state,
      score: pressureSnapshot.score,
      level: pressureSnapshot.level
    },
    quota: {
      state: quotaSnapshot.state,
      isExhausted: quotaSnapshot.isExhausted,
      droppedEventsCount: quotaSnapshot.droppedEventsCount,
      droppedByPriority: quotaSnapshot.droppedByPriority
    },
    routeCircuits: transportHealth ? Object.fromEntries(Object.entries(transportHealth.routes).map(([k, r]) => [k, r.circuitState])) : {},
    loadShedder: {
      totalShed: shedderStats.totalShed,
      totalAdmitted: shedderStats.totalAdmitted,
      groupsAdmitted: shedderStats.groupsAdmitted,
      groupsShed: shedderStats.groupsShed
    },
    session: {
      totalSessions: sessionHealth?.totalSessions ?? 0,
      crashFreeRate: sessionHealth?.crashFreeRate ?? 1,
      currentSessionId: sessionHealth?.currentSessionId ?? null
    },
    pluginCount: import_client.client.initialized ? import_client.client.plugins.length : 0,
    dedup: {
      trackedErrors: dedupStats.trackedErrors,
      suppressedCount: dedupStats.suppressedCount
    },
    persistence: {
      initialized: persistenceStats.initialized,
      eventCount: persistenceStats.eventCount,
      fileSizeBytes: persistenceStats.fileSizeBytes,
      totalDiscarded: persistenceStats.totalDiscarded,
      replayCount: persistenceStats.replayCount,
      lastReplayAt: persistenceStats.lastReplayAt,
      totalReplayed: persistenceStats.totalReplayed
    },
    sourceMaps: {
      cacheSize: sourceMapStats.cacheSize,
      hitRate: sourceMapStats.hitRate
    },
    metrics: {
      histogramCount: metricsStats.otelStats?.histogramCount ?? 0,
      counterCount: metricsStats.otelStats?.counterCount ?? 0,
      gaugeCount: metricsStats.otelStats?.gaugeCount ?? 0,
      totalFlushed: metricsStats.totalFlushed,
      totalRecorded: metricsStats.totalRecorded
    }
  };
}
const LynkTrace = {
  init: import_init2.init,
  flush: import_lifecycle.flush,
  shutdown: import_lifecycle.shutdown,
  emergencyFlush: import_lifecycle.emergencyFlush,
  wrapHandler: import_serverless.wrapHandler,
  captureException: import_captureException.captureException,
  captureRequest: import_captureRequest.captureRequest,
  captureMessage: import_captureMessage.captureMessage,
  captureEvent: import_captureEvent.captureEvent,
  captureMetric: import_captureMetric.captureMetric,
  captureLog: import_captureLog.captureLog,
  incrementCounter: import_captureMetric2.incrementCounter,
  setGauge: import_captureMetric2.setGauge,
  recordHistogram: import_captureMetric2.recordHistogram,
  addUpDownCounter: import_captureMetric2.addUpDownCounter,
  startProfile: import_captureProfile.startProfile,
  stopProfile: import_captureProfile.stopProfile,
  startHeapProfile: import_captureProfile.startHeapProfile,
  stopHeapProfile: import_captureProfile.stopHeapProfile,
  addBreadcrumb: import_context.addBreadcrumb,
  setUser: import_scope.setUser,
  setTag: import_scope.setTag,
  setTags: import_scope.setTags,
  setContext: import_scope.setContext,
  startSpan: import_tracer.startSpan,
  withSpan: import_tracer.withSpan,
  withSpanSync: import_tracer.withSpanSync,
  withBackgroundSpan: import_tracer.withBackgroundSpan,
  startBackgroundSpan: import_tracer.startBackgroundSpan,
  trace: import_tracer.trace,
  wrap: import_tracer.wrap,
  startDbSpan: import_db_span.startDbSpan,
  withDbSpan: import_db_span.withDbSpan,
  withDbSpanSync: import_db_span.withDbSpanSync,
  getTraceId: import_context.getTraceId,
  getSpanId: import_context.getSpanId,
  getHealth,
  getResourceContext,
  lynktraceMiddleware: import_express.lynktraceMiddleware,
  expressErrorHandler: import_express.lynktraceExpressErrorHandler,
  lynktraceExpressErrorHandler: import_express.lynktraceExpressErrorHandler,
  lynktraceFastifyPlugin: import_fastify.lynktraceFastifyPlugin,
  LynkTraceDrizzleLogger: import_drizzle.LynkTraceDrizzleLogger
};
var index_default = LynkTrace;
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  BACKEND_BASE_URL,
  LogRateLimiter,
  LoggingSubsystem,
  LynkTrace,
  LynkTraceDrizzleLogger,
  LynkTraceMongooseInstrumentation,
  LynkTracePinoStream,
  LynkTraceSpan,
  LynkTraceWinstonTransport,
  MongooseInstrumentation,
  SDKError,
  SDK_NAME,
  SDK_VERSION,
  Severity,
  SpanDurationTracker,
  StorageDetector,
  addBreadcrumb,
  addUpDownCounter,
  bindContext,
  captureCronCheckIn,
  captureEvent,
  captureException,
  captureLog,
  captureMessage,
  captureMetric,
  captureRequest,
  classifyError,
  clearScope,
  computeExclusiveDuration,
  cpuMonitor,
  createAxiosInstrumentation,
  createBullMQInstrumentation,
  createContextStore,
  createDrizzleInstrumentation,
  createGraphQLInstrumentation,
  createMongoDBInstrumentation,
  createMongooseInstrumentation,
  createMySQLInstrumentation,
  createPgInstrumentation,
  createPinoHooks,
  createPinoStream,
  createPrismaInstrumentation,
  createRedisInstrumentation,
  createWinstonTransport,
  doesSeverityMeetThreshold,
  emergencyFlush,
  expressErrorHandler,
  extractTimestampFromUUIDv7,
  extractTraceContext,
  flush,
  flushTracer,
  generateId,
  generateShortId,
  getActiveBackgroundSpanCount,
  getActiveSpan,
  getConfig,
  getHealth,
  getLogFormat,
  getLogLevel,
  getLogPrefix,
  getLogger,
  getLoggerWriterStats,
  getRequestContext,
  getResourceContext,
  getScopeData,
  getSpanId,
  getTraceId,
  gpuMonitor,
  incrementCounter,
  init,
  injectTraceContext,
  installHttpLifecycleGuard,
  instrumentExpress,
  instrumentPrismaClientInstance,
  isDebugMode,
  isOtelInstrumentationError,
  isSeverityGte,
  isValidUUID,
  isValidUUIDv7,
  lynktraceExpressErrorHandler,
  lynktraceFastifyPlugin,
  lynktraceMiddleware,
  lynktracePrismaExtension,
  patchEventEmitter,
  patchPgPoolConnectOnce,
  pinoTraceMixin,
  recordHistogram,
  registerAutoInstrumentations,
  registerEsmLoaderHooks,
  removeExtra,
  removeTag,
  setContext,
  setDebugMode,
  setExtra,
  setExtras,
  setGauge,
  setLogFormat,
  setLogLevel,
  setLogPrefix,
  setLogger,
  setTag,
  setTags,
  setUser,
  severityFromString,
  shutdown,
  spanDurationTracker,
  startBackgroundSpan,
  startDbSpan,
  startHeapProfile,
  startProfile,
  startSpan,
  stopHeapProfile,
  stopProfile,
  trace,
  uninstallHttpLifecycleGuard,
  unpatchEventEmitter,
  withBackgroundSpan,
  withContext,
  withDbSpan,
  withDbSpanSync,
  withScope,
  withSpan,
  withSpanSync,
  wrap,
  wrapHandler
});
