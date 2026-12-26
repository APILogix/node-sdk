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
var lifecycle_exports = {};
__export(lifecycle_exports, {
  emergencyFlush: () => emergencyFlush,
  flush: () => flush,
  isSDKShuttingDown: () => isSDKShuttingDown,
  onBeforeShutdown: () => onBeforeShutdown,
  registerBeforeExitFlushHandler: () => registerBeforeExitFlushHandler,
  registerExitPersistenceHandler: () => registerExitPersistenceHandler,
  registerSignalHandlers: () => registerSignalHandlers,
  resetBeforeExitFlushHandler: () => resetBeforeExitFlushHandler,
  resetSignalHandlers: () => resetSignalHandlers,
  shutdown: () => shutdown,
  waitForShutdownCompletion: () => waitForShutdownCompletion
});
module.exports = __toCommonJS(lifecycle_exports);
var import_queue = require("../transport/queue.js");
var import_transport_router = require("../transport/transport-router.js");
var import_client = require("./client.js");
var import_logger = require("../utils/logger.js");
var import_runtime_modules = require("./runtime-modules.js");
var import_plugins = require("../plugins/index.js");
var import_session_manager = require("../session/session-manager.js");
var import_global_errors = require("../instrumentation/global-errors.js");
var import_deduplicator = require("../processors/deduplicator.js");
var import_scope = require("./scope.js");
var import_persistent_storage = require("../storage/persistent-storage.js");
var import_registry = require("../metrics/registry.js");
var import_event_pipeline = require("./event-pipeline.js");
var import_config_manager = require("./config-manager.js");
var import_feature_controller = require("./feature-controller.js");
var import_killswitch_engine = require("./killswitch-engine.js");
var import_entitlement_gate = require("./entitlement-gate.js");
var import_sampling_engine = require("./sampling-engine.js");
var import_limits_engine = require("./limits-engine.js");
var import_security_scrubber = require("../processors/security-scrubber.js");
var import_logging_subsystem = require("../subsystems/logging-subsystem.js");
var import_runtime_metrics_subsystem = require("../subsystems/runtime-metrics-subsystem.js");
var import_tenant_isolation = require("./tenant-isolation.js");
var import_cardinality_governor = require("../utils/cardinality-governor.js");
var import_adaptive_pressure = require("../utils/adaptive-pressure.js");
var import_load_shedder = require("../transport/load-shedder.js");
var import_serialization_pool = require("../transport/serialization-pool.js");
var import_proxy = require("../utils/proxy.js");
var import_resource_detector = require("../utils/resource-detector.js");
var import_quota_controller = require("./quota-controller.js");
var import_cost_governor = require("../utils/cost-governor.js");
var import_persistence_governor = require("../storage/persistence-governor.js");
var import_fingerprint = require("../processors/fingerprint.js");
var import_recovery_worker = require("./recovery-worker.js");
var import_observe_async_result = require("../utils/observe-async-result.js");
const DEFAULT_SHUTDOWN_TIMEOUT_MS = 1e4;
const HOOK_TIMEOUT_MS = 5e3;
const SUBSYSTEM_STEP_TIMEOUT_MS = 5e3;
let signalHandlersRegistered = false;
let sigTermHandler = null;
let sigIntHandler = null;
let exitPersistenceHandler = null;
let beforeExitFlushHandler = null;
let beforeExitFlushDone = false;
let signalShutdownInFlight = false;
let shuttingDown = false;
let shutdownPromise = null;
let shutdownCompletionPromise = null;
const beforeShutdownHooks = [];
function isSDKShuttingDown() {
  return shuttingDown;
}
function onBeforeShutdown(hook) {
  beforeShutdownHooks.push(hook);
}
function registerExitPersistenceHandler() {
  if (exitPersistenceHandler) return;
  exitPersistenceHandler = () => {
    try {
      if (import_persistent_storage.persistentStorage.isInitialized) {
        const transport = import_transport_router.TransportRouter.getInstance()?.drainAllForExit() ?? [];
        const legacy = import_queue.eventQueue.snapshot();
        import_persistent_storage.persistentStorage.flushSync([...transport, ...legacy]);
      }
    } catch {
    } finally {
      import_logger.stdoutDrainer.flushSync();
      import_logger.stderrDrainer.flushSync();
    }
  };
  process.on("exit", exitPersistenceHandler);
}
function registerBeforeExitFlushHandler() {
  if (beforeExitFlushHandler) return;
  beforeExitFlushDone = false;
  beforeExitFlushHandler = () => {
    if (beforeExitFlushDone) return;
    beforeExitFlushDone = true;
    void flush(2e3).catch(() => void 0);
  };
  process.on("beforeExit", beforeExitFlushHandler);
}
function resetBeforeExitFlushHandler() {
  if (beforeExitFlushHandler) {
    process.removeListener("beforeExit", beforeExitFlushHandler);
    beforeExitFlushHandler = null;
  }
  beforeExitFlushDone = false;
}
function resetExitPersistenceHandler() {
  if (!exitPersistenceHandler) return;
  process.removeListener("exit", exitPersistenceHandler);
  exitPersistenceHandler = null;
}
async function shutdown(timeoutMs) {
  if ((0, import_global_errors.isProcessCrashing)()) {
    (0, import_logger.getLogger)().warn("Shutdown requested while process is crashing \u2014 yielding to emergency crash flush");
    if (shutdownPromise) return shutdownPromise;
    return {
      completed: false,
      timedOut: false,
      durationMs: 0,
      remainingEvents: import_queue.eventQueue.size(),
      deadLetterCount: import_queue.eventQueue.getDeadLetterCount(),
      stepErrors: [{ step: "crash_flush_in_progress", error: new Error("Emergency crash flush is active") }]
    };
  }
  if (shutdownPromise) {
    (0, import_logger.getLogger)().debug("Shutdown already in progress, joining existing call");
    return shutdownPromise;
  }
  shuttingDown = true;
  import_recovery_worker.BackgroundRecoveryWorker.stop();
  if (import_client.client.getState() !== "stopping" && import_client.client.getState() !== "stopped") {
    import_client.client.setState("stopping");
  }
  const promise = runShutdown(timeoutMs);
  shutdownPromise = promise;
  return promise;
}
async function waitForShutdownCompletion() {
  const completion = shutdownCompletionPromise;
  if (completion) await completion;
}
async function flush(timeoutMs = 4e3) {
  const deadline = Date.now() + Math.max(0, timeoutMs);
  let timer;
  try {
    await Promise.race([
      flushWithinDeadline(deadline),
      new Promise((resolve) => {
        timer = setTimeout(resolve, Math.max(0, timeoutMs));
      })
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
async function flushWithinDeadline(deadline, reason = "other") {
  if (Date.now() >= deadline) return;
  for (const plugin of import_client.client.plugins) {
    if (typeof plugin.beforeFlush === "function") {
      try {
        const hookId = `plugin:${plugin.meta.name}:beforeFlush`;
        (0, import_observe_async_result.invokeAsyncHook)(hookId, () => plugin.beforeFlush(), "Plugin beforeFlush", {
          pluginName: plugin.meta.name
        });
      } catch (err) {
        (0, import_logger.getLogger)().error("Plugin beforeFlush failed", { plugin: plugin.meta.name, error: err });
      }
    }
  }
  if (import_killswitch_engine.KillswitchEngine.getInstance()?.isSDKDisabled() || import_transport_router.TransportRouter.getInstance()?.isDisabled()) {
    import_load_shedder.pressureMetricAggregator.clear();
    import_queue.eventQueue.clear();
    return;
  }
  if (import_runtime_modules.runtimeModules.tracer) {
    try {
      await import_runtime_modules.runtimeModules.tracer.flushTracer();
    } catch {
    }
  }
  if (Date.now() >= deadline) return;
  try {
    await import_registry.metricsRegistry.flush();
  } catch {
  }
  if (Date.now() >= deadline) return;
  try {
    import_load_shedder.pressureMetricAggregator.flushNow();
  } catch {
  }
  if (Date.now() >= deadline) return;
  if (import_runtime_modules.runtimeModules.otlpLogs) {
    try {
      await import_runtime_modules.runtimeModules.otlpLogs.flush();
    } catch {
    }
  }
  if (Date.now() >= deadline) return;
  await (0, import_event_pipeline.drainPendingEventProcessing)(false);
  if (Date.now() >= deadline) return;
  const router = import_transport_router.TransportRouter.getInstance();
  if (router) {
    await router.flushAll(Math.max(0, deadline - Date.now()), reason);
  }
  await import_persistent_storage.persistentStorage.flush();
}
async function emergencyFlush(timeoutMs = 2e3) {
  const deadline = Date.now() + Math.max(0, timeoutMs);
  try {
    let timer;
    const timeoutPromise = new Promise((resolve) => {
      timer = setTimeout(resolve, timeoutMs);
      if (typeof timer?.unref === "function") timer.unref();
    });
    const drainPromise = (async () => {
      try {
        await (0, import_event_pipeline.drainPendingEventProcessing)(false);
      } catch {
      }
      import_load_shedder.pressureMetricAggregator.flushNow();
      import_load_shedder.pressureMetricAggregator.stop();
      const router = import_transport_router.TransportRouter.getInstance();
      if (router) {
        await router.flushAll(Math.max(0, deadline - Date.now()), "shutdown");
      }
    })();
    await Promise.race([drainPromise, timeoutPromise]);
    if (timer) clearTimeout(timer);
    try {
      if (import_persistent_storage.persistentStorage.isInitialized) {
        import_load_shedder.pressureMetricAggregator.flushNow();
        import_load_shedder.pressureMetricAggregator.stop();
        const router = import_transport_router.TransportRouter.getInstance();
        const residual = router ? router.drainAllForExit(true) : [];
        const legacy = import_queue.eventQueue.snapshot();
        const undelivered = [...residual, ...legacy];
        import_persistent_storage.persistentStorage.flushSync(undelivered);
      }
    } catch {
    }
  } catch {
  }
}
function registerSignalHandlers() {
  if (signalHandlersRegistered) return;
  const logger = (0, import_logger.getLogger)();
  const handleSignal = async (signal) => {
    if (signalShutdownInFlight) {
      logger.warn(`Received secondary ${signal} during active shutdown \u2014 ignoring duplicate`);
      return;
    }
    signalShutdownInFlight = true;
    if (process.listenerCount(signal) > 1) {
      try {
        await flush(2e3);
      } catch (err) {
        logger.error("Flush failed after signal", { signal, error: err });
      } finally {
        resetSignalHandlers();
      }
      return;
    }
    logger.debug(`Received ${signal} \u2014 initiating graceful shutdown`);
    const signalBudget = resolveTimeout(void 0);
    try {
      await shutdown(signalBudget);
    } catch (err) {
      logger.error("Shutdown failed after signal", { signal, error: err });
    } finally {
      resetSignalHandlers();
      if (process.listenerCount(signal) === 0) {
        process.kill(process.pid, signal);
      }
    }
  };
  sigTermHandler = () => {
    void handleSignal("SIGTERM");
  };
  sigIntHandler = () => {
    void handleSignal("SIGINT");
  };
  process.on("SIGTERM", sigTermHandler);
  process.on("SIGINT", sigIntHandler);
  signalHandlersRegistered = true;
}
function resetSignalHandlers() {
  if (sigTermHandler) {
    process.removeListener("SIGTERM", sigTermHandler);
    sigTermHandler = null;
  }
  if (sigIntHandler) {
    process.removeListener("SIGINT", sigIntHandler);
    sigIntHandler = null;
  }
  signalHandlersRegistered = false;
  signalShutdownInFlight = false;
}
async function runShutdown(timeoutMs) {
  const logger = (0, import_logger.getLogger)();
  const startedAt = Date.now();
  const timeout = resolveTimeout(timeoutMs);
  const deadline = startedAt + timeout;
  const stepErrors = [];
  logger.debug("Telemetry shutdown started", {
    queuedEventCount: import_queue.eventQueue.size(),
    timeoutMs: timeout
  });
  let timedOut = false;
  let timer;
  const timeoutPromise = new Promise((resolve) => {
    timer = setTimeout(() => resolve("timeout"), timeout);
    if (typeof timer?.unref === "function") timer.unref();
  });
  const completion = (async () => {
    try {
      await runOrchestratedShutdown(stepErrors, deadline);
    } catch (err) {
      stepErrors.push({ step: "orchestrator", error: err });
    }
    if (import_client.client.getState() === "stopping") {
      try {
        import_client.client.setState("stopped");
      } catch {
      }
    }
    await runUnconditionalCleanup(stepErrors, deadline);
  })();
  shutdownCompletionPromise = completion;
  void completion.finally(() => {
    if (shutdownCompletionPromise === completion) {
      shutdownCompletionPromise = null;
      shutdownPromise = null;
      shuttingDown = false;
    }
  }).catch(() => void 0);
  try {
    const outcome = await Promise.race([
      completion.then(() => "done"),
      timeoutPromise
    ]);
    timedOut = outcome === "timeout";
  } finally {
    if (timer) clearTimeout(timer);
  }
  if (timedOut) {
    logger.warn("Shutdown deadline reached \u2014 cleanup continues under exclusive ownership", {
      remainingEvents: import_queue.eventQueue.size(),
      durationMs: Date.now() - startedAt
    });
    if (import_client.client.getState() === "stopping") {
      try {
        import_client.client.setState("stopped");
      } catch {
      }
    }
  }
  const result = {
    completed: !timedOut && stepErrors.length === 0,
    timedOut,
    durationMs: Date.now() - startedAt,
    remainingEvents: import_queue.eventQueue.size(),
    deadLetterCount: import_queue.eventQueue.getDeadLetterCount(),
    stepErrors: Object.freeze([...stepErrors])
  };
  logger.debug("Telemetry shutdown completed", {
    timedOut: result.timedOut,
    durationMs: result.durationMs,
    deadLetterCount: result.deadLetterCount,
    stepErrorCount: result.stepErrors.length
  });
  import_logger.stdoutDrainer.flushSync();
  import_logger.stderrDrainer.flushSync();
  return result;
}
async function runOrchestratedShutdown(stepErrors, deadline) {
  const hooks = [...beforeShutdownHooks];
  for (let i = 0; i < hooks.length; i++) {
    const hook = hooks[i];
    if (!hook) continue;
    await runStep(
      `beforeShutdown[${i}]`,
      () => withTimeout(hook(), HOOK_TIMEOUT_MS, "beforeShutdown hook timed out"),
      stepErrors
    );
  }
  import_queue.eventQueue.setShuttingDown(true);
  await runStep(
    "metrics.pre-teardown-flush",
    () => withTimeout(import_registry.metricsRegistry.flush(true), SUBSYSTEM_STEP_TIMEOUT_MS, "metrics pre-teardown flush timed out"),
    stepErrors
  );
  const featureController = import_feature_controller.FeatureController.getInstance();
  if (featureController) {
    await runStep(
      "feature-controller.teardownAll",
      () => withTimeout(featureController.teardownAll(), SUBSYSTEM_STEP_TIMEOUT_MS, "teardownAll timed out"),
      stepErrors
    );
  }
  await runStep(
    "tracer.flush",
    () => import_runtime_modules.runtimeModules.tracer ? withTimeout(import_runtime_modules.runtimeModules.tracer.flushTracer(), SUBSYSTEM_STEP_TIMEOUT_MS, "tracer flush timed out") : Promise.resolve(),
    stepErrors
  );
  await runStep(
    "event-pipeline.drain",
    () => withTimeout((0, import_event_pipeline.drainPendingEventProcessing)(true), SUBSYSTEM_STEP_TIMEOUT_MS, "event pipeline drain timed out"),
    stepErrors
  );
  await runStep("metrics.flush", async () => {
    await import_registry.metricsRegistry.flush();
    if (import_runtime_modules.runtimeModules.otelMetrics) await withTimeout(import_runtime_modules.runtimeModules.otelMetrics.shutdown(), SUBSYSTEM_STEP_TIMEOUT_MS, "metrics shutdown timed out");
    import_runtime_metrics_subsystem.RuntimeMetricsSubsystem.resetInstance();
    import_registry.metricsRegistry.stop();
  }, stepErrors);
  await runStep(
    "transport.flush",
    () => withTimeout(flushWithinDeadline(deadline, "shutdown"), Math.max(1, deadline - Date.now()), "transport flush timed out"),
    stepErrors
  );
  await runStep(
    "plugins.teardown",
    () => withTimeout((0, import_plugins.teardownPlugins)(), SUBSYSTEM_STEP_TIMEOUT_MS, "plugin teardown timed out"),
    stepErrors
  );
  await runStep(
    "tracer.shutdown",
    () => import_runtime_modules.runtimeModules.tracer ? withTimeout(import_runtime_modules.runtimeModules.tracer.shutdownTracer(), SUBSYSTEM_STEP_TIMEOUT_MS, "tracer shutdown timed out") : Promise.resolve(),
    stepErrors
  );
  await runStep("cron.reset", () => Promise.resolve(import_runtime_modules.runtimeModules.cron?.reset()), stepErrors);
  await runStep("logging.reset", async () => {
    import_logging_subsystem.LoggingSubsystem.reset();
    if (import_runtime_modules.runtimeModules.otlpLogs) {
      await withTimeout(import_runtime_modules.runtimeModules.otlpLogs.shutdown(), SUBSYSTEM_STEP_TIMEOUT_MS, "otlp logs shutdown timed out");
    }
  }, stepErrors);
  await runStep("session.reset", () => Promise.resolve((0, import_session_manager.resetSessionManager)()), stepErrors);
  await runStep("global-errors.reset", () => Promise.resolve((0, import_global_errors.resetGlobalErrorHandlers)()), stepErrors);
  await runStep("deduplicator.stop", () => {
    import_deduplicator.errorDeduplicator.stop();
    import_deduplicator.errorDeduplicator.reset();
    return Promise.resolve();
  }, stepErrors);
  await runStep("persistent-storage.drain", async () => {
    const killed = Boolean(import_killswitch_engine.KillswitchEngine.getInstance()?.isSDKDisabled() || import_transport_router.TransportRouter.getInstance()?.isDisabled());
    if (killed) {
      import_load_shedder.pressureMetricAggregator.clear();
      import_queue.eventQueue.clear();
    } else {
      import_load_shedder.pressureMetricAggregator.flushNow();
    }
    import_load_shedder.pressureMetricAggregator.stop();
    const router = import_transport_router.TransportRouter.getInstance();
    if (router) {
      const residual = await router.shutdown(Math.max(0, deadline - Date.now()));
      if (!killed && residual.length > 0) {
        if (import_persistent_storage.persistentStorage.isInitialized) {
          (0, import_logger.getLogger)().warn(`${residual.length} event(s) could not be sent before shutdown and were saved locally for retry on next start.`);
          (0, import_logger.getLogger)().debug("Persisting undelivered events from transport queues for replay on next start", {
            count: residual.length
          });
          import_persistent_storage.persistentStorage.persistBatch(residual);
        } else {
          (0, import_logger.getLogger)().warn(`${residual.length} event(s) could not be sent before shutdown and were dropped (offlineQueue is disabled).`);
        }
      }
    }
    const legacyRemaining = killed ? [] : import_queue.eventQueue.drainAll();
    if (killed) import_queue.eventQueue.clear();
    for (const event of legacyRemaining) {
      import_persistent_storage.persistentStorage.persist(event);
    }
    await import_persistent_storage.persistentStorage.flush();
  }, stepErrors);
  await runStep(
    "persistent-storage.shutdown",
    () => withTimeout(import_persistent_storage.persistentStorage.shutdown(), SUBSYSTEM_STEP_TIMEOUT_MS, "persistent storage shutdown timed out"),
    stepErrors
  );
}
async function runUnconditionalCleanup(stepErrors, deadline) {
  await runStep("transport-router.shutdown", async () => {
    import_load_shedder.pressureMetricAggregator.flushNow();
    import_load_shedder.pressureMetricAggregator.stop();
    const router = import_transport_router.TransportRouter.getInstance();
    if (router) {
      await router.shutdown(Math.max(0, deadline - Date.now()));
    }
  }, stepErrors);
  runSync("event-queue.clear", () => import_queue.eventQueue.clear(), stepErrors);
  runSync("event-queue.shutdown-flag", () => import_queue.eventQueue.setShuttingDown(false), stepErrors);
  runSync("event-pipeline.reset", () => (0, import_event_pipeline.resetEventPipeline)(), stepErrors);
  runSync("async-hooks.reset", () => (0, import_observe_async_result.resetAsyncHooks)(), stepErrors);
  runSync("client.clear", () => import_client.client.clear(), stepErrors);
  runSync("config-manager.reset", () => import_config_manager.ConfigManager.reset(), stepErrors);
  runSync("feature-controller.reset", () => import_feature_controller.FeatureController.reset(), stepErrors);
  runSync("killswitch-engine.reset", () => import_killswitch_engine.KillswitchEngine.reset(), stepErrors);
  runSync("entitlement-gate.reset", () => import_entitlement_gate.EntitlementGate.reset(), stepErrors);
  runSync("sampling-engine.reset", () => import_sampling_engine.SamplingEngine.reset(), stepErrors);
  runSync("limits-engine.reset", () => import_limits_engine.LimitsEngine.reset(), stepErrors);
  runSync("security-scrubber.reset", () => import_security_scrubber.SecurityScrubber.reset(), stepErrors);
  runSync("logging-subsystem.reset", () => import_logging_subsystem.LoggingSubsystem.reset(), stepErrors);
  runSync("global-errors.reset", () => (0, import_global_errors.resetGlobalErrorHandlers)(), stepErrors);
  runSync("cron-subsystem.reset", () => import_runtime_modules.runtimeModules.cron?.reset(), stepErrors);
  runSync("runtime-metrics-subsystem.reset", () => import_runtime_metrics_subsystem.RuntimeMetricsSubsystem.resetInstance(), stepErrors);
  runSync("session.reset", () => (0, import_session_manager.resetSessionManager)(), stepErrors);
  runSync("signal-handlers.reset", () => resetSignalHandlers(), stepErrors);
  runSync("before-exit-handler.reset", () => resetBeforeExitFlushHandler(), stepErrors);
  runSync("auto-instrumentations.reset", () => import_runtime_modules.runtimeModules.autoInstrument?.resetAutoInstrumentations(), stepErrors);
  runSync("tenant-governor.shutdown", () => {
    import_tenant_isolation.tenantGovernor.shutdown();
    import_tenant_isolation.tenantGovernor.reset();
  }, stepErrors);
  runSync("cardinality-governor.shutdown", () => {
    import_cardinality_governor.cardinalityGovernor.shutdown();
    import_cardinality_governor.cardinalityGovernor.reset();
  }, stepErrors);
  runSync("adaptive-pressure.stop", () => import_adaptive_pressure.adaptivePressure.stop(), stepErrors);
  runSync("quota-controller.reset", () => import_quota_controller.QuotaController.reset(), stepErrors);
  runSync("cost-governor.shutdown", () => {
    import_cost_governor.costGovernor.shutdown();
    import_cost_governor.costGovernor.reset();
  }, stepErrors);
  runSync("persistence-governor.reset", () => import_persistence_governor.persistenceGovernor.reset(), stepErrors);
  runSync("fingerprint-cache.reset", () => (0, import_fingerprint.resetFingerprintCache)(), stepErrors);
  runSync("trace-deduplicator.reset", () => import_deduplicator.traceDeduplicator.reset(), stepErrors);
  runSync("span-duration.reset", () => import_runtime_modules.runtimeModules.spanDuration?.reset(), stepErrors);
  runSync("source-context.reset", () => import_runtime_modules.runtimeModules.sourceContext?.reset(), stepErrors);
  runSync("resource-cache.reset", () => (0, import_resource_detector.resetResourceCache)(), stepErrors);
  runSync("proxy.reset", () => (0, import_proxy.resetProxyDispatcher)(), stepErrors);
  runSync("scope.clear", () => (0, import_scope.clearScope)(), stepErrors);
  await runStep("serialization-pool.reset", async () => {
    await withTimeout(import_serialization_pool.SerializationPool.reset(), SUBSYSTEM_STEP_TIMEOUT_MS, "serialization pool reset timed out");
  }, stepErrors);
  beforeShutdownHooks.length = 0;
  runSync("exit-persistence-handler.reset", () => resetExitPersistenceHandler(), stepErrors);
}
async function runStep(step, fn, errors) {
  try {
    await fn();
  } catch (error) {
    (0, import_logger.getLogger)().warn(`Shutdown step failed: ${step}`, { error });
    errors.push({ step, error });
  }
}
function runSync(step, fn, errors) {
  try {
    fn();
  } catch (error) {
    (0, import_logger.getLogger)().warn(`Shutdown step failed: ${step}`, { error });
    errors.push({ step, error });
  }
}
async function withTimeout(promise, timeoutMs, message) {
  let timer;
  try {
    return await Promise.race([
      Promise.resolve(promise),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), timeoutMs);
        if (typeof timer?.unref === "function") timer.unref();
      })
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
function resolveTimeout(timeoutMs) {
  if (typeof timeoutMs === "number" && timeoutMs > 0) return timeoutMs;
  try {
    const configured = import_client.client.options?.shutdownTimeoutMs;
    if (typeof configured === "number" && configured > 0) return configured;
  } catch {
  }
  return DEFAULT_SHUTDOWN_TIMEOUT_MS;
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  emergencyFlush,
  flush,
  isSDKShuttingDown,
  onBeforeShutdown,
  registerBeforeExitFlushHandler,
  registerExitPersistenceHandler,
  registerSignalHandlers,
  resetBeforeExitFlushHandler,
  resetSignalHandlers,
  shutdown,
  waitForShutdownCompletion
});
