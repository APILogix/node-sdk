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
var event_pipeline_exports = {};
__export(event_pipeline_exports, {
  drainPendingEventProcessing: () => drainPendingEventProcessing,
  enqueueEvent: () => enqueueEvent,
  getPipelineHeadroom: () => getPipelineHeadroom,
  processEvent: () => processEvent,
  processEventAsync: () => processEventAsync,
  processFinishedSpan: () => processFinishedSpan,
  processTraceDocument: () => processTraceDocument,
  rememberSpanAttributes: () => import_normalizer.rememberSpanAttributes,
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
var import_runtime_modules = require("./runtime-modules.js");
var import_deduplicator = require("../processors/deduplicator.js");
var import_security_scrubber = require("../processors/security-scrubber.js");
var import_wire_snapshot = require("../transport/wire-snapshot.js");
var import_pipeline_dispatch = require("../processors/pipeline-dispatch.js");
var import_scope = require("./scope.js");
var import_load_shedder = require("../transport/load-shedder.js");
var import_adaptive_pressure = require("../utils/adaptive-pressure.js");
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
var import_resource_context = require("../utils/resource-context.js");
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
const MAX_PENDING_PIPELINES = 1e3;
const pendingPipelines = /* @__PURE__ */ new Set();
let pendingPipelineDrops = 0;
let preInitDrops = 0;
let pipelineDraining = false;
function enqueueEvent(rawEvent) {
  return admitEvent(rawEvent, false);
}
function processTraceDocument(document) {
  const tailPromoted = document.type === "trace" && document.tailSampled === true;
  return admitEvent(document, document.type === "trace" && import_client.client.initialized, void 0, tailPromoted).accepted;
}
function processFinishedSpan(span, bypassSpanSampling = false) {
  if (import_client.client.initialized && span.type === "span" && Array.isArray(span.events) && !span.events.length && Array.isArray(span.links) && !span.links.length && span.resource && typeof span.resource === "object" && Object.isFrozen(span.resource)) {
    return admitEvent(span, true, span.resource, bypassSpanSampling).accepted;
  }
  return admitEvent(span, false, void 0, bypassSpanSampling).accepted;
}
function admitEvent(rawEvent, normalizedAtCapture, labels, bypassSpanSampling = false) {
  if (!rawEvent || typeof rawEvent !== "object") {
    return {
      accepted: false,
      eventId: (0, import_uuid.generateId)(),
      reason: "invalid_event",
      processed: Promise.resolve(false)
    };
  }
  const logger = (0, import_logger.getLogger)();
  const rawRecord = rawEvent;
  const rawEventType = rawRecord["type"];
  const eventType = typeof rawEventType === "string" ? rawEventType.slice(0, 256) : "unknown";
  const rawEventId = rawEvent["eventId"];
  let eventId = typeof rawEventId === "string" && rawEventId.length > 0 && rawEventId.length <= 256 ? rawEventId : void 0;
  const ensureEventId = () => eventId ??= (0, import_uuid.generateId)();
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
    return (0, import_event_receipt.rejectedReceipt)(ensureEventId(), "sdk_shutting_down");
  }
  if (pipelineDraining && !internalTelemetry && !isFatalCrash) {
    return (0, import_event_receipt.rejectedReceipt)(ensureEventId(), "pipeline_draining");
  }
  if (import_client.client.getState() === "disabled") {
    return (0, import_event_receipt.rejectedReceipt)(ensureEventId(), "sdk_disabled");
  }
  const killswitchEngine = import_killswitch_engine.KillswitchEngine.getInstance();
  if (killswitchEngine?.isSDKDisabled()) {
    return (0, import_event_receipt.rejectedReceipt)(ensureEventId(), "sdk_disabled_by_killswitch");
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
    return (0, import_event_receipt.rejectedReceipt)(ensureEventId(), "pipeline_overloaded");
  }
  const resolvedEventId = ensureEventId();
  const ctx = (0, import_context.getRequestContext)();
  const traceId = boundedCorrelationId(rawRecord["traceId"]) ?? boundedCorrelationId(ctx?.traceId) ?? boundedCorrelationId((0, import_context.getTraceId)());
  const spanId = boundedCorrelationId(rawRecord["spanId"]) ?? boundedCorrelationId(ctx?.spanId) ?? boundedCorrelationId((0, import_context.getSpanId)());
  const requestId = boundedCorrelationId(rawRecord["requestId"]) ?? boundedCorrelationId(ctx?.requestId);
  const shallowCandidate = normalizedAtCapture && rawRecord.eventId === resolvedEventId && rawRecord.traceId === traceId && rawRecord.spanId === spanId && rawRecord.requestId === requestId ? rawRecord : {
    ...rawRecord,
    eventId: resolvedEventId,
    ...traceId ? { traceId } : {},
    ...spanId ? { spanId } : {},
    ...requestId ? { requestId } : {}
  };
  const priority = import_load_shedder.loadShedder.classifyEvent(shallowCandidate);
  if (!import_quota_controller.quotaController.shouldAdmit(priority)) {
    logger.debug("Event rejected \u2014 quota exhausted", { eventType, priority });
    return (0, import_event_receipt.rejectedReceipt)(resolvedEventId, "quota_exhausted");
  }
  if (import_load_shedder.loadShedder.shouldShed(shallowCandidate, priority)) {
    logger.debug("Event shed by load shedder", { eventType, priority });
    return (0, import_event_receipt.rejectedReceipt)(resolvedEventId, "load_shed");
  }
  if (eventType === "metric" && import_client.client.initialized) {
    const pressureState = import_adaptive_pressure.adaptivePressure.getState();
    if (pressureState === "PRESSURED" || pressureState === "CRITICAL" || pressureState === "RECOVERING") {
      const mType = rawRecord["metricType"];
      const mName = typeof rawRecord["metricName"] === "string" ? rawRecord["metricName"] : "";
      const mVal = typeof rawRecord["value"] === "number" ? rawRecord["value"] : NaN;
      const mTags = rawRecord["tags"] && typeof rawRecord["tags"] === "object" && !Array.isArray(rawRecord["tags"]) ? rawRecord["tags"] : {};
      const mUnit = typeof rawRecord["unit"] === "string" ? rawRecord["unit"] : void 0;
      const mTs = typeof rawRecord["timestamp"] === "number" ? rawRecord["timestamp"] : Date.now();
      if (mName && Number.isFinite(mVal)) {
        if (mType === "counter") {
          import_load_shedder.pressureMetricAggregator.recordCounter(mName, mVal, mTags, mTs, mUnit);
          return (0, import_event_receipt.acceptedSyncReceipt)(resolvedEventId);
        }
        if (mType === "histogram") {
          const mCount = typeof rawRecord["count"] === "number" && rawRecord["count"] > 0 ? rawRecord["count"] : 1;
          const mSum = typeof rawRecord["sum"] === "number" ? rawRecord["sum"] : mVal * mCount;
          const mMin = typeof rawRecord["min"] === "number" ? rawRecord["min"] : mVal;
          const mMax = typeof rawRecord["max"] === "number" ? rawRecord["max"] : mVal;
          import_load_shedder.pressureMetricAggregator.recordHistogram(mName, mVal, mTags, mTs, mUnit, mCount, mSum, mMin, mMax);
          return (0, import_event_receipt.acceptedSyncReceipt)(resolvedEventId);
        }
        if (mType === "gauge") {
          import_load_shedder.pressureMetricAggregator.recordGauge(mName, mVal, mTags, mTs, mUnit);
          return (0, import_event_receipt.acceptedSyncReceipt)(resolvedEventId);
        }
      }
    }
  }
  const deferOwned = normalizedAtCapture && canDispatch() && (labels ? boundedSpan(rawRecord, true) : boundedTrace(rawRecord.rootSpan));
  const candidateEvent = deferOwned ? captureOwned(rawRecord) : labels ? (0, import_normalizer.normalizeOwnedSpan)(rawRecord, import_client.client.metadata) : normalizedAtCapture ? (0, import_normalizer.normalizeEvent)(rawEvent, import_client.client.metadata) : (0, import_normalizer.snapshotEvent)(rawEvent);
  candidateEvent.eventId = resolvedEventId;
  if (traceId) candidateEvent.traceId = traceId;
  if (spanId) candidateEvent.spanId = spanId;
  if (requestId) candidateEvent.requestId = requestId;
  if (!import_client.client.initialized) {
    const event = ensureBaseFields(candidateEvent, resolvedEventId);
    if (!import_queue.eventQueue.add(event)) {
      preInitDrops++;
      if (preInitDrops === 1 || preInitDrops % 1e3 === 0) {
        logger.warn("Pre-init event rejected by queue", {
          eventType: event.type,
          eventId: event.eventId,
          totalDropped: preInitDrops
        });
      }
      return (0, import_event_receipt.rejectedReceipt)(resolvedEventId, "pre_init_queue_full");
    }
    logger.debug("Event buffered pre-init", {
      eventType: event.type,
      eventId: event.eventId
    });
    return (0, import_event_receipt.acceptedSyncReceipt)(resolvedEventId);
  }
  let resolveProcessed;
  const pending = new Promise((resolve) => {
    resolveProcessed = resolve;
  });
  pendingPipelines.add(pending);
  const completeRequest = eventType === "request" && candidateEvent.type === "request" && typeof candidateEvent.timestamp === "number" && !("__lynktraceInternal" in candidateEvent || "__pulseInternal" in candidateEvent);
  const schedule = internalTelemetry && eventType === "span" ? queueMicrotask : setImmediate;
  schedule(() => {
    processAdmitted(candidateEvent, resolvedEventId, normalizedAtCapture && !deferOwned, labels, deferOwned || completeRequest, bypassSpanSampling, priority).then(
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
  return (0, import_event_receipt.acceptedReceipt)(resolvedEventId, pending);
}
function processEvent(rawEvent) {
  return enqueueEvent(rawEvent).accepted;
}
function getPipelineHeadroom() {
  return Math.max(0, MAX_PENDING_PIPELINES - pendingPipelines.size);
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
  (0, import_pipeline_dispatch.closePipelineWorker)();
  pipelineDraining = false;
  pendingPipelines.clear();
  pendingPipelineDrops = 0;
  preInitDrops = 0;
  import_deduplicator.traceDeduplicator.reset();
}
async function processEventAsync(rawEvent, assignedEventId) {
  return processAdmitted(rawEvent, assignedEventId, false);
}
function captureOwned(raw) {
  if (raw.type === "span") {
    return {
      type: "span",
      eventId: raw.eventId,
      spanId: raw.spanId,
      traceId: raw.traceId,
      parentSpanId: raw.parentSpanId,
      parentIsRemote: raw.parentIsRemote,
      name: raw.name,
      kind: raw.kind,
      startTime: raw.startTime,
      endTime: raw.endTime,
      duration: raw.duration,
      exclusiveDuration: raw.exclusiveDuration,
      status: raw.status,
      statusMessage: raw.statusMessage,
      attributes: raw.attributes,
      isSampled: raw.isSampled,
      traceFlags: raw.traceFlags,
      events: raw.events,
      links: raw.links,
      requestId: raw.requestId,
      sessionId: raw.sessionId,
      userId: raw.userId,
      tenantId: raw.tenantId,
      timestamp: (0, import_time.epochMs)()
    };
  }
  const { __pulseInternal, __lynktraceInternal, metadata, resource, ...fields } = raw;
  fields.timestamp = (0, import_time.epochMs)();
  return fields;
}
async function processAdmitted(rawEvent, assignedEventId, normalizedAtCapture, labels, capturedOwned = false, bypassSpanSampling = false, cachedPriority) {
  const logger = (0, import_logger.getLogger)();
  try {
    const killswitch = import_killswitch_engine.KillswitchEngine.getInstance();
    if (killswitch?.isSDKDisabled() || import_client.client.getState() === "disabled") {
      return false;
    }
    let event = normalizedAtCapture || capturedOwned ? rawEvent : ensureBaseFields(rawEvent, assignedEventId);
    if (labels && !import_client.client.initialized) event = { ...event, resource: labels };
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
    if (!isSampled(event, bypassSpanSampling)) {
      logger.debug("Event dropped \u2014 remote sampling decision", { eventType: event.type });
      return false;
    }
    const tenantId = extractTenantId(event);
    if (!import_tenant_isolation.tenantGovernor.admit(tenantId, isHighPriority(event))) {
      return false;
    }
    const limitsEngineAsync = import_limits_engine.LimitsEngine.getInstance();
    if (limitsEngineAsync && !(capturedOwned && labels && event.type === "span" && !("tags" in event || "context" in event) && fitsCurrentLimits(event.attributes, limitsEngineAsync))) {
      event = limitsEngineAsync.enforceAttributeLimits(event);
    }
    const deferred = canDispatch() && (event.type === "request" || event.type === "trace" || !!labels);
    let priorityInvalidated = false;
    if (!normalizedAtCapture && !deferred) {
      const prevLevel = event.type === "log" ? event.level : void 0;
      event = (0, import_normalizer.normalizeEvent)(event, import_client.client.metadata);
      if (event.type === "log" && event.level !== prevLevel) {
        priorityInvalidated = true;
      }
    }
    const prevTraceId = event.traceId;
    const prevRequestId = event.requestId;
    event = enrichFromContext(event);
    if (event.traceId !== prevTraceId || event.requestId !== prevRequestId) {
      priorityInvalidated = true;
    }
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
      const dedupResult = import_deduplicator.errorDeduplicator.checkDuplicate(compositeKey);
      if (!isFatal && dedupResult.isDuplicate) {
        logger.debug("Event dropped \u2014 duplicate error within suppression window", {
          fingerprint: event.fingerprint,
          eventType: event.type,
          eventId: event.eventId
        });
        return false;
      }
      if (dedupResult.occurrenceCount > 1) {
        ;
        event.occurrenceCount = dedupResult.occurrenceCount;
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
    event = (0, import_scope.applyScopeToEvent)(event, true);
    if (event.type === "error" && "stack" in event && Array.isArray(event.stack)) {
      const frames = event.stack;
      if (config.errors?.attachSourceContext ?? import_internal_defaults.ERROR_DEFAULTS.attachSourceContext) {
        try {
          const sourceCtx = import_runtime_modules.runtimeModules.sourceContext ?? await import("../processors/source-context.js");
          const enrichedFrames = await withTimeout(
            sourceCtx.attachSourceContext(frames),
            SOURCE_CONTEXT_TIMEOUT_MS,
            "attachSourceContext timed out"
          );
          event = { ...event, stack: enrichedFrames };
        } catch {
        }
      }
    }
    let activeScrubber = import_security_scrubber.SecurityScrubber.getInstance();
    const inlineFast = Boolean(
      deferred && activeScrubber && !("extra" in event || "contexts" in event) && (labels || !("resource" in event)) && (capturedOwned && !!labels && event.type === "span" && smallSpanScope(event) || event.type === "request" && isSimpleRequest(event) || event.type === "trace" && capturedOwned && boundedTrace(event.rootSpan))
    );
    if (deferred && !inlineFast && activeScrubber && canDispatch() && !("extra" in event || "contexts" in event) && (labels || !("resource" in event))) {
      const revision = activeScrubber.policyRevision;
      const metadata = import_client.client.metadata;
      const base = import_client.client.resource;
      const work = (0, import_pipeline_dispatch.dispatchWire)(
        { event, labels: labels ? providerLabels(labels, activeScrubber) : void 0 },
        metadata,
        activeScrubber,
        capturedOwned && !!labels && smallSpanScope(event),
        base ?? void 0
      );
      if (work) {
        const json = await work;
        if (import_killswitch_engine.KillswitchEngine.getInstance()?.isSDKDisabled() || import_client.client.getState() === "disabled" || !import_client.client.initialized) return false;
        const current = import_security_scrubber.SecurityScrubber.getInstance();
        if (json && current === activeScrubber && current.policyRevision === revision && import_client.client.metadata === metadata && base === import_client.client.resource && canDispatch()) {
          return routeProcessed(
            event,
            current,
            json,
            priorityInvalidated ? void 0 : cachedPriority,
            priorityInvalidated ? cachedPriority : void 0
          );
        }
        activeScrubber = current;
      }
    }
    if (deferred && !normalizedAtCapture) {
      const prevLevel = event.type === "log" ? event.level : void 0;
      event = capturedOwned && labels && event.type === "span" ? (0, import_normalizer.normalizeOwnedSpan)(event, import_client.client.metadata) : (0, import_normalizer.normalizeEvent)(event, import_client.client.metadata);
      if (event.type === "log" && event.level !== prevLevel) {
        priorityInvalidated = true;
      }
    }
    const policyRevision = activeScrubber?.policyRevision;
    const shared = labels && activeScrubber && !import_client.client.options?.beforeSend && !import_client.client.eventProcessors.length && !import_client.client.plugins.length;
    if (labels && !shared) event = { ...event, resource: labels };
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
          event = (0, import_normalizer.normalizeEvent)(result, import_client.client.metadata);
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
        event = (0, import_normalizer.normalizeEvent)(result, import_client.client.metadata);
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
    if (beforeSend && import_client.client.isBeforeSendHookDisabled(beforeSend)) {
      if (errorDedupKey) import_deduplicator.errorDeduplicator.delete(errorDedupKey);
      return false;
    }
    if (beforeSend) {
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
        event = (0, import_normalizer.normalizeEvent)(result, import_client.client.metadata);
        extensionResultApplied = true;
      } catch (beforeSendError) {
        if (beforeSendError instanceof AsyncWorkTimeoutError) {
          import_client.client.disableBeforeSendHook(beforeSend, 3e4);
          logger.error("beforeSend timed out \u2014 placed on 30s cooldown before re-enabling (fail-closed for this event)", {
            error: beforeSendError,
            cooldownMs: 3e4,
            timeoutCount: import_client.client.getBeforeSendTimeoutCount()
          });
          if (beforeSendPromise) void beforeSendPromise.then(() => void 0, () => void 0);
        } else {
          logger.error("beforeSend threw an unhandled error \u2014 dropping event (fail-closed)", { error: beforeSendError });
        }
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
          event = (0, import_normalizer.normalizeEvent)(result, import_client.client.metadata);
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
      const boundedEvent = (0, import_normalizer.normalizeEvent)(event, import_client.client.metadata);
      event = activeScrubber ? activeScrubber.scrub(boundedEvent) : (0, import_sanitizer.sanitizeEvent)(boundedEvent);
    }
    if (event.metadata !== import_client.client.metadata) event = { ...event, metadata: import_client.client.metadata };
    if (shared && labels && activeScrubber) {
      event = { ...event, resource: providerLabels(labels, activeScrubber) };
    } else if ("resource" in event) {
      event = { ...event, resource: mergedLabels(event.resource, activeScrubber) };
    }
    const reusable = activeScrubber && !extensionResultApplied && activeScrubber.policyRevision === policyRevision ? activeScrubber : null;
    const invalidated = extensionResultApplied || priorityInvalidated;
    return routeProcessed(
      event,
      reusable,
      void 0,
      invalidated ? void 0 : cachedPriority,
      invalidated ? cachedPriority : void 0
    );
  } catch (error) {
    logger.error("Event pipeline failed", { error });
    return false;
  }
}
function routeProcessed(event, activeScrubber, serialized, cachedPriority, priorPriority) {
  const logger = (0, import_logger.getLogger)();
  const priority = cachedPriority ?? import_load_shedder.loadShedder.classifyEvent(event);
  if (priorPriority !== void 0 && priority !== priorPriority && import_load_shedder.loadShedder.shouldShed(event, priority)) {
    logger.debug("Event shed by load shedder after reclassification", {
      eventType: event.type,
      eventId: event.eventId,
      priorPriority,
      priority
    });
    return false;
  }
  if (!import_quota_controller.quotaController.shouldAdmit(priority)) {
    logger.debug("Event dropped \u2014 quota exhausted", {
      eventType: event.type,
      eventId: event.eventId
    });
    return false;
  }
  if (serialized) {
    if (!activeScrubber) return false;
    event = (0, import_wire_snapshot.receiveWorkerEvent)(event, activeScrubber, serialized);
  } else if (activeScrubber) {
    (0, import_wire_snapshot.rememberScrubbed)(event, activeScrubber, import_client.client.resource ?? void 0, import_client.client.metadata);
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
}
const providerCache = /* @__PURE__ */ new WeakMap();
function providerLabels(labels, policy) {
  const cached = providerCache.get(labels);
  if (cached && cached.policy === policy && cached.revision === policy.policyRevision && cached.base === import_client.client.resource) return cached.result;
  const result = mergedLabels(policy.scrubValue(labels), policy);
  providerCache.set(labels, { policy, revision: policy.policyRevision, base: import_client.client.resource, result });
  return result;
}
const labelCache = /* @__PURE__ */ new WeakMap();
function mergedLabels(resource, policy) {
  const base = import_client.client.resource;
  if (!policy || !resource || typeof resource !== "object") {
    return (0, import_resource_context.sanitizeResourceAttributes)({ ...resource, ...base }, policy);
  }
  const input = resource;
  const keys = Object.keys(input);
  const cached = labelCache.get(policy);
  if (cached && cached.base === base && cached.revision === policy.policyRevision && cached.keys.length === keys.length && keys.every((k, i) => cached.keys[i] === k && cached.input[k] === input[k])) {
    return cached.result;
  }
  const result = Object.freeze((0, import_resource_context.sanitizeResourceAttributes)({ ...input, ...base }, policy));
  if (keys.length <= 64 && keys.every((k) => typeof input[k] === "boolean" || typeof input[k] === "number" || typeof input[k] === "string" && input[k].length <= 1024)) {
    labelCache.set(policy, { revision: policy.policyRevision, base, keys, input: { ...input }, result });
  }
  return result;
}
function canDispatch() {
  return !import_client.client.options?.beforeSend && !import_client.client.plugins.length && !import_client.client.eventProcessors.length;
}
function isSimpleRequest(event) {
  const rec = event;
  let remaining = 2048;
  let fields = 0;
  for (const section of ["headers", "query", "body"]) {
    const record = rec[section];
    if (record === void 0) continue;
    if (!record || typeof record !== "object" || Array.isArray(record)) return false;
    const prototype = Object.getPrototypeOf(record);
    if (prototype !== Object.prototype && prototype !== null) return false;
    for (const key in record) {
      if (!Object.hasOwn(record, key)) continue;
      const value = record[key];
      if (++fields > 16) return false;
      if (typeof value === "string") remaining -= key.length + value.length;
      else if (typeof value === "number" || typeof value === "boolean" || value === null) remaining -= key.length + 8;
      else return false;
      if (remaining < 0) return false;
    }
  }
  return true;
}
function smallSpanScope(event) {
  if ("user" in event) return false;
  if (!("tags" in event) || !event.tags) return true;
  const tags = event.tags;
  let remaining = 512;
  for (const key in tags) {
    const value = tags[key];
    if (typeof value !== "string") return false;
    remaining -= key.length + value.length;
    if (remaining < 0) return false;
  }
  return true;
}
function boundedTrace(root) {
  const stack = [root];
  let count = 0;
  while (stack.length) {
    const node = stack.pop();
    if (!node || ++count > 8 || !Array.isArray(node.children) || node.children.length > 8 || !Array.isArray(node.events) || node.events.length || !Array.isArray(node.links) || node.links.length || !boundedSpan(node)) return false;
    stack.push(...node.children);
  }
  return true;
}
function fitsCurrentLimits(attrs, engine) {
  const packed = (0, import_normalizer.getValidatedSpanAttributes)(attrs);
  if (packed === void 0) return false;
  const longest = packed & import_normalizer.SPAN_ATTR_LONGEST_MASK;
  const count = (packed - longest) / import_normalizer.SPAN_ATTR_COUNT_SHIFT;
  return engine.fitsSpanAttributes(count, longest);
}
function boundedSpan(span, owned = false) {
  const attrs = span.attributes;
  if (typeof span.name !== "string" || span.name.length > 256 || span.statusMessage !== void 0 && (typeof span.statusMessage !== "string" || span.statusMessage.length > 8192)) return false;
  if (!attrs || Object.getPrototypeOf(attrs) !== null) return false;
  if ((0, import_normalizer.isValidatedSpanAttributes)(attrs)) return true;
  let size = 0;
  let longest = 0;
  let count = 0;
  for (const key in attrs) {
    const value = attrs[key];
    if (++count > 100 || typeof value !== "number" && typeof value !== "string" && typeof value !== "boolean") return false;
    size += key.length + (typeof value === "string" ? value.length : 8);
    if (typeof value === "string" && value.length > longest) longest = value.length;
    if (size > 8192) return false;
  }
  if (owned) (0, import_normalizer.rememberSpanAttributes)(attrs, count, longest);
  return true;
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
    case "cron_checkin":
      return import_entitlement_gate.EntitlementGate.isAllowed("crons");
    default:
      return true;
  }
}
function isSampled(event, bypassSpanSampling = false) {
  const sampling = import_sampling_engine.SamplingEngine.getInstance();
  if (!sampling) return true;
  switch (event.type) {
    case "request": {
      const sampleKey = event.traceId && event.traceId !== "00000000000000000000000000000000" ? event.traceId : event.requestId;
      return sampling.shouldSampleRequest(sampleKey, event.route ?? event.url).sampled;
    }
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
      if (bypassSpanSampling) return true;
      return sampling.shouldSampleSpan(`${event.traceId}:${event.spanId}`, routeFromAttributes(event.attributes)).sampled;
    case "trace":
      if (bypassSpanSampling) return true;
      return sampling.shouldSampleTrace(event.traceId, event.rootSpan.attributes ? routeFromAttributes(event.rootSpan.attributes) : void 0).sampled;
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
    case "cron_checkin":
      return features.crons;
    default:
      return !killed.disableSDK;
  }
}
function enrichFromContext(event) {
  const ctx = (0, import_context.getRequestContext)();
  const traceId = "traceId" in event && event.traceId ? void 0 : (0, import_context.getTraceId)();
  const spanId = "spanId" in event && event.spanId ? void 0 : (0, import_context.getSpanId)();
  const enrichment = event;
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
    const existingSessionId = boundedCorrelationId(enrichment["sessionId"]) ?? boundedCorrelationId(ctx?.sessionId);
    if (existingSessionId && !enrichment["sessionId"]) {
      enrichment["sessionId"] = existingSessionId;
    }
    const sessionMgr = (0, import_session_manager.peekSessionManager)();
    if (sessionMgr) {
      if (!enrichment["sessionId"]) {
        enrichment["sessionId"] = sessionMgr.getSession().id;
      }
      if (event.type === "error") {
        sessionMgr.recordError();
      } else {
        sessionMgr.recordActivity();
      }
    }
  } catch {
  }
  return event;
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
  getPipelineHeadroom,
  processEvent,
  processEventAsync,
  processFinishedSpan,
  processTraceDocument,
  rememberSpanAttributes,
  resetEventPipeline
});
