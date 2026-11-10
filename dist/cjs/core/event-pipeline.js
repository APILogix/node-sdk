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
var event_pipeline_exports = {};
__export(event_pipeline_exports, {
  drainPendingEventProcessing: () => drainPendingEventProcessing,
  enqueueEvent: () => enqueueEvent,
  processEvent: () => processEvent,
  processEventAsync: () => processEventAsync,
  resetEventPipeline: () => resetEventPipeline
});
module.exports = __toCommonJS(event_pipeline_exports);
var import_client = require("./client.js");
var import_context = require("./context.js");
var import_queue = require("../transport/queue.js");
var import_normalizer = require("../processors/normalizer.js");
var import_sanitizer = require("../processors/sanitizer.js");
var import_logger = require("../utils/logger.js");
var import_uuid = require("../utils/uuid.js");
var import_time = require("../utils/time.js");
var import_deduplicator = require("../processors/deduplicator.js");
var import_source_map_resolver = require("../processors/source-map-resolver.js");
var import_security_scrubber = require("../processors/security-scrubber.js");
var import_source_context = require("../processors/source-context.js");
var import_scope = require("./scope.js");
var import_load_shedder = require("../transport/load-shedder.js");
var import_lifecycle = require("./lifecycle.js");
var import_quota_controller = require("./quota-controller.js");
var import_event_receipt = require("./event-receipt.js");
var import_killswitch_engine = require("./killswitch-engine.js");
var import_sampling_engine = require("./sampling-engine.js");
var import_entitlement_gate = require("./entitlement-gate.js");
var import_limits_engine = require("./limits-engine.js");
var import_transport_router = require("../transport/transport-router.js");
var import_config_manager = require("./config-manager.js");
var import_internal_defaults = require("../constants/internal-defaults.js");
var import_session_manager = require("../session/session-manager.js");
var import_tenant_isolation = require("./tenant-isolation.js");
var import_console_debug = require("../utils/console-debug.js");
const PLUGIN_TIMEOUT_MS = 50;
const EVENT_PROCESSOR_TIMEOUT_MS = 50;
const DEFAULT_BEFORE_SEND_TIMEOUT_MS = 1e3;
class AsyncWorkTimeoutError extends Error {
  constructor(message) {
    super(message);
    this.name = "AsyncWorkTimeoutError";
  }
}
const SOURCE_CONTEXT_TIMEOUT_MS = 250;
const SOURCE_MAP_TIMEOUT_MS = 250;
const MAX_PENDING_PIPELINES = 1e3;
const pendingPipelines = /* @__PURE__ */ new Set();
let pendingPipelineDrops = 0;
let preInitDrops = 0;
let pipelineDraining = false;
function enqueueEvent(rawEvent) {
  const logger = (0, import_logger.getLogger)();
  const rawRecord = rawEvent;
  const rawEventType = rawRecord["type"];
  const eventType = typeof rawEventType === "string" ? rawEventType.slice(0, 256) : "unknown";
  const rawEventId = rawEvent["eventId"];
  const eventId = typeof rawEventId === "string" && rawEventId.length > 0 && rawEventId.length <= 256 ? rawEventId : (0, import_uuid.generateId)();
  const internalTelemetry = isInternalTelemetryEvent(rawEvent);
  const isFatalCrash = rawRecord["type"] === "error" && (rawRecord["severity"] === "fatal" || rawRecord["mechanism"] === "uncaughtException" || typeof rawRecord["mechanism"] === "object" && rawRecord["mechanism"] !== null && rawRecord["mechanism"]["type"] === "uncaughtException");
  (0, import_console_debug.sdkConsoleDebug)("event accepted", {
    eventType,
    eventId,
    initialized: import_client.client.initialized,
    internalTelemetry,
    isFatalCrash
  });
  if ((0, import_lifecycle.isSDKShuttingDown)() && !internalTelemetry && !isFatalCrash) {
    logger.debug("Event rejected \u2014 telemetry is shutting down", { eventType });
    return (0, import_event_receipt.rejectedReceipt)(eventId, "sdk_shutting_down");
  }
  if (pipelineDraining && !internalTelemetry && !isFatalCrash) {
    return (0, import_event_receipt.rejectedReceipt)(eventId, "pipeline_draining");
  }
  if (import_client.client.getState() === "disabled") {
    return (0, import_event_receipt.rejectedReceipt)(eventId, "sdk_disabled");
  }
  const killswitchEngine = import_killswitch_engine.KillswitchEngine.getInstance();
  if (killswitchEngine?.isSDKDisabled()) {
    return (0, import_event_receipt.rejectedReceipt)(eventId, "sdk_disabled_by_killswitch");
  }
  if (import_client.client.initialized && pendingPipelines.size >= MAX_PENDING_PIPELINES) {
    pendingPipelineDrops++;
    if (pendingPipelineDrops === 1 || pendingPipelineDrops % 1e3 === 0) {
      logger.warn("Event rejected \u2014 pipeline overloaded", {
        eventType,
        maxPending: MAX_PENDING_PIPELINES,
        totalDrops: pendingPipelineDrops
      });
    }
    return (0, import_event_receipt.rejectedReceipt)(eventId, "pipeline_overloaded");
  }
  const ctx = (0, import_context.getRequestContext)();
  const traceId = boundedCorrelationId(rawRecord["traceId"]) ?? boundedCorrelationId(ctx?.traceId) ?? boundedCorrelationId((0, import_context.getTraceId)());
  const spanId = boundedCorrelationId(rawRecord["spanId"]) ?? boundedCorrelationId(ctx?.spanId) ?? boundedCorrelationId((0, import_context.getSpanId)());
  const requestId = boundedCorrelationId(rawRecord["requestId"]) ?? boundedCorrelationId(ctx?.requestId);
  const candidateEvent = {
    ...(0, import_normalizer.snapshotEvent)(rawEvent),
    eventId,
    ...traceId ? { traceId } : {},
    ...spanId ? { spanId } : {},
    ...requestId ? { requestId } : {}
  };
  const priority = import_load_shedder.loadShedder.classifyEvent(candidateEvent);
  if (!import_quota_controller.quotaController.shouldAdmit(priority)) {
    logger.debug("Event rejected \u2014 quota exhausted", { eventType, priority });
    return (0, import_event_receipt.rejectedReceipt)(eventId, "quota_exhausted");
  }
  if (import_load_shedder.loadShedder.shouldShed(candidateEvent)) {
    logger.debug("Event shed by load shedder", { eventType, priority });
    return (0, import_event_receipt.rejectedReceipt)(eventId, "load_shed");
  }
  if (!import_client.client.initialized) {
    const event = ensureBaseFields(candidateEvent, eventId);
    if (!import_queue.eventQueue.add(event)) {
      preInitDrops++;
      if (preInitDrops === 1 || preInitDrops % 1e3 === 0) {
        logger.warn("Pre-init event rejected by queue", {
          eventType: event.type,
          eventId: event.eventId,
          totalDropped: preInitDrops
        });
      }
      return (0, import_event_receipt.rejectedReceipt)(eventId, "pre_init_queue_full");
    }
    logger.debug("Event buffered pre-init", {
      eventType: event.type,
      eventId: event.eventId
    });
    return (0, import_event_receipt.acceptedSyncReceipt)(eventId);
  }
  let resolveProcessed;
  const pending = new Promise((resolve) => {
    resolveProcessed = resolve;
  });
  pendingPipelines.add(pending);
  setImmediate(() => {
    processEventAsync(candidateEvent, eventId).then(
      (result) => {
        pendingPipelines.delete(pending);
        resolveProcessed(result);
      },
      (error) => {
        pendingPipelines.delete(pending);
        logger.error("Async event pipeline failed", { error });
        resolveProcessed(false);
      }
    );
  });
  return (0, import_event_receipt.acceptedReceipt)(eventId, pending);
}
function processEvent(rawEvent) {
  return enqueueEvent(rawEvent).accepted;
}
async function drainPendingEventProcessing(rejectNew = false) {
  if (rejectNew) {
    pipelineDraining = true;
  }
  try {
    if (!rejectNew) {
      const snapshot = [...pendingPipelines];
      if (snapshot.length > 0) {
        await Promise.allSettled(snapshot);
      }
      return;
    }
    while (pendingPipelines.size > 0) {
      await Promise.allSettled([...pendingPipelines]);
    }
  } finally {
    if (rejectNew) {
      pipelineDraining = false;
    }
  }
}
function resetEventPipeline() {
  pipelineDraining = false;
  pendingPipelines.clear();
  pendingPipelineDrops = 0;
  preInitDrops = 0;
  import_deduplicator.traceDeduplicator.reset();
}
async function processEventAsync(rawEvent, assignedEventId) {
  const logger = (0, import_logger.getLogger)();
  try {
    const killswitch = import_killswitch_engine.KillswitchEngine.getInstance();
    if (killswitch?.isSDKDisabled() || import_client.client.getState() === "disabled") {
      return false;
    }
    let event = ensureBaseFields(rawEvent, assignedEventId);
    if (!import_client.client.initialized) {
      logger.debug("Event buffered pre-init", {
        eventType: event.type,
        eventId: event.eventId
      });
      if (!import_queue.eventQueue.add(event)) {
        preInitDrops++;
        if (preInitDrops === 1 || preInitDrops % 1e3 === 0) {
          logger.warn("Pre-init event rejected by queue", {
            eventType: event.type,
            eventId: event.eventId,
            totalDropped: preInitDrops
          });
        }
        return false;
      }
      return true;
    }
    const config = import_config_manager.ConfigManager.getInstance().getConfig();
    if (!isFeatureEnabled(event, config)) {
      logger.debug("Event dropped \u2014 feature disabled by remote configuration", {
        eventType: event.type
      });
      return false;
    }
    if (!isEntitled(event)) {
      logger.debug("Event dropped \u2014 backend entitlement denied", { eventType: event.type });
      return false;
    }
    if (!isSampled(event)) {
      logger.debug("Event dropped \u2014 remote sampling decision", { eventType: event.type });
      return false;
    }
    const tenantId = extractTenantId(event);
    if (!import_tenant_isolation.tenantGovernor.admit(tenantId, isHighPriority(event))) {
      return false;
    }
    const limitsEngineAsync = import_limits_engine.LimitsEngine.getInstance();
    if (limitsEngineAsync) {
      event = limitsEngineAsync.enforceAttributeLimits(event);
    }
    event = (0, import_normalizer.normalizeEvent)(event, import_client.client.metadata);
    event = enrichFromContext(event);
    let errorDedupKey = null;
    if (event.type === "error" && "fingerprint" in event && typeof event.fingerprint === "string") {
      const eventRecord = event;
      const isFatal = eventRecord["severity"] === "fatal" || eventRecord["classification"]?.fatal === true || eventRecord["mechanism"] === "uncaughtException" || eventRecord["handled"] === false && eventRecord["mechanism"] === "uncaughtException";
      const tenantId2 = eventRecord["tenantId"] ?? eventRecord["context"]?.["tenantId"] ?? (0, import_context.getRequestContext)()?.extra?.["tenantId"] ?? eventRecord["tags"]?.["tenantId"] ?? "global";
      const route = eventRecord["route"] ?? eventRecord["transaction"] ?? eventRecord["context"]?.["route"] ?? eventRecord["tags"]?.["route"] ?? eventRecord["url"] ?? "unknown";
      const statusCode = eventRecord["statusCode"] ?? "";
      const projectId = event.metadata?.projectId ?? import_client.client.metadata.projectId;
      const release = event.metadata?.release ?? import_client.client.metadata.release;
      const compositeKey = `${event.fingerprint}:${projectId}:${release}:${tenantId2}:${route}:${statusCode}`;
      errorDedupKey = compositeKey;
      if (!isFatal && import_deduplicator.errorDeduplicator.isDuplicate(compositeKey)) {
        logger.debug("Event dropped \u2014 duplicate error within suppression window", {
          fingerprint: event.fingerprint,
          eventType: event.type,
          eventId: event.eventId
        });
        return false;
      }
    }
    if (event.type === "trace" && "traceId" in event && typeof event.traceId === "string") {
      if (import_deduplicator.traceDeduplicator.isDuplicate(event.traceId)) {
        logger.debug("Event dropped \u2014 duplicate trace within suppression window", {
          traceId: event.traceId,
          eventType: event.type,
          eventId: event.eventId
        });
        return false;
      }
    }
    event = (0, import_scope.applyScopeToEvent)(event);
    if (event.type === "error" && "stack" in event && Array.isArray(event.stack)) {
      let frames = event.stack;
      if (import_source_map_resolver.sourceMapResolver.getStats().initialized) {
        try {
          frames = await withTimeout(
            import_source_map_resolver.sourceMapResolver.resolveStackFrames(frames),
            SOURCE_MAP_TIMEOUT_MS,
            "resolveStackFrames timed out"
          );
          event = { ...event, stack: frames };
        } catch {
        }
      }
      if (import_internal_defaults.ERROR_DEFAULTS.attachSourceContext) {
        try {
          const enrichedFrames = await withTimeout(
            (0, import_source_context.attachSourceContext)(frames),
            SOURCE_CONTEXT_TIMEOUT_MS,
            "attachSourceContext timed out"
          );
          event = { ...event, stack: enrichedFrames };
        } catch {
        }
      }
    }
    const activeScrubber = import_security_scrubber.SecurityScrubber.getInstance();
    event = activeScrubber ? activeScrubber.scrub(event) : (0, import_sanitizer.sanitizeEvent)(event);
    let extensionResultApplied = false;
    for (const plugin of [...import_client.client.plugins]) {
      if (plugin.processEvent) {
        let hookPromise;
        try {
          hookPromise = Promise.resolve(plugin.processEvent((0, import_normalizer.snapshotEvent)(event)));
          const result = await withTimeout(
            hookPromise,
            PLUGIN_TIMEOUT_MS,
            `Plugin processEvent timed out: ${plugin.meta.name}`
          );
          if (result === null) {
            logger.debug("Event dropped by plugin", {
              pluginName: plugin.meta.name,
              eventType: event.type,
              eventId: event.eventId
            });
            return false;
          }
          event = (0, import_normalizer.normalizeEvent)((0, import_normalizer.snapshotEvent)(result), import_client.client.metadata);
          extensionResultApplied = true;
        } catch (pluginError) {
          if (pluginError instanceof AsyncWorkTimeoutError) {
            import_client.client.unregisterPlugin(plugin);
            if (hookPromise) {
              void hookPromise.then(
                () => plugin.teardown?.(),
                () => void 0
              ).catch((teardownError) => {
                logger.warn("Timed-out plugin teardown failed", {
                  pluginName: plugin.meta.name,
                  error: teardownError
                });
              });
            }
          }
          logger.warn("Plugin processEvent threw", {
            pluginName: plugin.meta.name,
            error: pluginError
          });
        }
      }
    }
    for (const processor of [...import_client.client.eventProcessors]) {
      let processorPromise;
      try {
        processorPromise = Promise.resolve(processor((0, import_normalizer.snapshotEvent)(event)));
        const result = await withTimeout(
          processorPromise,
          EVENT_PROCESSOR_TIMEOUT_MS,
          "EventProcessor timed out"
        );
        if (result === null) {
          logger.debug("Event dropped by event processor", {
            eventType: event.type,
            eventId: event.eventId
          });
          return false;
        }
        event = (0, import_normalizer.normalizeEvent)((0, import_normalizer.snapshotEvent)(result), import_client.client.metadata);
        extensionResultApplied = true;
      } catch (processorError) {
        if (processorError instanceof AsyncWorkTimeoutError) {
          import_client.client.unregisterEventProcessor(processor);
          if (processorPromise) void processorPromise.then(() => void 0, () => void 0);
        }
        logger.warn("EventProcessor threw", { error: processorError });
      }
    }
    const beforeSendTimeoutMs = import_client.client.options?.beforeSendTimeoutMs ?? DEFAULT_BEFORE_SEND_TIMEOUT_MS;
    const beforeSend = import_client.client.options?.beforeSend;
    if (beforeSend && !import_client.client.isBeforeSendHookDisabled(beforeSend)) {
      let beforeSendPromise;
      try {
        beforeSendPromise = Promise.resolve(beforeSend((0, import_normalizer.snapshotEvent)(event)));
        const result = await withTimeout(
          beforeSendPromise,
          beforeSendTimeoutMs,
          "beforeSend timed out"
        );
        if (result === null) {
          logger.debug("Event dropped by beforeSend", {
            eventType: event.type,
            eventId: event.eventId
          });
          if (errorDedupKey) {
            import_deduplicator.errorDeduplicator.delete(errorDedupKey);
          }
          return false;
        }
        event = (0, import_normalizer.normalizeEvent)((0, import_normalizer.snapshotEvent)(result), import_client.client.metadata);
        extensionResultApplied = true;
      } catch (beforeSendError) {
        if (beforeSendError instanceof AsyncWorkTimeoutError) {
          import_client.client.disableBeforeSendHook(beforeSend);
          if (beforeSendPromise) void beforeSendPromise.then(() => void 0, () => void 0);
        }
        logger.warn("beforeSend threw or timed out \u2014 dropping event (fail-closed)", { error: beforeSendError });
        if (errorDedupKey) {
          import_deduplicator.errorDeduplicator.delete(errorDedupKey);
        }
        return false;
      }
    }
    for (const plugin of [...import_client.client.plugins]) {
      if (plugin.beforeSend) {
        let hookPromise;
        try {
          hookPromise = Promise.resolve(plugin.beforeSend((0, import_normalizer.snapshotEvent)(event)));
          const result = await withTimeout(
            hookPromise,
            beforeSendTimeoutMs,
            `Plugin beforeSend timed out: ${plugin.meta.name}`
          );
          if (result === null) {
            logger.debug("Event dropped by plugin beforeSend", {
              pluginName: plugin.meta.name,
              eventType: event.type
            });
            if (errorDedupKey) {
              import_deduplicator.errorDeduplicator.delete(errorDedupKey);
            }
            return false;
          }
          event = (0, import_normalizer.normalizeEvent)((0, import_normalizer.snapshotEvent)(result), import_client.client.metadata);
          extensionResultApplied = true;
        } catch (pluginError) {
          if (pluginError instanceof AsyncWorkTimeoutError) {
            import_client.client.unregisterPlugin(plugin);
            if (hookPromise) {
              void hookPromise.then(
                () => plugin.teardown?.(),
                () => void 0
              ).catch((teardownError) => {
                logger.warn("Timed-out plugin teardown failed", {
                  pluginName: plugin.meta.name,
                  error: teardownError
                });
              });
            }
          }
          logger.warn("Plugin beforeSend threw or timed out \u2014 dropping event (fail-closed)", {
            pluginName: plugin.meta.name,
            error: pluginError
          });
          if (errorDedupKey) {
            import_deduplicator.errorDeduplicator.delete(errorDedupKey);
          }
          return false;
        }
      }
    }
    if (extensionResultApplied) {
      const boundedEvent = (0, import_normalizer.normalizeEvent)((0, import_normalizer.snapshotEvent)(event), import_client.client.metadata);
      event = activeScrubber ? activeScrubber.scrub(boundedEvent) : (0, import_sanitizer.sanitizeEvent)(boundedEvent);
    }
    event = { ...event, metadata: import_client.client.metadata };
    const priority = import_load_shedder.loadShedder.classifyEvent(event);
    if (!import_quota_controller.quotaController.shouldAdmit(priority)) {
      logger.debug("Event dropped \u2014 quota exhausted", {
        eventType: event.type,
        eventId: event.eventId
      });
      return false;
    }
    const transportRouter = import_transport_router.TransportRouter.getInstance();
    if (!transportRouter || !transportRouter.send(event)) {
      logger.warn("Event rejected by transport router", {
        eventType: event.type,
        eventId: event.eventId
      });
      return false;
    }
    logger.debug("Event routed", {
      eventType: event.type,
      eventId: event.eventId
    });
    (0, import_console_debug.sdkConsoleDebug)("event routed", {
      eventType: event.type,
      eventId: event.eventId,
      metadata: event.metadata,
      traceId: "traceId" in event ? event.traceId : void 0,
      spanId: "spanId" in event ? event.spanId : void 0,
      requestId: "requestId" in event ? event.requestId : void 0
    });
    return true;
  } catch (error) {
    logger.error("Event pipeline failed", { error });
    return false;
  }
}
function ensureBaseFields(raw, assignedEventId) {
  const { __lynktraceInternal: _lynkInternal, __pulseInternal: _internal, ...payload } = raw;
  const eventId = assignedEventId ?? (payload.eventId && typeof payload.eventId === "string" ? payload.eventId : (0, import_uuid.generateId)());
  const timestamp = "timestamp" in payload && typeof payload.timestamp === "number" ? payload.timestamp : (0, import_time.epochMs)();
  return { ...payload, eventId, timestamp };
}
function boundedCorrelationId(value) {
  return typeof value === "string" && value.length > 0 ? value.slice(0, 256) : void 0;
}
function isInternalTelemetryEvent(raw) {
  const rec = raw;
  return rec["__lynktraceInternal"] === true || rec["__pulseInternal"] === true;
}
function isEntitled(event) {
  switch (event.type) {
    case "log":
      return import_entitlement_gate.EntitlementGate.isAllowed("logging");
    case "profile":
      return import_entitlement_gate.EntitlementGate.isAllowed("profiling");
    case "cron_checkin":
      return import_entitlement_gate.EntitlementGate.isAllowed("crons");
    default:
      return true;
  }
}
function isSampled(event) {
  const sampling = import_sampling_engine.SamplingEngine.getInstance();
  if (!sampling) return true;
  switch (event.type) {
    case "request":
      return sampling.shouldSampleRequest(event.requestId, event.route ?? event.url).sampled;
    case "error":
      if (event.severity === "fatal" || event.mechanism === "uncaughtException") {
        return true;
      }
      return sampling.shouldSampleError(event.eventId ?? event.fingerprint ?? event.message).sampled;
    case "message":
      return sampling.shouldSampleMessage(event.eventId ?? event.message).sampled;
    case "metric":
      return sampling.shouldSampleMetric(event.eventId ?? `${event.metricName}:${serializeMetricTags(event.tags)}`).sampled;
    case "log":
      return sampling.shouldSampleLog(event.eventId ?? `${event.level}:${event.message}`).sampled;
    case "span":
      return sampling.shouldSampleSpan(`${event.traceId}:${event.spanId}`, routeFromAttributes(event.attributes)).sampled;
    case "trace":
      return sampling.shouldSampleTrace(event.traceId, event.rootSpan.attributes ? routeFromAttributes(event.rootSpan.attributes) : void 0).sampled;
    case "profile":
      return sampling.shouldSampleProfile(event.traceId ?? event.eventId ?? event.profileType).sampled;
    case "cron_checkin":
      return sampling.shouldSampleCron(event.eventId ?? event.monitorSlug).sampled;
    default: {
      const legacyEvent = event;
      return sampling.shouldSampleEvent(typeof legacyEvent["eventId"] === "string" ? legacyEvent["eventId"] : "unknown-event").sampled;
    }
  }
}
function serializeMetricTags(tags) {
  if (!tags || Object.keys(tags).length === 0) return "";
  return Object.entries(tags).sort(([left], [right]) => left.localeCompare(right)).map(([key, value]) => `${key}=${value}`).join("&");
}
function routeFromAttributes(attributes) {
  if (!attributes) return void 0;
  for (const key of ["http.route", "http.target", "http.url", "url.full", "url.path"]) {
    const value = attributes[key];
    if (typeof value === "string" && value) return value;
  }
  return void 0;
}
function isFeatureEnabled(event, config) {
  const features = config.features;
  const killed = config.killswitches;
  switch (event.type) {
    case "error":
      return features.errors && !killed.disableErrors;
    case "request":
      return features.requestCapture && !killed.disableTracing;
    case "message":
      return !killed.disableSDK;
    case "metric":
      return features.metrics && !killed.disableMetrics;
    case "span":
    case "trace":
      return features.tracing && !killed.disableTracing;
    case "log":
      return features.logging && !killed.disableLogs;
    case "profile":
      return features.profiling && !killed.disableProfiling;
    case "cron_checkin":
      return features.crons;
    default:
      return !killed.disableSDK;
  }
}
function enrichFromContext(event) {
  const ctx = (0, import_context.getRequestContext)();
  const traceId = (0, import_context.getTraceId)();
  const spanId = (0, import_context.getSpanId)();
  const enrichment = {};
  if (traceId && !("traceId" in event && event.traceId)) {
    enrichment["traceId"] = traceId;
  }
  if (spanId && !("spanId" in event && event.spanId)) {
    enrichment["spanId"] = spanId;
  }
  if (ctx?.requestId && event.type !== "request") {
    enrichment["requestId"] = ctx.requestId;
  }
  if ((event.type === "error" || event.type === "message") && !event.breadcrumbs) {
    const crumbs = ctx?.breadcrumbs.toArray() ?? [];
    if (crumbs.length > 0) {
      enrichment["breadcrumbs"] = crumbs;
    }
  }
  try {
    const sessionMgr = (0, import_session_manager.peekSessionManager)();
    if (sessionMgr) {
      const sessionId = sessionMgr.getSessionId() ?? sessionMgr.getSession().id;
      enrichment["sessionId"] = sessionId;
      if (event.type === "error") {
        sessionMgr.recordError();
      } else {
        sessionMgr.recordActivity();
      }
    }
  } catch {
  }
  if (Object.keys(enrichment).length === 0) return event;
  return { ...event, ...enrichment };
}
function extractTenantId(event) {
  const record = event;
  const value = record["tenantId"] ?? record["context"]?.["tenantId"] ?? record["tags"]?.["tenantId"] ?? (0, import_context.getRequestContext)()?.extra?.["tenantId"];
  return typeof value === "string" && value.trim() ? value : void 0;
}
function isHighPriority(event) {
  const type = event.type;
  return type === "error" || type === "span";
}
async function withTimeout(promise, timeoutMs, message) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new AsyncWorkTimeoutError(message)), timeoutMs);
        timer.unref?.();
      })
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  drainPendingEventProcessing,
  enqueueEvent,
  processEvent,
  processEventAsync,
  resetEventPipeline
});
