"use strict";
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
var internals_exports = {};
__export(internals_exports, {
  AdaptivePressureMonitor: () => import_adaptive_pressure.AdaptivePressureMonitor,
  ConfigApplier: () => import_config_applier.ConfigApplier,
  ConfigManager: () => import_config_manager.ConfigManager,
  ConfigState: () => import_config_manager.ConfigState,
  CronSubsystem: () => import_cron_subsystem.CronSubsystem,
  EventLoopLagMonitor: () => import_event_loop_lag.EventLoopLagMonitor,
  FeatureController: () => import_feature_controller.FeatureController,
  KillswitchEngine: () => import_killswitch_engine.KillswitchEngine,
  LimitsEngine: () => import_limits_engine.LimitsEngine,
  LoadShedder: () => import_load_shedder.LoadShedder,
  LogRateLimiter: () => import_logging_subsystem2.LogRateLimiter,
  LoggingSubsystem: () => import_logging_subsystem.LoggingSubsystem,
  LynkTracePinoStream: () => import_pino.LynkTracePinoStream,
  LynkTraceSpan: () => import_span.LynkTraceSpan,
  LynkTraceWinstonTransport: () => import_winston.LynkTraceWinstonTransport,
  MemoryPressureMonitor: () => import_backpressure.MemoryPressureMonitor,
  NonBlockingStreamWriter: () => import_logger.NonBlockingStreamWriter,
  ProfilingSubsystem: () => import_profiling_subsystem.ProfilingSubsystem,
  QuotaController: () => import_quota_controller.QuotaController,
  REMOTE_CONFIG_SCHEMA_VERSION: () => import_config.REMOTE_CONFIG_SCHEMA_VERSION,
  RUNTIME_METRIC_NAMES: () => import_runtime_metrics_subsystem.RUNTIME_METRIC_NAMES,
  RemoteConfigClient: () => import_remote_config_client.RemoteConfigClient,
  RuntimeMetricsSubsystem: () => import_runtime_metrics_subsystem.RuntimeMetricsSubsystem,
  SamplingEngine: () => import_sampling_engine.SamplingEngine,
  SecurityScrubber: () => import_security_scrubber.SecurityScrubber,
  TenantGovernor: () => import_tenant_isolation.TenantGovernor,
  TransportRouter: () => import_transport_router.TransportRouter,
  adaptivePressure: () => import_adaptive_pressure.adaptivePressure,
  assertRemoteConfig: () => import_config_validator.assertRemoteConfig,
  classifyError: () => import_error_classifier.classifyError,
  client: () => import_client.client,
  createPinoHooks: () => import_pino.createPinoHooks,
  createPinoStream: () => import_pino.createPinoStream,
  createWinstonTransport: () => import_winston.createWinstonTransport,
  detectOtelResource: () => import_resource_detector.detectOtelResource,
  detectResources: () => import_resource_detector.detectResources,
  detectResourcesAsync: () => import_resource_detector.detectResourcesAsync,
  diffConfigs: () => import_config_differ.diffConfigs,
  enqueueEvent: () => import_event_pipeline.enqueueEvent,
  errorDeduplicator: () => import_deduplicator.errorDeduplicator,
  getAsyncHookStats: () => import_observe_async_result.getAsyncHookStats,
  getLogFormat: () => import_logger.getLogFormat,
  getLogger: () => import_logger.getLogger,
  getLoggerWriterStats: () => import_logger.getLoggerWriterStats,
  getSessionManager: () => import_session_manager.getSessionManager,
  jsonLogger: () => import_logger.jsonLogger,
  loadShedder: () => import_load_shedder.loadShedder,
  metricsRegistry: () => import_registry.metricsRegistry,
  otelMetrics: () => import_otel_adapter.otelMetrics,
  persistenceGovernor: () => import_persistence_governor.persistenceGovernor,
  persistentStorage: () => import_persistent_storage.persistentStorage,
  pinoTraceMixin: () => import_pino.pinoTraceMixin,
  quotaController: () => import_quota_controller.quotaController,
  setLogFormat: () => import_logger.setLogFormat,
  sourceMapResolver: () => import_source_map_resolver.sourceMapResolver,
  stderrDrainer: () => import_logger.stderrDrainer,
  stdoutDrainer: () => import_logger.stdoutDrainer,
  tenantGovernor: () => import_tenant_isolation.tenantGovernor,
  validateRemoteConfig: () => import_config_validator.validateRemoteConfig
});
module.exports = __toCommonJS(internals_exports);
var import_config_manager = require("./core/config-manager.js");
var import_remote_config_client = require("./core/remote-config-client.js");
var import_config_applier = require("./core/config-applier.js");
var import_config_validator = require("./core/config-validator.js");
var import_killswitch_engine = require("./core/killswitch-engine.js");
var import_feature_controller = require("./core/feature-controller.js");
var import_sampling_engine = require("./core/sampling-engine.js");
var import_limits_engine = require("./core/limits-engine.js");
var import_config_differ = require("./core/config-differ.js");
var import_security_scrubber = require("./processors/security-scrubber.js");
var import_transport_router = require("./transport/transport-router.js");
var import_tenant_isolation = require("./core/tenant-isolation.js");
var import_event_pipeline = require("./core/event-pipeline.js");
var import_client = require("./core/client.js");
var import_error_classifier = require("./core/error-classifier.js");
var import_logging_subsystem = require("./subsystems/logging-subsystem.js");
var import_profiling_subsystem = require("./subsystems/profiling-subsystem.js");
var import_cron_subsystem = require("./subsystems/cron-subsystem.js");
var import_event_loop_lag = require("./utils/event-loop-lag.js");
var import_resource_detector = require("./utils/resource-detector.js");
var import_quota_controller = require("./core/quota-controller.js");
var import_load_shedder = require("./transport/load-shedder.js");
var import_adaptive_pressure = require("./utils/adaptive-pressure.js");
var import_backpressure = require("./utils/backpressure.js");
var import_otel_adapter = require("./metrics/otel-adapter.js");
var import_deduplicator = require("./processors/deduplicator.js");
var import_persistent_storage = require("./storage/persistent-storage.js");
var import_source_map_resolver = require("./processors/source-map-resolver.js");
var import_registry = require("./metrics/registry.js");
var import_persistence_governor = require("./storage/persistence-governor.js");
var import_session_manager = require("./session/session-manager.js");
var import_span = require("./tracing/span.js");
var import_logger = require("./utils/logger.js");
var import_logging_subsystem2 = require("./subsystems/logging-subsystem.js");
var import_winston = require("./instrumentation/winston.js");
var import_pino = require("./instrumentation/pino.js");
var import_observe_async_result = require("./utils/observe-async-result.js");
var import_config = require("./types/config.js");
var import_runtime_metrics_subsystem = require("./subsystems/runtime-metrics-subsystem.js");
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  AdaptivePressureMonitor,
  ConfigApplier,
  ConfigManager,
  ConfigState,
  CronSubsystem,
  EventLoopLagMonitor,
  FeatureController,
  KillswitchEngine,
  LimitsEngine,
  LoadShedder,
  LogRateLimiter,
  LoggingSubsystem,
  LynkTracePinoStream,
  LynkTraceSpan,
  LynkTraceWinstonTransport,
  MemoryPressureMonitor,
  NonBlockingStreamWriter,
  ProfilingSubsystem,
  QuotaController,
  REMOTE_CONFIG_SCHEMA_VERSION,
  RUNTIME_METRIC_NAMES,
  RemoteConfigClient,
  RuntimeMetricsSubsystem,
  SamplingEngine,
  SecurityScrubber,
  TenantGovernor,
  TransportRouter,
  adaptivePressure,
  assertRemoteConfig,
  classifyError,
  client,
  createPinoHooks,
  createPinoStream,
  createWinstonTransport,
  detectOtelResource,
  detectResources,
  detectResourcesAsync,
  diffConfigs,
  enqueueEvent,
  errorDeduplicator,
  getAsyncHookStats,
  getLogFormat,
  getLogger,
  getLoggerWriterStats,
  getSessionManager,
  jsonLogger,
  loadShedder,
  metricsRegistry,
  otelMetrics,
  persistenceGovernor,
  persistentStorage,
  pinoTraceMixin,
  quotaController,
  setLogFormat,
  sourceMapResolver,
  stderrDrainer,
  stdoutDrainer,
  tenantGovernor,
  validateRemoteConfig
});
