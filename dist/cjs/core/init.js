"use strict";
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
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
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);
var init_exports = {};
__export(init_exports, {
  DEFAULT_ACTIVATE_TIMEOUT_MS: () => DEFAULT_ACTIVATE_TIMEOUT_MS,
  MAX_ACTIVATE_TIMEOUT_MS: () => MAX_ACTIVATE_TIMEOUT_MS,
  MIN_ACTIVATE_TIMEOUT_MS: () => MIN_ACTIVATE_TIMEOUT_MS,
  activateSDK: () => activateSDK,
  cleanupFailedInitialization: () => cleanupFailedInitialization,
  init: () => init,
  resolveActivateTimeoutMs: () => resolveActivateTimeoutMs
});
module.exports = __toCommonJS(init_exports);
var import_node_crypto = require("node:crypto");
var import_otel_suppress = require("../utils/otel-suppress.js");
var import_runtime_modules = require("./runtime-modules.js");
var import_config = require("../types/config.js");
var import_client = require("./client.js");
var import_errors = require("./errors.js");
var import_defaults = require("../constants/defaults.js");
var import_lifecycle = require("./lifecycle.js");
var import_logger = require("../utils/logger.js");
var import_remote_config_client = require("./remote-config-client.js");
var import_api_key = require("./api-key.js");
var import_config_validator = require("./config-validator.js");
var import_retry_classifier = require("./retry-classifier.js");
var import_recovery_worker = require("./recovery-worker.js");
var import_config_manager = require("./config-manager.js");
var import_config_applier = require("./config-applier.js");
var import_killswitch_engine = require("./killswitch-engine.js");
var import_entitlement_gate = require("./entitlement-gate.js");
var import_sampling_engine = require("./sampling-engine.js");
var import_feature_controller = require("./feature-controller.js");
var import_limits_engine = require("./limits-engine.js");
var import_security_scrubber = require("../processors/security-scrubber.js");
var import_transport_router = require("../transport/transport-router.js");
var import_pipeline_dispatch = require("../processors/pipeline-dispatch.js");
var import_serialization_pool = require("../transport/serialization-pool.js");
var import_tenant_isolation = require("./tenant-isolation.js");
var import_adaptive_pressure = require("../utils/adaptive-pressure.js");
var import_quota_controller = require("./quota-controller.js");
var import_cost_governor = require("../utils/cost-governor.js");
var import_cardinality_governor = require("../utils/cardinality-governor.js");
var import_internal_defaults = require("../constants/internal-defaults.js");
var import_global_errors = require("../instrumentation/global-errors.js");
var import_registry = require("../metrics/registry.js");
var import_logging_subsystem = require("../subsystems/logging-subsystem.js");
var import_runtime_metrics_subsystem = require("../subsystems/runtime-metrics-subsystem.js");
var import_session_manager = require("../session/session-manager.js");
var import_event_pipeline = require("./event-pipeline.js");
var import_queue = require("../transport/queue.js");
var import_persistent_storage = require("../storage/persistent-storage.js");
var import_persistence_governor = require("../storage/persistence-governor.js");
var import_plugins = require("../plugins/index.js");
var import_slow_request_detector = require("../processors/slow-request-detector.js");
var import_deduplicator = require("../processors/deduplicator.js");
var import_resource_detector = require("../utils/resource-detector.js");
var import_resource_context = require("../utils/resource-context.js");
var import_memory_detector = require("../utils/memory-detector.js");
const MAX_EVENT_PROCESSORS = 64;
const DEFAULT_ACTIVATE_TIMEOUT_MS = 3e4;
const MIN_ACTIVATE_TIMEOUT_MS = 5e3;
const MAX_ACTIVATE_TIMEOUT_MS = 12e4;
function resolveActivateTimeoutMs(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_ACTIVATE_TIMEOUT_MS;
  return Math.min(MAX_ACTIVATE_TIMEOUT_MS, Math.max(MIN_ACTIVATE_TIMEOUT_MS, Math.floor(value)));
}
const ACTIVATE_TIMEOUT_SENTINEL = /* @__PURE__ */ Symbol("lynktrace.activateTimeout");
let loadedFullModules = null;
let fullModulesPromise = null;
function loadFullModules() {
  if (loadedFullModules) return Promise.resolve(loadedFullModules);
  if (!fullModulesPromise) {
    fullModulesPromise = Promise.all([
      import("../tracing/tracer.js"),
      import("../instrumentation/auto-instrument.js"),
      import("../metrics/otel-adapter.js")
    ]).then(([tracer, autoInstrument, otelMetricsMod]) => {
      loadedFullModules = { tracer, autoInstrument, otelMetricsMod };
      return loadedFullModules;
    }).catch((err) => {
      fullModulesPromise = null;
      throw err;
    });
  }
  return fullModulesPromise;
}
function disableTelemetryAfterActivationTimeout(expectedManager, expectedOptions) {
  if (expectedOptions !== void 0 && import_client.client.options !== expectedOptions) return;
  if (expectedManager !== void 0) {
    const currentManager = import_config_manager.ConfigManager.getCurrent();
    if (currentManager !== expectedManager && currentManager !== null) return;
  }
  try {
    import_recovery_worker.BackgroundRecoveryWorker.stop();
  } catch {
  }
  try {
    (0, import_pipeline_dispatch.closePipelineWorker)();
  } catch {
  }
  try {
    import_tenant_isolation.tenantGovernor.shutdown();
  } catch {
  }
  try {
    import_cost_governor.costGovernor.shutdown();
  } catch {
  }
  try {
    import_cardinality_governor.cardinalityGovernor.shutdown();
  } catch {
  }
  try {
    import_deduplicator.errorDeduplicator.stop();
  } catch {
  }
  try {
    import_registry.metricsRegistry.stop();
  } catch {
  }
  try {
    import_adaptive_pressure.adaptivePressure.stop();
  } catch {
  }
  try {
    import_runtime_modules.runtimeModules.cron?.reset();
  } catch {
  }
  try {
    import_runtime_modules.runtimeModules.profiling?.reset();
  } catch {
  }
  try {
    import_logging_subsystem.LoggingSubsystem.reset();
  } catch {
  }
  try {
    (0, import_global_errors.resetGlobalErrorHandlers)();
  } catch {
  }
  try {
    import_runtime_modules.runtimeModules.autoInstrument?.resetAutoInstrumentations();
  } catch {
  }
  try {
    (0, import_lifecycle.resetSignalHandlers)();
  } catch {
  }
  try {
    (0, import_lifecycle.resetBeforeExitFlushHandler)();
  } catch {
  }
  try {
    void import_transport_router.TransportRouter.reset().catch(() => void 0);
  } catch {
  }
  try {
    void import_serialization_pool.SerializationPool.reset().catch(() => void 0);
  } catch {
  }
  try {
    void import_persistent_storage.persistentStorage.shutdown().catch(() => void 0);
  } catch {
  }
  try {
    import_feature_controller.FeatureController.reset();
  } catch {
  }
  try {
    import_killswitch_engine.KillswitchEngine.reset();
  } catch {
  }
  try {
    import_entitlement_gate.EntitlementGate.reset();
  } catch {
  }
  try {
    import_sampling_engine.SamplingEngine.reset();
  } catch {
  }
  try {
    import_limits_engine.LimitsEngine.reset();
  } catch {
  }
  try {
    import_security_scrubber.SecurityScrubber.reset();
  } catch {
  }
  try {
    import_config_manager.ConfigManager.reset();
  } catch {
  }
  try {
    import_client.client.clearExtensions();
  } catch {
  }
  try {
    import_client.client.clearConfig();
  } catch {
  }
  if (import_client.client.getState() !== "stopping" && import_client.client.getState() !== "stopped") {
    try {
      import_client.client.setState("disabled");
    } catch {
    }
  }
  try {
    import_client.client.setDisabledReason("disabled: activation-timeout");
  } catch {
  }
}
async function init(options) {
  const initStartTime = Date.now();
  let normalizedOptions;
  if (typeof options === "string") {
    normalizedOptions = { apiKey: options };
  } else if (options && typeof options === "object") {
    normalizedOptions = { ...options };
  } else {
    normalizedOptions = { apiKey: "" };
  }
  if (!normalizedOptions.apiKey && typeof process !== "undefined" && process.env) {
    const envKey = process.env["LYNKTRACE_API_KEY"] || process.env["PULSE_API_KEY"] || process.env["PULSE_KEY"];
    if (envKey && typeof envKey === "string" && envKey.trim().length > 0) {
      normalizedOptions = { ...normalizedOptions, apiKey: envKey.trim() };
    }
  }
  await (0, import_lifecycle.waitForShutdownCompletion)();
  if ((0, import_lifecycle.isSDKShuttingDown)() || import_client.client.getState() === "stopping") {
    return void 0;
  }
  if (import_client.client.getState() === "stopped") {
    import_client.client.setState("created");
  }
  const existing = import_client.client.getInitPromise();
  if (existing) {
    const validationError2 = checkInitOptions(normalizedOptions);
    if (validationError2) {
      (0, import_logger.getLogger)().warn("Ignoring invalid init options while initialization is in progress", {
        error: validationError2.message
      });
      return existing;
    }
    if (!import_client.client.hasSamePendingIdentity(normalizedOptions)) {
      throw new import_errors.SDKError("Telemetry initialization already in progress with different options", "SDK_INIT_IN_PROGRESS");
    }
    return existing;
  }
  (0, import_logger.setDebugMode)(normalizedOptions.debug ?? false);
  if (normalizedOptions.logLevel) (0, import_logger.setLogLevel)(normalizedOptions.logLevel);
  if (import_client.client.initialized) {
    const validationError2 = checkInitOptions(normalizedOptions);
    if (validationError2) {
      (0, import_logger.getLogger)().warn("Ignoring invalid re-initialization options; keeping current SDK configuration", {
        error: validationError2.message
      });
      return import_config_manager.ConfigManager.getInstance().getConfig();
    }
    if (!import_client.client.hasSameIdentity(normalizedOptions)) {
      throw new import_errors.SDKError("Telemetry already initialized with different options", "SDK_ALREADY_INITIALIZED");
    }
    return import_config_manager.ConfigManager.getInstance().getConfig();
  }
  const validationError = checkInitOptions(normalizedOptions);
  if (validationError) {
    const logger = (0, import_logger.getLogger)();
    if (validationError.code === "INVALID_API_KEY" || validationError.code === "SDK_API_KEY_MISSING") {
      logger.error("SDK disabled: missing or invalid API key");
    } else {
      logger.error("SDK disabled: invalid telemetry init options");
    }
    import_runtime_modules.runtimeModules.autoInstrument?.resetAutoInstrumentations();
    import_queue.eventQueue.drainAll();
    await enterDormantState(validationError, normalizedOptions);
    if (import_client.client.getState() !== "stopping" && import_client.client.getState() !== "stopped") {
      try {
        import_client.client.setState("disabled");
      } catch {
      }
    }
    return void 0;
  }
  const overallDeadlineMs = normalizedOptions.initTimeoutMs ?? 3e3;
  if (import_client.client.getState() === "recovering") {
    if (!import_client.client.hasSameIdentity(normalizedOptions)) {
      throw new import_errors.SDKError("Telemetry initialization already in progress with different options", "SDK_INIT_IN_PROGRESS");
    }
    import_recovery_worker.BackgroundRecoveryWorker.stop();
  }
  if (normalizedOptions.nonBlocking) {
    import_client.client.setPendingIdentity(normalizedOptions);
    const operation2 = new Promise((resolve) => setImmediate(resolve)).then(() => {
      if (import_client.client.getInitPromise() !== operation2) return void 0;
      if ((0, import_lifecycle.isSDKShuttingDown)() || import_client.client.getState() === "stopping" || import_client.client.getState() === "stopped") return void 0;
      return initialize(normalizedOptions, overallDeadlineMs);
    }).catch(() => void 0).finally(() => {
      if (import_client.client.getInitPromise() !== operation2) return;
      import_client.client.clearPendingIdentity();
      import_client.client.setInitPromise(null);
    });
    import_client.client.setInitPromise(operation2);
    return import_defaults.DEFAULT_REMOTE_CONFIG;
  }
  import_client.client.setPendingIdentity(normalizedOptions);
  const operation = initialize(normalizedOptions, overallDeadlineMs);
  import_client.client.setInitPromise(operation);
  try {
    return await operation;
  } finally {
    if (import_client.client.getInitPromise() === operation) {
      import_client.client.clearPendingIdentity();
      import_client.client.setInitPromise(null);
    }
  }
}
async function initialize(options, budgetMs) {
  const logger = (0, import_logger.getLogger)();
  if ((0, import_lifecycle.isSDKShuttingDown)() || import_client.client.getState() === "stopping" || import_client.client.getState() === "stopped") {
    return void 0;
  }
  import_client.client.setOptions(options);
  import_client.client.initBreadcrumbs(100);
  import_client.client.setState("initializing");
  const stopped = () => (0, import_lifecycle.isSDKShuttingDown)() || import_client.client.getState() !== "initializing" || import_client.client.options !== options;
  const resolvedBaseUrl = (0, import_defaults.resolveApiBaseUrl)();
  if (!resolvedBaseUrl) {
    (0, import_defaults.logMissingIngestOriginOnce)((msg) => logger.error(msg));
    import_transport_router.TransportRouter.getInstance()?.disable();
    try {
      import_client.client.setState("disabled");
    } catch {
    }
    try {
      import_client.client.setDisabledReason("disabled: missing-origin");
    } catch {
    }
    return void 0;
  }
  let coldBootstrap = false;
  if (options.mode !== "light") {
    const { autoInstrument } = await loadFullModules();
    coldBootstrap = await autoInstrument.prepareBootstrap(stopped);
    if (stopped()) return void 0;
    autoInstrument.registerBootstrapAutoInstrumentations();
  }
  if (coldBootstrap) {
    await new Promise((resolve) => setImmediate(resolve));
    if (stopped()) return void 0;
  }
  logger.info("Telemetry initialization started", {
    endpoint: "/v1/init"
  });
  const overallTimeoutMs = budgetMs ?? options.initTimeoutMs ?? 3e3;
  let timeoutTimer;
  let initTimedOut = false;
  try {
    const remoteClient = new import_remote_config_client.RemoteConfigClient({
      apiKey: options.apiKey,
      initTimeoutMs: overallTimeoutMs,
      initRetries: options.initRetries
    });
    const initAbortController = new AbortController();
    const timeoutPromise = new Promise((_, reject) => {
      timeoutTimer = setTimeout(() => {
        initTimedOut = true;
        initAbortController.abort();
        reject(
          new import_errors.SDKError("Control-plane request timed out", "NETWORK_ERROR", {
            reason: "timeout",
            timeoutMs: overallTimeoutMs
          })
        );
      }, overallTimeoutMs);
    });
    const requestPromise = remoteClient.initialize(initAbortController.signal);
    requestPromise.catch(() => void 0);
    const response = await Promise.race([requestPromise, timeoutPromise]);
    if (timeoutTimer) {
      clearTimeout(timeoutTimer);
      timeoutTimer = void 0;
    }
    const cancelled = () => initTimedOut || (0, import_lifecycle.isSDKShuttingDown)() || import_client.client.getState() === "stopping" || import_client.client.getState() === "stopped";
    if (cancelled()) {
      return void 0;
    }
    return await activateSDK(remoteClient, response, options, "cold_start", cancelled);
  } catch (error) {
    if ((0, import_lifecycle.isSDKShuttingDown)() || import_client.client.getState() === "stopping" || import_client.client.getState() === "stopped") {
      return void 0;
    }
    logger.error("Telemetry initialization failed; entering dormant state", { error });
    await enterDormantState(error, options);
    if (initTimedOut && import_client.client.getState() !== "stopping" && import_client.client.getState() !== "stopped") {
      try {
        import_client.client.setDisabledReason("disabled: init-timeout");
      } catch {
      }
    }
    return void 0;
  } finally {
    if (timeoutTimer) clearTimeout(timeoutTimer);
  }
}
async function activateSDK(remoteClient, response, options, mode = "cold_start", isCancelled) {
  const logger = (0, import_logger.getLogger)();
  const manager = import_config_manager.ConfigManager.getInstance();
  const activateTimeoutMs = resolveActivateTimeoutMs(options.activateTimeoutMs);
  let activateTimedOut = false;
  let activateExpiryWarned = false;
  let activateTimer;
  const cancelled = () => activateTimedOut || isCancelled?.() || (0, import_lifecycle.isSDKShuttingDown)() || import_client.client.getState() === "stopping" || import_client.client.getState() === "stopped" || import_config_manager.ConfigManager.getCurrent() !== manager;
  if (cancelled()) return void 0;
  const timeoutPromise = new Promise((_, reject) => {
    activateTimer = setTimeout(() => {
      activateTimedOut = true;
      if (!activateExpiryWarned) {
        activateExpiryWarned = true;
        logger.warn("Local telemetry activation timed out; disabling telemetry and failing open", {
          activateTimeoutMs,
          mode
        });
      }
      reject(ACTIVATE_TIMEOUT_SENTINEL);
    }, activateTimeoutMs);
  });
  const activationBody = (async () => {
    (0, import_config_validator.assertRemoteConfig)(response.config);
    const config = manager.initialize(remoteClient, response.config);
    import_client.client.setInitResponse(response);
    import_client.client.applyRemoteIdentity(config);
    const killswitchEngine = import_killswitch_engine.KillswitchEngine.initialize(config.killswitches);
    const isAdaptive = config.sampling.adaptive ?? config.features.adaptiveSampling ?? false;
    const samplingEngine = import_sampling_engine.SamplingEngine.initialize(config.sampling, {
      adaptive: isAdaptive
    });
    const featureController = import_feature_controller.FeatureController.initialize(config.features);
    const limitsEngine = import_limits_engine.LimitsEngine.initialize(config.limits);
    const securityScrubber = import_security_scrubber.SecurityScrubber.initialize(config.privacy);
    const entitlementGate = import_entitlement_gate.EntitlementGate.initialize(config.entitlements);
    import_tenant_isolation.tenantGovernor.configure(config.limits.tenantGovernance);
    import_tenant_isolation.tenantGovernor.start();
    import_persistence_governor.persistenceGovernor.configure(config.limits.persistenceGovernance);
    import_serialization_pool.SerializationPool.initialize(1);
    const persistedEventsPromise = setupPersistentStorage(options.apiKey, config, options);
    const ownsSingleton = () => import_client.client.options === options && (import_config_manager.ConfigManager.getCurrent() === manager || import_config_manager.ConfigManager.getCurrent() === null);
    const transportRouter = await import_transport_router.TransportRouter.initialize(
      config.transport,
      options.apiKey,
      void 0,
      config.limits
    );
    if (cancelled()) {
      try {
        void transportRouter.shutdown().catch(() => void 0);
      } catch {
      }
      if (import_transport_router.TransportRouter.getInstance() === transportRouter) {
        try {
          void import_transport_router.TransportRouter.reset().catch(() => void 0);
        } catch {
        }
      }
      return void 0;
    }
    if (config.killswitches.disableTransport || config.killswitches.disableSDK) transportRouter.disable();
    killswitchEngine.registerSubsystem("disableTransport", {
      shutdown: () => transportRouter.disable(),
      startup: () => {
        if (!manager.getConfig().killswitches.disableSDK) transportRouter.enable();
      }
    });
    killswitchEngine.registerSubsystem("disableSDK", {
      shutdown: () => transportRouter.disable(),
      startup: () => {
        if (!manager.getConfig().killswitches.disableTransport) transportRouter.enable();
      }
    });
    import_cost_governor.costGovernor.updateFromConfig({
      maxSpansPerTrace: config.limits.maxSpansPerTrace,
      maxTraceDurationMs: config.tracing?.maxTraceDurationMs ?? import_internal_defaults.TRACING_DEFAULTS.maxTraceDurationMs
    });
    import_cost_governor.costGovernor.start();
    if (config.metrics) {
      import_cardinality_governor.cardinalityGovernor.configure({
        maxTotalSeries: config.metrics.cardinalityLimit,
        maxDimensionsPerMetric: config.metrics.maxDimensionsPerMetric,
        maxSeriesPerMetric: config.metrics.maxSeriesPerMetric
      });
    }
    import_cardinality_governor.cardinalityGovernor.start();
    import_queue.eventQueue.configure(config.limits.maxQueueSize);
    if (options.plugins?.length) await (0, import_plugins.initializePlugins)(options.plugins, config, import_client.client.metadata);
    if (cancelled()) {
      if (ownsSingleton()) {
        try {
          import_client.client.clearExtensions();
        } catch {
        }
      }
      return void 0;
    }
    const eventProcessors = options.eventProcessors ?? [];
    if (eventProcessors.length > MAX_EVENT_PROCESSORS) {
      logger.warn("Ignoring event processors beyond the configured maximum", {
        configuredProcessors: eventProcessors.length,
        maxProcessors: MAX_EVENT_PROCESSORS
      });
    }
    for (const processor of eventProcessors.slice(0, MAX_EVENT_PROCESSORS)) {
      import_client.client.registerEventProcessor(processor);
    }
    if (options.sourceMaps) {
      const { sourceMapResolver } = await import("../processors/source-map-resolver.js");
      sourceMapResolver.configure({
        sourceMapPaths: options.sourceMaps.paths ? [...options.sourceMaps.paths] : [],
        allowRemoteSourceMaps: options.sourceMaps.allowRemote ?? false,
        embedSourceContent: options.sourceMaps.embedSourceContent ?? false
      });
    }
    if (options.handleSignals !== false) {
      (0, import_lifecycle.registerSignalHandlers)();
    }
    (0, import_session_manager.getSessionManager)();
    import_deduplicator.errorDeduplicator.start();
    import_registry.metricsRegistry.start();
    configureAdaptivePressure(config);
    import_adaptive_pressure.adaptivePressure.start();
    const payloadScrubberPromise = configurePayloadScrubber(config);
    void payloadScrubberPromise.catch(() => {
    });
    const isLight = options.mode === "light";
    const fullMods = isLight ? null : await loadFullModules();
    const resources = await (0, import_otel_suppress.withTracingSuppressed)(
      () => (0, import_resource_detector.detectResourcesAsync)(import_client.client.metadata.sdkVersion, void 0, {
        enabled: options.resourceDetection?.cloudMetadata !== false && !import_client.client.resource?.["cloud.region"],
        timeoutMs: options.resourceDetection?.timeoutMs ?? 300,
        useOtelResources: !isLight
      })
    );
    if (cancelled()) return void 0;
    import_client.client.setDetectedResource((0, import_resource_context.sanitizeResourceAttributes)(resources));
    const startTracing = async () => {
      if (cancelled() || !fullMods) return;
      const active = manager.getConfig();
      if (active.killswitches.disableTracing) return;
      fullMods.tracer.initTracer(active, import_client.client.resource ?? resources, options.tailSampling !== false, options.otlpTraces);
      fullMods.autoInstrument.registerAutoInstrumentations();
      await fullMods.autoInstrument.waitForPendingInstrumentations();
      if (cancelled() && ownsSingleton()) {
        await stopTracing();
      }
    };
    const stopTracing = async () => {
      if (!fullMods) return;
      await fullMods.tracer.shutdownTracer();
      fullMods.autoInstrument.resetAutoInstrumentations();
    };
    if (options.mode !== "light") await featureController.register("tracing", startTracing, stopTracing);
    if (cancelled()) return void 0;
    killswitchEngine.registerSubsystem("disableTracing", {
      shutdown: stopTracing,
      startup: () => {
        if (featureController.isEnabled("tracing")) return startTracing();
      }
    });
    const startMetrics = () => {
      if (cancelled() || !fullMods) return;
      const active = manager.getConfig();
      if (active.killswitches.disableMetrics) return;
      fullMods.otelMetricsMod.otelMetrics.init(
        {
          service: active.sdk.service ?? active.sdk.projectId,
          environment: import_client.client.metadata.environment,
          release: import_client.client.metadata.release
        },
        {
          maxHistogramBuckets: 160,
          percentiles: [50, 75, 90, 95, 99],
          cardinalityLimit: active.metrics?.cardinalityLimit ?? 2e3,
          otlp: options.otlpMetrics
        },
        import_client.client.resource ?? resources
      );
    };
    import_runtime_metrics_subsystem.RuntimeMetricsSubsystem.getInstance().configure(config);
    const stopMetrics = async () => {
      import_runtime_metrics_subsystem.RuntimeMetricsSubsystem.getInstance().stop();
      if (fullMods) await fullMods.otelMetricsMod.otelMetrics.shutdown();
    };
    await featureController.register("metrics", startMetrics, stopMetrics);
    if (cancelled()) return void 0;
    killswitchEngine.registerSubsystem("disableMetrics", {
      shutdown: stopMetrics,
      startup: () => {
        if (featureController.isEnabled("metrics")) startMetrics();
      }
    });
    await featureController.register(
      "errors",
      () => {
        if (cancelled()) return;
        const active = manager.getConfig();
        if (!active.killswitches.disableErrors && import_entitlement_gate.EntitlementGate.isAllowed("errors")) (0, import_global_errors.setupGlobalErrorHandlers)();
      },
      () => (0, import_global_errors.resetGlobalErrorHandlers)()
    );
    if (cancelled()) return void 0;
    killswitchEngine.registerSubsystem("disableErrors", {
      shutdown: () => (0, import_global_errors.resetGlobalErrorHandlers)(),
      startup: () => {
        if (featureController.isEnabled("errors") && import_entitlement_gate.EntitlementGate.isAllowed("errors")) (0, import_global_errors.setupGlobalErrorHandlers)();
      }
    });
    let otlpLogPipeline = null;
    await featureController.register(
      "logging",
      async () => {
        if (cancelled()) return;
        const active = manager.getConfig();
        if (!isLight && options.otlpLogs && !otlpLogPipeline) {
          const { createOtlpLogPipeline } = await import("../logs/otlp-log-processor.js");
          if (cancelled()) return;
          const baseAttrs = {
            "service.name": active.sdk.service ?? active.sdk.projectId,
            "service.version": import_client.client.metadata.release,
            "deployment.environment.name": import_client.client.metadata.environment
          };
          const rawRes = import_client.client.resource ?? resources;
          for (const [k, v] of Object.entries(rawRes)) {
            if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") baseAttrs[k] = v;
          }
          otlpLogPipeline = createOtlpLogPipeline(options.otlpLogs, baseAttrs);
        }
        const subsystem = import_logging_subsystem.LoggingSubsystem.initialize(
          active,
          otlpLogPipeline ? (event) => {
            otlpLogPipeline?.emit(event);
          } : (event) => {
            (0, import_event_pipeline.processEvent)(event);
          },
          import_client.client.metadata
        );
        if (!killswitchEngine.isKilled("disableLogs") && import_entitlement_gate.EntitlementGate.isAllowed("logging")) subsystem.start();
      },
      async () => {
        import_logging_subsystem.LoggingSubsystem.reset();
        if (otlpLogPipeline) {
          const current = otlpLogPipeline;
          otlpLogPipeline = null;
          await current.shutdown();
        }
      }
    );
    if (cancelled()) return void 0;
    killswitchEngine.registerSubsystem("disableLogs", {
      shutdown: () => import_logging_subsystem.LoggingSubsystem.getInstance()?.stop(),
      startup: () => {
        if (import_entitlement_gate.EntitlementGate.isAllowed("logging")) import_logging_subsystem.LoggingSubsystem.getInstance()?.start();
      }
    });
    if (fullMods) await featureController.register(
      "profiling",
      async () => {
        if (cancelled()) return;
        const active = manager.getConfig();
        const { ProfilingSubsystem } = await import("../subsystems/profiling-subsystem.js");
        if (cancelled()) return;
        const subsystem = ProfilingSubsystem.initialize(
          active,
          (event) => {
            (0, import_event_pipeline.processEvent)(event);
          },
          import_client.client.metadata
        );
        if (!killswitchEngine.isKilled("disableProfiling") && import_entitlement_gate.EntitlementGate.isAllowed("profiling")) {
          await subsystem.start();
          if (cancelled()) {
            try {
              await subsystem.stop();
            } catch {
            }
            if (ProfilingSubsystem.getInstance() === subsystem) {
              try {
                ProfilingSubsystem.reset();
              } catch {
              }
            }
          }
        }
      },
      async () => {
        await import_runtime_modules.runtimeModules.profiling?.stopAndReset();
      }
    );
    if (cancelled()) return void 0;
    killswitchEngine.registerSubsystem("disableProfiling", {
      shutdown: async () => {
        await import_runtime_modules.runtimeModules.profiling?.getInstance()?.stop();
      },
      startup: async () => {
        if (import_entitlement_gate.EntitlementGate.isAllowed("profiling")) await import_runtime_modules.runtimeModules.profiling?.getInstance()?.start();
      }
    });
    await featureController.register(
      "crons",
      async () => {
        if (cancelled()) return;
        const { CronSubsystem } = await import("../subsystems/cron-subsystem.js");
        if (cancelled()) return;
        CronSubsystem.initialize((event) => {
          (0, import_event_pipeline.processEvent)(event);
        }, import_client.client.metadata, manager.getConfig().crons);
      },
      () => import_runtime_modules.runtimeModules.cron?.reset()
    );
    if (cancelled()) return void 0;
    manager.setApplier(new import_config_applier.ConfigApplier({
      identity: async ({ previous, current }) => {
        import_client.client.applyRemoteIdentity(current);
        import_logging_subsystem.LoggingSubsystem.getInstance()?.updateMetadata(import_client.client.metadata);
        import_runtime_modules.runtimeModules.profiling?.getInstance()?.updateMetadata(import_client.client.metadata);
        import_runtime_modules.runtimeModules.cron?.getInstance()?.updateMetadata(import_client.client.metadata);
        if (previous.features.tracing && current.features.tracing && !previous.killswitches.disableTracing && !current.killswitches.disableTracing) {
          await stopTracing();
          await startTracing();
        }
        if (previous.features.metrics && current.features.metrics && !previous.killswitches.disableMetrics && !current.killswitches.disableMetrics) {
          await stopMetrics();
          startMetrics();
        }
      },
      killswitches: async ({ diff, current }) => {
        await killswitchEngine.handleConfigChange(diff, current);
      },
      sampling: ({ diff, current }) => {
        samplingEngine.handleConfigChange(diff, current);
        if (diff.changes.has("sampling.profiles")) updateProfilingConfig(current);
      },
      features: async ({ diff, current }) => {
        await featureController.handleConfigChange(diff, current);
        if (pressureFeaturesChanged(diff)) configureAdaptivePressure(current);
        import_runtime_metrics_subsystem.RuntimeMetricsSubsystem.getInstance().handleConfigChange(diff, current);
      },
      limits: ({ diff, current }) => {
        limitsEngine.handleConfigChange(diff, current);
        if (diff.changes.has("limits.tenantGovernance")) {
          import_tenant_isolation.tenantGovernor.configure(current.limits.tenantGovernance);
        }
        import_persistence_governor.persistenceGovernor.configure(current.limits.persistenceGovernance);
        if (diff.changes.has("limits.maxMemoryMb")) configureAdaptivePressure(current);
        if (diff.changes.has("limits.maxQueueSize")) import_queue.eventQueue.configure(current.limits.maxQueueSize);
        if (diff.changes.has("limits.maxSpansPerTrace") || diff.changes.has("tracing.maxTraceDurationMs")) {
          import_cost_governor.costGovernor.updateFromConfig({
            maxSpansPerTrace: current.limits.maxSpansPerTrace,
            maxTraceDurationMs: current.tracing?.maxTraceDurationMs ?? import_internal_defaults.TRACING_DEFAULTS.maxTraceDurationMs
          });
        }
      },
      privacy: async ({ diff, current }) => {
        securityScrubber.handleConfigChange(diff, current);
        await configurePayloadScrubber(current);
      },
      transport: async ({ diff, current }) => {
        await transportRouter.handleConfigChange(diff, current);
      },
      instrumentation: ({ diff, previous, current }) => {
        if (options.mode === "light") return;
        const tracingLifecycleChanged = diff.sdkChanged || diff.changes.has("features.tracing") || diff.changes.has("killswitches.disableTracing") || diff.changes.has("entitlements.tracing") || diff.changes.has("entitlements.customSpans");
        if (fullMods && !tracingLifecycleChanged && previous.features.tracing && current.features.tracing && !killswitchEngine.isKilled("disableTracing")) {
          fullMods.autoInstrument.resetAutoInstrumentations();
          fullMods.autoInstrument.registerAutoInstrumentations();
        }
      },
      entitlements: async ({ diff, current }) => {
        await entitlementGate.handleConfigChange(diff, current);
        if (fullMods && (diff.changes.has("entitlements.tracing") || diff.changes.has("entitlements.customSpans")) && current.features.tracing && !current.killswitches.disableTracing) {
          fullMods.autoInstrument.resetAutoInstrumentations();
          fullMods.autoInstrument.registerAutoInstrumentations();
        }
        if (diff.changes.has("entitlements.logging")) {
          if (current.entitlements.logging && current.features.logging && !current.killswitches.disableLogs) {
            import_logging_subsystem.LoggingSubsystem.getInstance()?.start();
          } else {
            import_logging_subsystem.LoggingSubsystem.getInstance()?.stop();
          }
        }
        if (fullMods && diff.changes.has("entitlements.profiling") && current.entitlements.profiling && current.features.profiling && !current.killswitches.disableProfiling) {
          await import_runtime_modules.runtimeModules.profiling?.getInstance()?.start();
        }
        if (diff.changes.has("entitlements.errors")) {
          if (current.entitlements.errors && current.features.errors && !current.killswitches.disableErrors) {
            (0, import_global_errors.setupGlobalErrorHandlers)();
          } else {
            (0, import_global_errors.resetGlobalErrorHandlers)();
          }
        }
      },
      offlineQueue: ({ current }) => {
        if (options.offlineQueue === void 0 || options.offlineQueue === true) {
          import_persistent_storage.persistentStorage.updateLimits({
            enabled: options.offlineQueue === true || current.offlineQueue?.enabled === true,
            maxFileSizeBytes: current.offlineQueue?.maxFileSizeBytes,
            maxEvents: current.offlineQueue?.maxEvents,
            eventTtlMs: current.offlineQueue?.eventTtlMs,
            ioTimeoutMs: current.offlineQueue?.ioTimeoutMs
          });
        }
      },
      metrics: ({ diff, current }) => {
        import_runtime_metrics_subsystem.RuntimeMetricsSubsystem.getInstance().handleConfigChange(diff, current);
        if (current.metrics) {
          import_cardinality_governor.cardinalityGovernor.configure({
            maxTotalSeries: current.metrics.cardinalityLimit,
            maxDimensionsPerMetric: current.metrics.maxDimensionsPerMetric,
            maxSeriesPerMetric: current.metrics.maxSeriesPerMetric
          });
        }
      },
      tracing: ({ current }) => {
        import_cost_governor.costGovernor.updateFromConfig({
          maxSpansPerTrace: current.limits.maxSpansPerTrace,
          maxTraceDurationMs: current.tracing?.maxTraceDurationMs ?? import_internal_defaults.TRACING_DEFAULTS.maxTraceDurationMs
        });
      }
    }));
    if (fullMods) await fullMods.autoInstrument.waitForPendingInstrumentations();
    await payloadScrubberPromise;
    if (cancelled()) return void 0;
    const persistedEvents = await persistedEventsPromise;
    if (cancelled()) return void 0;
    (0, import_lifecycle.registerBeforeExitFlushHandler)();
    (0, import_lifecycle.registerExitPersistenceHandler)();
    import_client.client.markInitialized();
    import_persistent_storage.persistentStorage.watchVolume((events) => replayBufferedEvents(events, transportRouter));
    filterBufferedEvents(config);
    setImmediate(() => {
      void replayBufferedEvents(persistedEvents, transportRouter).catch((error) => {
        logger.warn("Background offline event replay failed; events remain eligible for a later replay", { error });
      });
    });
    import_adaptive_pressure.adaptivePressure.resetWarmup();
    const pressureSnapshot = import_adaptive_pressure.adaptivePressure.getSnapshot();
    const quotaSnapshot = import_quota_controller.quotaController.getSnapshot();
    logger.info("Telemetry initialized from remote configuration", {
      mode,
      sdkVersion: import_client.client.metadata.sdkVersion,
      projectId: config.sdk.projectId,
      activeSubsystems: featureController.getActiveSubsystems(),
      pressureState: pressureSnapshot.state,
      pressureScore: pressureSnapshot.score,
      quotaState: quotaSnapshot.state
    });
    return manager.getConfig();
  })();
  activationBody.catch(() => void 0);
  try {
    return await Promise.race([activationBody, timeoutPromise]);
  } catch (error) {
    if (error === ACTIVATE_TIMEOUT_SENTINEL || activateTimedOut) {
      disableTelemetryAfterActivationTimeout(manager, options);
      return void 0;
    }
    if (cancelled()) return void 0;
    logger.error("Telemetry activation failed; entering dormant state", { error });
    await enterDormantState(error, options);
    return void 0;
  } finally {
    if (activateTimer) {
      clearTimeout(activateTimer);
      activateTimer = void 0;
    }
  }
}
function checkInitOptions(options) {
  try {
    (0, import_api_key.validateApiKey)(options.apiKey);
  } catch (err) {
    if (err instanceof import_errors.SDKError) return err;
    return new import_errors.SDKError("apiKey is required", "INVALID_API_KEY");
  }
  const result = import_config.sdkInitOptionsSchema.safeParse(options);
  if (!result.success) {
    const issues = result.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`);
    const isApiKeyIssue = result.error.issues.some((issue) => issue.path.includes("apiKey"));
    return new import_errors.SDKError(
      `Invalid telemetry init options: ${issues.join("; ")}`,
      isApiKeyIssue ? "INVALID_API_KEY" : "INVALID_INIT_OPTIONS",
      { issues }
    );
  }
  return null;
}
function validateInitOptions(options) {
  const error = checkInitOptions(options);
  if (error) throw error;
}
function getQueueUtilization() {
  let utilization = import_queue.eventQueue.getUtilization();
  const health = import_transport_router.TransportRouter.getInstance()?.getHealth();
  if (!health) return utilization;
  for (const route of Object.values(health.routes)) {
    if (route.queueCapacity > 0) {
      utilization = Math.max(utilization, route.queueSize / route.queueCapacity);
    }
  }
  return Math.min(1, Math.max(0, utilization));
}
function configureAdaptivePressure(config) {
  import_adaptive_pressure.adaptivePressure.configure({
    maxMemoryMb: (0, import_memory_detector.resolveMaxMemoryMb)(config.limits.maxMemoryMb),
    getQueueUtilization,
    runtimeMetrics: config.features.runtimeMetrics,
    eventLoopMonitoring: config.features.eventLoopMonitoring,
    gcMonitoring: config.features.gcMonitoring,
    protectApplication: true
  });
}
async function configurePayloadScrubber(config) {
  const { apiPayloadScrubber } = await import("../processors/sanitizer.js");
  apiPayloadScrubber.configure({
    sensitiveHeaders: [...config.privacy.scrubbing.headers],
    sensitiveKeys: [...config.privacy.scrubbing.fields],
    redactRequestBody: !config.privacy.capture.body,
    redactResponseBody: !config.privacy.capture.response
  });
}
function pressureFeaturesChanged(diff) {
  return diff.changes.has("features.runtimeMetrics") || diff.changes.has("features.eventLoopMonitoring") || diff.changes.has("features.gcMonitoring");
}
function updateProfilingConfig(config) {
  import_runtime_modules.runtimeModules.profiling?.getInstance()?.handleConfigChange(config);
}
function filterBufferedEvents(config) {
  import_queue.eventQueue.filter((event) => {
    if (event.type === "error") return config.features.errors && !config.killswitches.disableErrors;
    if (event.type === "request") return config.features.requestCapture && !config.killswitches.disableTracing;
    if (event.type === "metric") return config.features.metrics && !config.killswitches.disableMetrics;
    return true;
  });
}
async function replayBufferedEvents(persisted, router) {
  if (import_transport_router.TransportRouter.getInstance() !== router) return;
  const killswitch = import_killswitch_engine.KillswitchEngine.getInstance();
  if (router && !killswitch?.isSDKDisabled() && persisted.length > 0) {
    let chunkCount = 0;
    let deferredCount = 0;
    for (let index = 0; index < persisted.length; index++) {
      if (index > 0 && index % 100 === 0) await new Promise((resolve) => setImmediate(resolve));
      if (import_transport_router.TransportRouter.getInstance() !== router || (0, import_lifecycle.isSDKShuttingDown)() || import_client.client.getState() === "stopping" || import_client.client.getState() === "stopped") return;
      const ev = persisted[index];
      if (ev && typeof ev === "object" && "type" in ev) {
        if (!router.send(ev)) {
          await router.flushAll();
          if (!router.send(ev)) {
            deferredCount++;
            if (deferredCount === 1 || deferredCount % 1e3 === 0) {
              (0, import_logger.getLogger)().warn("Offline event replay deferred because the transport queue is full", {
                eventId: ev.eventId,
                eventType: ev.type,
                deferredCount
              });
            }
            continue;
          }
        }
        chunkCount++;
      }
      if (chunkCount >= 1e3) {
        await router.flushAll();
        chunkCount = 0;
      }
    }
  }
  if (import_transport_router.TransportRouter.getInstance() !== router || (0, import_lifecycle.isSDKShuttingDown)() || import_client.client.getState() === "stopping" || import_client.client.getState() === "stopped") return;
  const buffered = import_queue.eventQueue.drainAll();
  for (let index = 0; index < buffered.length; index++) {
    const accepted = (0, import_event_pipeline.processEvent)(buffered[index]);
    if (!accepted && ((0, import_lifecycle.isSDKShuttingDown)() || import_client.client.getState() === "stopping" || import_client.client.getState() === "stopped")) {
      import_persistent_storage.persistentStorage.persist(buffered[index]);
    }
    if ((index + 1) % 100 === 0) {
      await new Promise((resolve) => setImmediate(resolve));
    }
  }
}
function setupPersistentStorage(apiKey, config, options) {
  const apiKeyHash = (0, import_node_crypto.createHash)("sha256").update(apiKey).digest("hex");
  const optQueue = options.offlineQueue;
  const remoteQueue = config.offlineQueue;
  let enabled = remoteQueue?.enabled ?? false;
  let directory;
  let maxFileSizeBytes = remoteQueue?.maxFileSizeBytes;
  let maxEvents = remoteQueue?.maxEvents;
  let eventTtlMs = remoteQueue?.eventTtlMs;
  let ioTimeoutMs = remoteQueue?.ioTimeoutMs;
  if (optQueue === false) {
    enabled = false;
  } else if (optQueue === true) {
    enabled = true;
  } else if (typeof optQueue === "object" && optQueue !== null) {
    enabled = optQueue.enabled ?? true;
    if (optQueue.directory !== void 0) directory = optQueue.directory;
    if (optQueue.maxFileSizeBytes !== void 0) maxFileSizeBytes = optQueue.maxFileSizeBytes;
    if (optQueue.maxEvents !== void 0) maxEvents = optQueue.maxEvents;
    if (optQueue.eventTtlMs !== void 0) eventTtlMs = optQueue.eventTtlMs;
    if (optQueue.ioTimeoutMs !== void 0) ioTimeoutMs = optQueue.ioTimeoutMs;
  }
  import_persistent_storage.persistentStorage.configure({
    apiKeyHash,
    enabled,
    ...directory !== void 0 ? { directory } : {},
    ...maxFileSizeBytes !== void 0 ? { maxFileSizeBytes } : {},
    ...maxEvents !== void 0 ? { maxEvents } : {},
    ...eventTtlMs !== void 0 ? { eventTtlMs } : {},
    ...ioTimeoutMs !== void 0 ? { ioTimeoutMs } : {}
  });
  if (!enabled) {
    return Promise.resolve([]);
  }
  const persistedEventsPromise = import_persistent_storage.persistentStorage.init();
  void persistedEventsPromise.catch(() => {
  });
  return persistedEventsPromise;
}
async function enterDormantState(_error, options) {
  const logger = (0, import_logger.getLogger)();
  try {
    (0, import_pipeline_dispatch.closePipelineWorker)();
  } catch {
  }
  try {
    await import_transport_router.TransportRouter.reset();
  } catch {
  }
  try {
    import_feature_controller.FeatureController.reset();
  } catch {
  }
  try {
    import_killswitch_engine.KillswitchEngine.reset();
  } catch {
  }
  try {
    import_entitlement_gate.EntitlementGate.reset();
  } catch {
  }
  try {
    import_sampling_engine.SamplingEngine.reset();
  } catch {
  }
  try {
    import_limits_engine.LimitsEngine.reset();
  } catch {
  }
  try {
    import_security_scrubber.SecurityScrubber.reset();
  } catch {
  }
  import_config_manager.ConfigManager.reset();
  import_client.client.clearConfig();
  if (import_client.client.getState() !== "stopping" && import_client.client.getState() !== "stopped") {
    if (import_client.client.getState() !== "recovering" && import_client.client.getState() !== "created" && import_client.client.getState() !== "disabled") {
      try {
        import_client.client.setState("recovering");
      } catch {
      }
    }
  }
  const decision = (0, import_retry_classifier.classifyError)(_error);
  const permanent = _error !== void 0 && (decision.permanent || (0, import_retry_classifier.isPermanentError)(_error));
  if (permanent) {
    import_recovery_worker.BackgroundRecoveryWorker.stop();
    logger.warn("Control-plane permanent failure during init; recovery worker will not start", {
      reason: decision.reason
    });
    return;
  }
  const recoveryOptions = options ?? import_client.client.options;
  if (recoveryOptions && !(0, import_lifecycle.isSDKShuttingDown)() && import_client.client.getState() === "recovering") {
    import_recovery_worker.BackgroundRecoveryWorker.start(recoveryOptions, {
      activateFn: async (response) => {
        const recoveryRemoteClient = new import_remote_config_client.RemoteConfigClient({
          apiKey: recoveryOptions.apiKey,
          initTimeoutMs: recoveryOptions.initTimeoutMs ?? 3e3,
          initRetries: 0
        });
        await activateSDK(recoveryRemoteClient, response, recoveryOptions, "recovery");
      }
    });
  }
}
const cleanupFailedInitialization = enterDormantState;
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  DEFAULT_ACTIVATE_TIMEOUT_MS,
  MAX_ACTIVATE_TIMEOUT_MS,
  MIN_ACTIVATE_TIMEOUT_MS,
  activateSDK,
  cleanupFailedInitialization,
  init,
  resolveActivateTimeoutMs
});
