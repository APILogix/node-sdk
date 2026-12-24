"use strict";
const { pathToFileURL } = require('node:url');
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
var tracer_exports = {};
__export(tracer_exports, {
  MAX_CONCURRENT_BACKGROUND_SPANS: () => MAX_CONCURRENT_BACKGROUND_SPANS,
  TracingContextManager: () => TracingContextManager,
  flushTracer: () => flushTracer,
  getActiveBackgroundSpanCount: () => getActiveBackgroundSpanCount,
  getActiveSpan: () => getActiveSpan,
  getTracer: () => getTracer,
  initTracer: () => initTracer,
  isLocalTailSamplingEnabled: () => isLocalTailSamplingEnabled,
  shutdownTracer: () => shutdownTracer,
  startBackgroundSpan: () => startBackgroundSpan,
  startSpan: () => startSpan,
  trace: () => trace,
  withBackgroundSpan: () => withBackgroundSpan,
  withOtelContext: () => withOtelContext,
  withSpan: () => withSpan,
  withSpanSync: () => withSpanSync,
  wrap: () => wrap
});
module.exports = __toCommonJS(tracer_exports);
var import_api = require("@opentelemetry/api");
var import_span_duration = require("./span-duration.js");
var import_trace_aggregator = require("./trace-aggregator.js");
var import_node_module = require("node:module");
var import_resources = require("@opentelemetry/resources");
var import_semantic_conventions = require("@opentelemetry/semantic-conventions");
var import_context_async_hooks = require("@opentelemetry/context-async-hooks");
var import_node_events = require("node:events");
var import_event_emitter_patch = require("../instrumentation/event-emitter-patch.js");
var import_core = require("@opentelemetry/core");
var import_internal_defaults = require("../constants/internal-defaults.js");
var import_span = require("./span.js");
var import_runtime_modules = require("../core/runtime-modules.js");
var import_logger = require("../utils/logger.js");
var import_uuid = require("../utils/uuid.js");
var import_event_pipeline = require("../core/event-pipeline.js");
var import_context = require("../core/context.js");
var import_cost_governor = require("../utils/cost-governor.js");
var import_load_shedder = require("../transport/load-shedder.js");
var import_resource_context = require("../utils/resource-context.js");
var import_config_manager = require("../core/config-manager.js");
var import_sampling_engine = require("../core/sampling-engine.js");
var import_security_scrubber = require("../processors/security-scrubber.js");
var import_entitlement_gate = require("../core/entitlement-gate.js");
var import_semantic_attributes = require("./semantic-attributes.js");
var import_node_os = __toESM(require("node:os"), 1);
var import_version = require("../constants/version.js");
const import_meta = { url: pathToFileURL(__filename).href };
const EMPTY_SPAN_ITEMS = Object.freeze([]);
let provider = null;
let tracer = null;
const noopTracer = null;
let initialized = false;
let ownsProvider = false;
let attachedProcessors = [];
let localTailSamplingActive = true;
function isLocalTailSamplingEnabled() {
  return localTailSamplingActive;
}
const TRACER_PROVIDER_SYMBOL = /* @__PURE__ */ Symbol.for("lynktrace.otel.tracer-provider");
const LEGACY_TRACER_PROVIDER_SYMBOL = /* @__PURE__ */ Symbol.for("pulse-sdk.otel.tracer-provider");
function getExistingGlobalProvider() {
  const tp = import_api.trace.getTracerProvider();
  if (!tp) return null;
  const delegate = typeof tp.getDelegate === "function" ? tp.getDelegate() : tp;
  if (!delegate || delegate.constructor?.name === "NoopTracerProvider") {
    return null;
  }
  return delegate;
}
function createNoopSpan(_name) {
  return new import_span.LynkTraceSpan(import_api.trace.wrapSpanContext(import_api.INVALID_SPAN_CONTEXT));
}
function areCustomSpansAllowed() {
  return import_entitlement_gate.EntitlementGate.isAllowed("customSpans");
}
let sdkResource;
let cachedLabels;
function spanLabels(span) {
  const resource = span.resource;
  if (!resource) return void 0;
  if (resource !== sdkResource) return (0, import_resource_context.sanitizeResourceAttributes)(resource.attributes);
  const policy = import_security_scrubber.SecurityScrubber.getInstance();
  const revision = policy?.policyRevision ?? 0;
  if (!cachedLabels || cachedLabels.policy !== policy || cachedLabels.revision !== revision) {
    cachedLabels = { policy, revision, labels: Object.freeze((0, import_resource_context.sanitizeResourceAttributes)(resource.attributes, policy)) };
  }
  return cachedLabels.labels;
}
function runBound(fn, receiver, args) {
  switch (args.length) {
    case 0:
      return fn.call(receiver);
    case 1:
      return fn.call(receiver, args[0]);
    case 2:
      return fn.call(receiver, args[0], args[1]);
    case 3:
      return fn.call(receiver, args[0], args[1], args[2]);
    default:
      return fn.apply(receiver, args);
  }
}
function invokeBound(manager, context, fn, receiver, args) {
  if (manager.active() === context) return runBound(fn, receiver, args);
  return manager.with(context, runBound, void 0, fn, receiver, args);
}
class TracingContextManager extends import_context_async_hooks.AsyncLocalStorageContextManager {
  bind(context, target) {
    if (typeof target === "function") {
      const manager = this;
      const fn = target;
      switch (fn.length) {
        case 0:
          return function() {
            return invokeBound(manager, context, fn, this, arguments);
          };
        case 1:
          return function(_a) {
            return invokeBound(manager, context, fn, this, arguments);
          };
        case 2:
          return function(_a, _b) {
            return invokeBound(manager, context, fn, this, arguments);
          };
        case 3:
          return function(_a, _b, _c) {
            return invokeBound(manager, context, fn, this, arguments);
          };
      }
    }
    const bound = super.bind(context, target);
    if (target instanceof import_node_events.EventEmitter) import_event_emitter_patch.otelBoundEmitters.add(target);
    return bound;
  }
}
function convertSpanEvent(span, ctx) {
  if (!import_cost_governor.costGovernor.canCreateSpan(ctx.traceId) || !import_cost_governor.costGovernor.canContinueTrace(ctx.traceId)) {
    (0, import_trace_aggregator.getTraceAggregator)().recordTruncatedSpan();
    return null;
  }
  const parentSpanId = span.parentSpanContext?.spanId;
  const start = hrTimeToMs(span.startTime);
  const end = hrTimeToMs(span.endTime);
  if (parentSpanId && !(0, import_trace_aggregator.getTraceAggregator)().isFinalized(ctx.traceId)) {
    import_span_duration.spanDurationTracker.recordChildInterval(
      ctx.traceId,
      parentSpanId,
      start,
      end
    );
  }
  return spanToEvent(span, ctx, start, end);
}
let exportingStandalone = false;
function exportStandalone(span, event, isLate = false) {
  if (exportingStandalone || !event.isSampled) return;
  if (!isLate && import_sampling_engine.SamplingEngine.getInstance()?.standaloneSpansDisabled()) return;
  exportingStandalone = true;
  try {
    if (isLate) (0, import_trace_aggregator.getTraceAggregator)().recordLateSpanEmitted();
    event.eventId = (0, import_uuid.generateId)();
    event.resource = spanLabels(span);
    (0, import_event_pipeline.processFinishedSpan)(event, isLate);
  } finally {
    exportingStandalone = false;
  }
}
let cachedSpanSnapshot;
function spanSnapshot(sdk) {
  const cached = cachedSpanSnapshot;
  if (cached && cached.projectId === sdk.projectId && cached.environment === sdk.environment && cached.applicationName === (sdk.service ?? sdk.projectId) && cached.release === sdk.release) return cached;
  return cachedSpanSnapshot = createSpanSnapshot(sdk);
}
function createSpanSnapshot(sdk) {
  return Object.freeze({
    sdkName: import_version.SDK_NAME,
    sdkVersion: import_version.SDK_VERSION,
    applicationName: sdk.service ?? sdk.projectId,
    applicationVersion: sdk.release,
    projectId: sdk.projectId,
    environment: sdk.environment,
    release: sdk.release
  });
}
function spanToEvent(span, ctx, startTimeMs, endTimeMs, skipDurationTracker = false) {
  const attrs = span.attributes;
  const status = span.status;
  const rawDurationMs = hrTimeToMs(span.duration);
  const parentSpanId = span.parentSpanContext?.spanId;
  const statusLabel = status.code === 0 ? "unset" : status.code === 1 ? "ok" : "error";
  const activeConfig = import_config_manager.ConfigManager.getInstance().getConfig();
  const capture = activeConfig.privacy.capture;
  const filteredAttrs = /* @__PURE__ */ Object.create(null);
  const maxAttrs = activeConfig.limits.maxSpanAttributes;
  let count = 0;
  let scalarSize = 0;
  let longest = 0;
  const isNullProtoAttrs = Object.getPrototypeOf(attrs) === null;
  for (const key in attrs) {
    if (!isNullProtoAttrs && !Object.prototype.hasOwnProperty.call(attrs, key)) continue;
    let value = attrs[key];
    if (value === void 0) continue;
    if (!capture.headers && (key.startsWith("http.request.header.") || key.startsWith("http.response.header."))) continue;
    if (!capture.body && (key === "http.request.body" || key === "http.response.body")) continue;
    if (!capture.response && key === "http.response.body") continue;
    if (!capture.cookies && (key === "http.request.header.cookie" || key === "http.request.header.set-cookie" || key === "http.response.header.set-cookie")) continue;
    if (!capture.query && (key === "url.query" || key === "http.query")) continue;
    if (!capture.query && typeof value === "string" && (key === "http.url" || key === "http.target" || key === "url.full")) {
      const query = value.indexOf("?");
      if (query >= 0) value = value.slice(0, query);
    }
    if (++count <= maxAttrs) {
      filteredAttrs[key] = value;
      if (typeof value === "string") {
        scalarSize += key.length + value.length;
        if (value.length > longest) longest = value.length;
      } else if (typeof value === "number" || typeof value === "boolean") {
        scalarSize += key.length + 8;
      } else {
        scalarSize = Infinity;
      }
      const stable = import_semantic_attributes.LEGACY_TO_STABLE_ATTRIBUTE[key];
      if (stable && count < maxAttrs && attrs[stable] === void 0 && filteredAttrs[stable] === void 0) {
        filteredAttrs[stable] = value;
        count++;
        if (typeof value === "string") scalarSize += stable.length + value.length;
        else if (typeof value === "number" || typeof value === "boolean") scalarSize += stable.length + 8;
        else scalarSize = Infinity;
      }
    }
  }
  if (count > maxAttrs) {
    const keys = Object.keys(filteredAttrs);
    for (let i = Math.max(0, maxAttrs - 2); i < keys.length; i++) delete filteredAttrs[keys[i]];
    if (maxAttrs >= 1) {
      filteredAttrs["lynktrace.attributes_truncated"] = true;
      filteredAttrs["pulse.attributes_truncated"] = true;
    }
    if (maxAttrs >= 2) {
      filteredAttrs["lynktrace.original_attribute_count"] = count;
      filteredAttrs["pulse.original_attribute_count"] = count;
    }
  } else if (count <= 100 && scalarSize <= 8192) {
    (0, import_event_pipeline.rememberSpanAttributes)(filteredAttrs, count, longest);
  }
  const durationMs = rawDurationMs;
  const exclusiveDuration = skipDurationTracker ? durationMs : (0, import_span_duration.computeExclusiveDuration)(startTimeMs, endTimeMs, import_span_duration.spanDurationTracker.getChildIntervals(ctx.traceId, ctx.spanId), span.name).exclusiveDuration;
  const isSampled = (ctx.traceFlags & 1) === 1;
  return {
    [import_trace_aggregator.SPAN_RETAINED_BYTES]: span.events.length === 0 && span.links.length === 0 ? 1024 + scalarSize * 2 + count * 64 + span.name.length * 2 + (status.message?.length ?? 0) * 2 : Infinity,
    type: "span",
    eventId: void 0,
    spanId: ctx.spanId,
    traceId: ctx.traceId,
    parentSpanId,
    parentIsRemote: Boolean(span.parentSpanContext?.isRemote),
    name: span.name,
    kind: spanKindToString(span.kind),
    startTime: startTimeMs,
    endTime: endTimeMs,
    duration: durationMs,
    exclusiveDuration,
    status: statusLabel,
    statusMessage: status.message,
    attributes: filteredAttrs,
    resource: isSampled ? void 0 : spanLabels(span),
    isSampled,
    traceFlags: ctx.traceFlags,
    events: span.events.length === 0 ? EMPTY_SPAN_ITEMS : span.events.map((e) => ({
      name: e.name,
      timestamp: hrTimeToMs(e.time),
      attributes: e.attributes
    })),
    links: span.links.length === 0 ? EMPTY_SPAN_ITEMS : span.links.map((l) => ({
      traceId: l.context.traceId,
      spanId: l.context.spanId,
      attributes: l.attributes
    })),
    // Pulse-specific enrichment. The event pipeline replaces this
    // snapshot with the canonical immutable client metadata before send.
    metadata: spanSnapshot(activeConfig.sdk),
    // Internal marker allows shutdown force-flush to route finished spans
    // while rejecting new user-captured events. Stripped by event pipeline.
    __lynktraceInternal: true,
    __pulseInternal: true,
    requestId: toAttrString(attrs[import_context.LYNKTRACE_CONTEXT_ATTRIBUTES.requestId]) ?? toAttrString(attrs[import_context.PULSE_CONTEXT_ATTRIBUTES.requestId]),
    sessionId: toAttrString(attrs[import_context.LYNKTRACE_CONTEXT_ATTRIBUTES.sessionId]) ?? toAttrString(attrs[import_context.PULSE_CONTEXT_ATTRIBUTES.sessionId]),
    userId: toAttrString(attrs[import_context.LYNKTRACE_CONTEXT_ATTRIBUTES.userId]) ?? toAttrString(attrs[import_context.PULSE_CONTEXT_ATTRIBUTES.userId]),
    tenantId: toAttrString(attrs[import_context.LYNKTRACE_CONTEXT_ATTRIBUTES.tenantId]) ?? toAttrString(attrs[import_context.PULSE_CONTEXT_ATTRIBUTES.tenantId])
  };
}
class AggregatorSpanProcessor {
  onStart(span, _parentContext) {
    try {
      const ctx = span.spanContext();
      if (ctx?.traceId && ctx?.spanId) {
        (0, import_trace_aggregator.getTraceAggregator)().onSpanStart(ctx.traceId, ctx.spanId);
      }
    } catch (err) {
      (0, import_logger.getLogger)().debug("AggregatorSpanProcessor.onStart failed", { error: err });
    }
  }
  onEnd(span) {
    try {
      const ctx = span.spanContext();
      if (!ctx?.traceId || !ctx?.spanId) return;
      const isRoot = !span.parentSpanContext?.spanId || span.parentSpanContext?.isRemote === true;
      const isErrorSpan = span.status?.code === 2;
      const aggregator = (0, import_trace_aggregator.getTraceAggregator)();
      if (import_load_shedder.loadShedder.shouldShedEarlySpan(ctx.traceId, isErrorSpan)) {
        aggregator.onSpanEnd(ctx.traceId, ctx.spanId, isRoot);
        return;
      }
      const traceEvent = convertSpanEvent(span, ctx);
      const isLate = traceEvent ? aggregator.addSpan(traceEvent, true) === "late" : false;
      aggregator.onSpanEnd(ctx.traceId, ctx.spanId, isRoot);
      if (traceEvent) exportStandalone(span, traceEvent, isLate);
    } catch (err) {
      (0, import_logger.getLogger)().debug("AggregatorSpanProcessor.onEnd failed", { error: err });
    }
  }
  shutdown() {
    return Promise.resolve();
  }
  forceFlush() {
    return Promise.resolve();
  }
}
class FlatSpanProcessor {
  onStart(_span, _parentContext) {
  }
  onEnd(span) {
    try {
      const ctx = span.spanContext();
      if (!ctx?.traceId || !ctx?.spanId || !(ctx.traceFlags & 1)) return;
      const isErrorSpan = span.status?.code === 2;
      if (import_load_shedder.loadShedder.shouldShedEarlySpan(ctx.traceId, isErrorSpan)) return;
      if (!import_cost_governor.costGovernor.canCreateSpan(ctx.traceId) || !import_cost_governor.costGovernor.canContinueTrace(ctx.traceId)) return;
      const start = hrTimeToMs(span.startTime);
      const end = hrTimeToMs(span.endTime);
      const event = spanToEvent(span, ctx, start, end, true);
      event.eventId = (0, import_uuid.generateId)();
      event.resource = spanLabels(span);
      (0, import_event_pipeline.processFinishedSpan)(event, true);
    } catch (err) {
      (0, import_logger.getLogger)().debug("FlatSpanProcessor.onEnd failed", { error: err });
    }
  }
  shutdown() {
    return Promise.resolve();
  }
  forceFlush() {
    return Promise.resolve();
  }
}
function initTracer(config, customResources, tailSampling = true, otlpTraces) {
  if (initialized) return;
  const logger = (0, import_logger.getLogger)();
  try {
    const globalState = globalThis;
    const load = (0, import_node_module.createRequire)(import_meta.url);
    const { ParentBasedSampler, AlwaysOffSampler } = load("@opentelemetry/sdk-trace-base");
    const localTailSampling = tailSampling && !otlpTraces;
    localTailSamplingActive = localTailSampling;
    const createProcessor = () => {
      if (otlpTraces) {
        const { createOtlpSpanProcessor } = load("./otlp-processor.js");
        return createOtlpSpanProcessor(otlpTraces);
      }
      return localTailSampling ? new AggregatorSpanProcessor() : new FlatSpanProcessor();
    };
    const existingProvider = getExistingGlobalProvider();
    if (existingProvider && existingProvider !== provider) {
      ownsProvider = false;
      const sdkProcessors = [
        createProcessor()
      ];
      let attached = false;
      if (typeof existingProvider.addSpanProcessor === "function") {
        for (const proc of sdkProcessors) {
          existingProvider.addSpanProcessor(proc);
        }
        attached = true;
      } else if (existingProvider._activeSpanProcessor && Array.isArray(existingProvider._activeSpanProcessor._spanProcessors)) {
        for (const proc of sdkProcessors) {
          existingProvider._activeSpanProcessor._spanProcessors.push(proc);
        }
        attached = true;
      }
      attachedProcessors = sdkProcessors;
      if (attached) {
        logger.info("OpenTelemetry tracer provider already registered; attached SDK span processors to existing provider");
      } else {
        logger.warn("OpenTelemetry tracer provider already registered by host; SDK tracing degraded gracefully (cannot attach processors)");
      }
      tracer = import_api.trace.getTracer(import_version.SDK_NAME, import_version.SDK_VERSION);
      initialized = true;
      globalState[TRACER_PROVIDER_SYMBOL] = true;
      globalState[LEGACY_TRACER_PROVIDER_SYMBOL] = true;
      if (localTailSampling) (0, import_trace_aggregator.getTraceAggregator)().start();
      return;
    }
    if (globalState[TRACER_PROVIDER_SYMBOL] || globalState[LEGACY_TRACER_PROVIDER_SYMBOL]) {
      tracer = import_api.trace.getTracer(import_version.SDK_NAME, import_version.SDK_VERSION);
      initialized = true;
      ownsProvider = false;
      logger.info("OpenTelemetry tracer provider already registered by APM telemetry; reusing global provider");
      return;
    }
    const resource = (0, import_resources.resourceFromAttributes)({
      [import_semantic_conventions.ATTR_SERVICE_NAME]: config.sdk.service ?? config.sdk.projectId,
      [import_semantic_conventions.ATTR_SERVICE_VERSION]: config.sdk.release,
      [import_semantic_conventions.ATTR_DEPLOYMENT_ENVIRONMENT_NAME]: config.sdk.environment,
      "host.name": import_node_os.default.hostname(),
      "host.arch": import_node_os.default.arch(),
      "os.type": import_node_os.default.type(),
      "os.version": import_node_os.default.release(),
      "process.pid": process.pid,
      "process.runtime.name": "node",
      "process.runtime.version": process.version,
      "telemetry.sdk.name": import_version.SDK_NAME,
      "telemetry.sdk.version": import_version.SDK_VERSION,
      "telemetry.sdk.language": "nodejs",
      ...customResources ?? {}
    });
    sdkResource = resource;
    cachedLabels = void 0;
    const { NodeTracerProvider } = load("@opentelemetry/sdk-trace-node");
    const { RemoteConfigSampler, LocalRecordSampler, PressureAwareSampledSampler } = load("./remote-config-sampler.js");
    const remoteConfigSampler = new RemoteConfigSampler(localTailSampling);
    provider = new NodeTracerProvider({
      resource,
      sampler: new ParentBasedSampler({
        root: remoteConfigSampler,
        // RemoteConfigSampler implements shouldSample
        localParentSampled: new PressureAwareSampledSampler(),
        localParentNotSampled: localTailSampling ? new LocalRecordSampler() : new AlwaysOffSampler(),
        remoteParentSampled: new PressureAwareSampledSampler(),
        remoteParentNotSampled: new AlwaysOffSampler()
      }),
      spanProcessors: [
        createProcessor()
      ]
    });
    const contextManager = new TracingContextManager();
    contextManager.enable();
    const propagators = [
      new import_core.W3CTraceContextPropagator()
    ];
    if (import_internal_defaults.TRACING_DEFAULTS.propagation.baggage) {
      propagators.push(new import_core.W3CBaggagePropagator());
    }
    const propagator = new import_core.CompositePropagator({ propagators });
    provider.register({ contextManager, propagator });
    globalState[TRACER_PROVIDER_SYMBOL] = true;
    globalState[LEGACY_TRACER_PROVIDER_SYMBOL] = true;
    ownsProvider = true;
    tracer = import_api.trace.getTracer(import_version.SDK_NAME, import_version.SDK_VERSION);
    initialized = true;
    if (localTailSampling) (0, import_trace_aggregator.getTraceAggregator)().start();
    logger.info("OpenTelemetry tracer initialized", {
      service: config.sdk.service ?? config.sdk.projectId,
      environment: config.sdk.environment,
      release: config.sdk.release
    });
  } catch (err) {
    logger.error("Failed to initialize OpenTelemetry tracer", { error: err });
  }
}
function snapshotActiveSpanId() {
  try {
    return import_api.trace.getActiveSpan()?.spanContext().spanId;
  } catch {
    return void 0;
  }
}
function startSpan(name, options) {
  const logger = (0, import_logger.getLogger)();
  if (!areCustomSpansAllowed()) {
    logger.debug("startSpan called but customSpans entitlement is revoked \u2014 returning no-op span", { name });
    return createNoopSpan(name);
  }
  if (!tracer) {
    logger.debug("startSpan called but tracer is not initialized \u2014 returning no-op span", { name });
    return createNoopSpan(name);
  }
  try {
    const otelOptions = toOtelSpanOptions(options);
    const parentContext = resolveParentContext(options?.parent);
    const parentSpanId = resolveParentSpanId(options, parentContext);
    const span = parentContext ? tracer.startSpan(boundSpanName(name), otelOptions, parentContext) : tracer.startSpan(boundSpanName(name), otelOptions);
    return new import_span.LynkTraceSpan(span, parentSpanId);
  } catch (err) {
    logger.warn("Failed to start span", { name, error: err });
    return createNoopSpan(name);
  }
}
async function withSpan(name, fnOrOptions, optionsOrFn) {
  const { fn, options } = resolveWithSpanArgs(fnOrOptions, optionsOrFn);
  if (!tracer || !areCustomSpansAllowed()) {
    const span = startSpan(name, options);
    try {
      const result = await fn(span);
      span.setStatus("ok");
      return result;
    } catch (err) {
      if (err instanceof Error) {
        span.recordError(err);
      }
      span.setStatus("error", err instanceof Error ? err.message : String(err));
      throw err;
    } finally {
      span.end();
    }
  }
  const otelOptions = toOtelSpanOptions(options);
  const parentContext = resolveParentContext(options?.parent);
  const parentSpanId = resolveParentSpanId(options, parentContext);
  const isRoot = parentSpanId === void 0;
  const runCallback = async (span) => {
    const pulseSpan = new import_span.LynkTraceSpan(span, parentSpanId);
    const logger = (0, import_logger.getLogger)();
    if (isRoot) {
      try {
        const subsystem = import_runtime_modules.runtimeModules.profiling?.getInstance();
        if (subsystem) void subsystem.startCpuProfile(pulseSpan.traceId, pulseSpan.spanId);
      } catch (err) {
        logger.warn("Failed to start CPU profile for root span", { error: err });
      }
    }
    let timeoutTimer;
    if (options?.timeoutMs && options.timeoutMs > 0) {
      const timeoutMs = options.timeoutMs;
      timeoutTimer = setTimeout(() => {
        if (!pulseSpan.isEnded) {
          pulseSpan.addEvent("lynktrace.span.timeout", {
            "lynktrace.timeout_ms": timeoutMs,
            "pulse.timeout_ms": timeoutMs
          });
          pulseSpan.addEvent("pulse.span.timeout", {
            "lynktrace.timeout_ms": timeoutMs,
            "pulse.timeout_ms": timeoutMs
          });
          pulseSpan.setStatus("error", `Span timed out after ${timeoutMs}ms`);
          pulseSpan.end();
          logger.warn("Span force-ended due to timeout", {
            name,
            timeoutMs,
            traceId: pulseSpan.traceId,
            spanId: pulseSpan.spanId
          });
        }
      }, timeoutMs);
      timeoutTimer.unref();
    }
    try {
      const result = await fn(pulseSpan);
      if (!pulseSpan.isEnded) {
        pulseSpan.setStatus("ok");
      }
      return result;
    } catch (err) {
      if (!pulseSpan.isEnded) {
        if (err instanceof Error) {
          pulseSpan.recordError(err);
        }
        pulseSpan.setStatus("error", err instanceof Error ? err.message : String(err));
      }
      throw err;
    } finally {
      if (timeoutTimer) clearTimeout(timeoutTimer);
      if (isRoot) {
        try {
          const subsystem = import_runtime_modules.runtimeModules.profiling?.getInstance();
          if (subsystem) void subsystem.stopCpuProfile(pulseSpan.traceId);
        } catch (err) {
          logger.warn("Failed to stop CPU profile for root span", { error: err });
        }
      }
      pulseSpan.end();
    }
  };
  return parentContext ? tracer.startActiveSpan(boundSpanName(name), otelOptions, parentContext, runCallback) : tracer.startActiveSpan(boundSpanName(name), otelOptions, runCallback);
}
function withSpanSync(name, fnOrOptions, optionsOrFn) {
  const { fn, options } = resolveWithSpanSyncArgs(fnOrOptions, optionsOrFn);
  if (!tracer || !areCustomSpansAllowed()) {
    const span = startSpan(name, options);
    try {
      const result = fn(span);
      span.setStatus("ok");
      return result;
    } catch (err) {
      if (err instanceof Error) {
        span.recordError(err);
      }
      span.setStatus("error", err instanceof Error ? err.message : String(err));
      throw err;
    } finally {
      span.end();
    }
  }
  const otelOptions = toOtelSpanOptions(options);
  const parentContext = resolveParentContext(options?.parent);
  const parentSpanId = resolveParentSpanId(options, parentContext);
  const isRoot = parentSpanId === void 0;
  const runCallback = (span) => {
    const pulseSpan = new import_span.LynkTraceSpan(span, parentSpanId);
    if (isRoot) {
      try {
        const subsystem = import_runtime_modules.runtimeModules.profiling?.getInstance();
        if (subsystem) void subsystem.startCpuProfile(pulseSpan.traceId, pulseSpan.spanId);
      } catch (err) {
        (0, import_logger.getLogger)().warn("Failed to start CPU profile for root span", { error: err });
      }
    }
    try {
      const result = fn(pulseSpan);
      pulseSpan.setStatus("ok");
      return result;
    } catch (err) {
      if (err instanceof Error) {
        pulseSpan.recordError(err);
      }
      pulseSpan.setStatus("error", err instanceof Error ? err.message : String(err));
      throw err;
    } finally {
      if (isRoot) {
        try {
          const subsystem = import_runtime_modules.runtimeModules.profiling?.getInstance();
          if (subsystem) void subsystem.stopCpuProfile(pulseSpan.traceId);
        } catch (err) {
          (0, import_logger.getLogger)().warn("Failed to stop CPU profile for root span", { error: err });
        }
      }
      pulseSpan.end();
    }
  };
  return parentContext ? tracer.startActiveSpan(boundSpanName(name), otelOptions, parentContext, runCallback) : tracer.startActiveSpan(boundSpanName(name), otelOptions, runCallback);
}
function trace(name, fnOrOptions, optionsOrFn) {
  const { fn, options } = resolveWithSpanArgs(fnOrOptions, optionsOrFn);
  if (!tracer || !areCustomSpansAllowed()) {
    const span = startSpan(name, options);
    try {
      const result = fn(span);
      if (result && typeof result.then === "function") {
        return result.then(
          (val) => {
            span.setStatus("ok");
            span.end();
            return val;
          },
          (err) => {
            if (err instanceof Error) span.recordError(err);
            span.setStatus("error", err instanceof Error ? err.message : String(err));
            span.end();
            throw err;
          }
        );
      }
      span.setStatus("ok");
      span.end();
      return result;
    } catch (err) {
      if (err instanceof Error) span.recordError(err);
      span.setStatus("error", err instanceof Error ? err.message : String(err));
      span.end();
      throw err;
    }
  }
  const otelOptions = toOtelSpanOptions(options);
  const parentContext = resolveParentContext(options?.parent);
  const parentSpanId = resolveParentSpanId(options, parentContext);
  const isRoot = parentSpanId === void 0;
  const runCallback = (span) => {
    const pulseSpan = new import_span.LynkTraceSpan(span, parentSpanId);
    if (isRoot) {
      try {
        const subsystem = import_runtime_modules.runtimeModules.profiling?.getInstance();
        if (subsystem) void subsystem.startCpuProfile(pulseSpan.traceId, pulseSpan.spanId);
      } catch (err) {
        (0, import_logger.getLogger)().warn("Failed to start CPU profile for root span", { error: err });
      }
    }
    try {
      const result = fn(pulseSpan);
      if (result && typeof result.then === "function") {
        return result.then(
          (val) => {
            pulseSpan.setStatus("ok");
            if (isRoot) {
              try {
                const subsystem = import_runtime_modules.runtimeModules.profiling?.getInstance();
                if (subsystem) void subsystem.stopCpuProfile(pulseSpan.traceId);
              } catch (err) {
                (0, import_logger.getLogger)().warn("Failed to stop CPU profile for root span", { error: err });
              }
            }
            pulseSpan.end();
            return val;
          },
          (err) => {
            if (err instanceof Error) pulseSpan.recordError(err);
            pulseSpan.setStatus("error", err instanceof Error ? err.message : String(err));
            if (isRoot) {
              try {
                const subsystem = import_runtime_modules.runtimeModules.profiling?.getInstance();
                if (subsystem) void subsystem.stopCpuProfile(pulseSpan.traceId);
              } catch (e) {
                (0, import_logger.getLogger)().warn("Failed to stop CPU profile for root span", { error: e });
              }
            }
            pulseSpan.end();
            throw err;
          }
        );
      }
      pulseSpan.setStatus("ok");
      if (isRoot) {
        try {
          const subsystem = import_runtime_modules.runtimeModules.profiling?.getInstance();
          if (subsystem) void subsystem.stopCpuProfile(pulseSpan.traceId);
        } catch (err) {
          (0, import_logger.getLogger)().warn("Failed to stop CPU profile for root span", { error: err });
        }
      }
      pulseSpan.end();
      return result;
    } catch (err) {
      if (err instanceof Error) pulseSpan.recordError(err);
      pulseSpan.setStatus("error", err instanceof Error ? err.message : String(err));
      if (isRoot) {
        try {
          const subsystem = import_runtime_modules.runtimeModules.profiling?.getInstance();
          if (subsystem) void subsystem.stopCpuProfile(pulseSpan.traceId);
        } catch (e) {
          (0, import_logger.getLogger)().warn("Failed to stop CPU profile for root span", { error: e });
        }
      }
      pulseSpan.end();
      throw err;
    }
  };
  return parentContext ? tracer.startActiveSpan(boundSpanName(name), otelOptions, parentContext, runCallback) : tracer.startActiveSpan(boundSpanName(name), otelOptions, runCallback);
}
function wrap(name, fn, options) {
  if (typeof fn !== "function") {
    throw new TypeError("wrap requires a target function");
  }
  const wrapped = function(...args) {
    return trace(name, () => fn.apply(this, args), options);
  };
  Object.defineProperty(wrapped, "name", {
    value: fn.name ? `lynktraceWrapped_${fn.name}` : `lynktraceWrapped_${name}`,
    configurable: true
  });
  Object.defineProperty(wrapped, "length", {
    value: fn.length,
    configurable: true
  });
  return wrapped;
}
const MAX_CONCURRENT_BACKGROUND_SPANS = 1e3;
const MAX_USER_SPAN_LINKS = 32;
let activeBackgroundSpans = 0;
function getActiveBackgroundSpanCount() {
  return activeBackgroundSpans;
}
function resolveWithBackgroundSpanArgs(fnOrOptions, optionsOrFn) {
  if (typeof fnOrOptions === "function") {
    return { fn: fnOrOptions, options: optionsOrFn };
  }
  if (typeof optionsOrFn === "function") {
    return { fn: optionsOrFn, options: fnOrOptions };
  }
  throw new TypeError("withBackgroundSpan requires a callback function");
}
async function withBackgroundSpan(name, fnOrOptions, optionsOrFn) {
  const { fn, options } = resolveWithBackgroundSpanArgs(fnOrOptions, optionsOrFn);
  const logger = (0, import_logger.getLogger)();
  if (!tracer || !areCustomSpansAllowed()) {
    const span = createNoopSpan(name);
    try {
      const result = await fn(span);
      span.setStatus("ok");
      return result;
    } catch (err) {
      if (err instanceof Error) {
        span.recordError(err);
      }
      span.setStatus("error", err instanceof Error ? err.message : String(err));
      throw err;
    } finally {
      span.end();
    }
  }
  if (activeBackgroundSpans >= MAX_CONCURRENT_BACKGROUND_SPANS) {
    logger.warn("Max concurrent background spans reached, executing untraced", {
      name,
      active: activeBackgroundSpans,
      limit: MAX_CONCURRENT_BACKGROUND_SPANS
    });
    const span = createNoopSpan(name);
    return await fn(span);
  }
  let originatingTraceId;
  let originatingSpanId;
  if (options?.originatingSpan) {
    const orig = options.originatingSpan;
    if (typeof orig.traceId === "string" && typeof orig.spanId === "string") {
      originatingTraceId = orig.traceId;
      originatingSpanId = orig.spanId;
    } else if (typeof orig.spanContext === "function") {
      const sc = orig.spanContext();
      originatingTraceId = sc.traceId;
      originatingSpanId = sc.spanId;
    }
  } else {
    const activeSpan = import_api.trace.getActiveSpan();
    if (activeSpan) {
      const sc = activeSpan.spanContext();
      originatingTraceId = sc.traceId;
      originatingSpanId = sc.spanId;
    }
  }
  const links = [];
  if (originatingTraceId && originatingSpanId) {
    links.push({
      traceId: originatingTraceId,
      spanId: originatingSpanId,
      attributes: {
        "lynktrace.link.type": "caused_by",
        "pulse.link.type": "caused_by"
      }
    });
  }
  if (options?.links) {
    for (const link of options.links.slice(0, Math.max(0, MAX_USER_SPAN_LINKS - links.length))) {
      links.push(link);
    }
  }
  const attributes = {
    ...(0, import_span.boundSpanAttributes)(options?.attributes),
    "lynktrace.background": true,
    "pulse.background": true
  };
  if (originatingTraceId) {
    attributes["lynktrace.originating.trace_id"] = originatingTraceId;
    attributes["pulse.originating.trace_id"] = originatingTraceId;
  }
  if (originatingSpanId) {
    attributes["lynktrace.originating.span_id"] = originatingSpanId;
    attributes["pulse.originating.span_id"] = originatingSpanId;
  }
  const resolvedKind = (options?.kind ? toOtelSpanKind(options.kind) : void 0) ?? import_api.SpanKind.INTERNAL;
  const otelOptions = {
    attributes: withRequestContextAttributes(attributes),
    kind: resolvedKind,
    links: import_span.LynkTraceSpan.toOTelLinks(links)
  };
  if (options?.startTime !== void 0) {
    otelOptions.startTime = options.startTime;
  }
  const currentStore = (0, import_context.getRequestContext)();
  const runCallback = async (span) => {
    const pulseSpan = new import_span.LynkTraceSpan(span, void 0);
    try {
      const subsystem = import_runtime_modules.runtimeModules.profiling?.getInstance();
      if (subsystem) void subsystem.startCpuProfile(pulseSpan.traceId, pulseSpan.spanId);
    } catch (err) {
      logger.warn("Failed to start CPU profile for background span", { error: err });
    }
    let timeoutTimer;
    if (options?.timeoutMs && options.timeoutMs > 0) {
      const timeoutMs = options.timeoutMs;
      timeoutTimer = setTimeout(() => {
        if (!pulseSpan.isEnded) {
          pulseSpan.addEvent("lynktrace.span.timeout", {
            "lynktrace.timeout_ms": timeoutMs,
            "pulse.timeout_ms": timeoutMs
          });
          pulseSpan.addEvent("pulse.span.timeout", {
            "lynktrace.timeout_ms": timeoutMs,
            "pulse.timeout_ms": timeoutMs
          });
          pulseSpan.setStatus("error", `Background span timed out after ${timeoutMs}ms`);
          pulseSpan.end();
          logger.warn("Background span force-ended due to timeout", {
            name,
            timeoutMs,
            traceId: pulseSpan.traceId,
            spanId: pulseSpan.spanId
          });
        }
      }, timeoutMs);
      timeoutTimer.unref();
    }
    const runWork = async () => {
      if (currentStore) {
        const bgStore = (0, import_context.createContextStore)(
          `${currentStore.requestId}-bg-${Date.now().toString(36)}`,
          100,
          {
            userId: currentStore.userId,
            sessionId: currentStore.sessionId,
            tags: currentStore.tags,
            extra: currentStore.extra
          }
        );
        return (0, import_context.withContext)(bgStore, () => fn(pulseSpan));
      }
      return fn(pulseSpan);
    };
    try {
      const result = await runWork();
      if (!pulseSpan.isEnded) {
        pulseSpan.setStatus("ok");
      }
      return result;
    } catch (err) {
      if (!pulseSpan.isEnded) {
        if (err instanceof Error) {
          pulseSpan.recordError(err);
        }
        pulseSpan.setStatus("error", err instanceof Error ? err.message : String(err));
      }
      throw err;
    } finally {
      if (timeoutTimer) clearTimeout(timeoutTimer);
      try {
        const subsystem = import_runtime_modules.runtimeModules.profiling?.getInstance();
        if (subsystem) void subsystem.stopCpuProfile(pulseSpan.traceId);
      } catch (err) {
        logger.warn("Failed to stop CPU profile for background span", { error: err });
      }
      pulseSpan.end();
    }
  };
  activeBackgroundSpans++;
  try {
    return await tracer.startActiveSpan(boundSpanName(name), otelOptions, import_api.ROOT_CONTEXT, runCallback);
  } finally {
    activeBackgroundSpans = Math.max(0, activeBackgroundSpans - 1);
  }
}
function startBackgroundSpan(name, options) {
  const logger = (0, import_logger.getLogger)();
  if (!areCustomSpansAllowed()) {
    logger.debug("startBackgroundSpan called but customSpans entitlement is revoked \u2014 returning no-op span", { name });
    return createNoopSpan(name);
  }
  if (!tracer) {
    logger.debug("startBackgroundSpan called but tracer is not initialized \u2014 returning no-op span", { name });
    return createNoopSpan(name);
  }
  if (activeBackgroundSpans >= MAX_CONCURRENT_BACKGROUND_SPANS) {
    logger.warn("Max concurrent background spans reached, returning no-op span", {
      name,
      active: activeBackgroundSpans,
      limit: MAX_CONCURRENT_BACKGROUND_SPANS
    });
    return createNoopSpan(name);
  }
  try {
    let originatingTraceId;
    let originatingSpanId;
    if (options?.originatingSpan) {
      const orig = options.originatingSpan;
      if (typeof orig.traceId === "string" && typeof orig.spanId === "string") {
        originatingTraceId = orig.traceId;
        originatingSpanId = orig.spanId;
      } else if (typeof orig.spanContext === "function") {
        const sc = orig.spanContext();
        originatingTraceId = sc.traceId;
        originatingSpanId = sc.spanId;
      }
    } else {
      const activeSpan = import_api.trace.getActiveSpan();
      if (activeSpan) {
        const sc = activeSpan.spanContext();
        originatingTraceId = sc.traceId;
        originatingSpanId = sc.spanId;
      }
    }
    const links = [];
    if (originatingTraceId && originatingSpanId) {
      links.push({
        traceId: originatingTraceId,
        spanId: originatingSpanId,
        attributes: {
          "lynktrace.link.type": "caused_by",
          "pulse.link.type": "caused_by"
        }
      });
    }
    if (options?.links) {
      for (const link of options.links.slice(0, Math.max(0, MAX_USER_SPAN_LINKS - links.length))) {
        links.push(link);
      }
    }
    const attributes = {
      ...(0, import_span.boundSpanAttributes)(options?.attributes),
      "lynktrace.background": true,
      "pulse.background": true
    };
    if (originatingTraceId) {
      attributes["lynktrace.originating.trace_id"] = originatingTraceId;
      attributes["pulse.originating.trace_id"] = originatingTraceId;
    }
    if (originatingSpanId) {
      attributes["lynktrace.originating.span_id"] = originatingSpanId;
      attributes["pulse.originating.span_id"] = originatingSpanId;
    }
    const resolvedKind = (options?.kind ? toOtelSpanKind(options.kind) : void 0) ?? import_api.SpanKind.INTERNAL;
    const otelOptions = {
      attributes: withRequestContextAttributes(attributes),
      kind: resolvedKind,
      links: import_span.LynkTraceSpan.toOTelLinks(links)
    };
    if (options?.startTime !== void 0) {
      otelOptions.startTime = options.startTime;
    }
    const span = tracer.startSpan(boundSpanName(name), otelOptions, import_api.ROOT_CONTEXT);
    activeBackgroundSpans++;
    let decremented = false;
    const maxLifetimeMs = options?.timeoutMs && options.timeoutMs > 0 ? options.timeoutMs : import_internal_defaults.TRACING_DEFAULTS.maxTraceDurationMs;
    const safetyTimer = setTimeout(() => {
      if (!decremented) {
        decremented = true;
        activeBackgroundSpans = Math.max(0, activeBackgroundSpans - 1);
      }
    }, maxLifetimeMs);
    safetyTimer.unref?.();
    const origOtelEnd = span.end.bind(span);
    span.end = (...args) => {
      if (!decremented) {
        decremented = true;
        clearTimeout(safetyTimer);
        activeBackgroundSpans = Math.max(0, activeBackgroundSpans - 1);
      }
      return origOtelEnd(...args);
    };
    const pulseSpan = new import_span.LynkTraceSpan(span, void 0);
    const origPulseEnd = pulseSpan.end.bind(pulseSpan);
    pulseSpan.end = (endTime) => {
      if (!decremented) {
        decremented = true;
        clearTimeout(safetyTimer);
        activeBackgroundSpans = Math.max(0, activeBackgroundSpans - 1);
      }
      origPulseEnd(endTime);
    };
    return pulseSpan;
  } catch (err) {
    logger.warn("Failed to start background span", { name, error: err });
    return createNoopSpan(name);
  }
}
function getActiveSpan() {
  const span = import_api.trace.getActiveSpan();
  if (!span) return null;
  return new import_span.LynkTraceSpan(span);
}
function getTracer() {
  return tracer;
}
function withOtelContext(ctx, fn) {
  return import_api.context.with(ctx, fn);
}
async function shutdownTracer() {
  const logger = (0, import_logger.getLogger)();
  const localProvider = provider;
  const ownsLocal = ownsProvider;
  if (!localProvider) {
    initialized = false;
    tracer = null;
    ownsProvider = false;
    activeBackgroundSpans = 0;
    if (attachedProcessors.length > 0) {
      for (const proc of attachedProcessors) {
        try {
          await proc.forceFlush();
        } catch {
        }
        try {
          await proc.shutdown();
        } catch {
        }
      }
      const existing = getExistingGlobalProvider();
      if (existing?._activeSpanProcessor?._spanProcessors) {
        const list = existing._activeSpanProcessor._spanProcessors;
        for (const proc of attachedProcessors) {
          const idx = list.indexOf(proc);
          if (idx !== -1) list.splice(idx, 1);
        }
      }
      attachedProcessors = [];
    }
    if (ownsLocal) {
      delete globalThis[TRACER_PROVIDER_SYMBOL];
      delete globalThis[LEGACY_TRACER_PROVIDER_SYMBOL];
    }
    logger.debug("Tracer shutdown finished \u2014 host provider preserved");
    return;
  }
  sdkResource = void 0;
  cachedLabels = void 0;
  provider = null;
  tracer = null;
  ownsProvider = false;
  initialized = false;
  activeBackgroundSpans = 0;
  try {
    if (localProvider) {
      await localProvider.forceFlush();
    }
    try {
      await flushPendingTracesInChunks();
    } catch {
    }
  } catch (err) {
    logger.error("Failed to flush tracer during shutdown", { error: err });
  }
  try {
    if (ownsLocal && localProvider) {
      await localProvider.shutdown();
      delete globalThis[TRACER_PROVIDER_SYMBOL];
      delete globalThis[LEGACY_TRACER_PROVIDER_SYMBOL];
      try {
        import_api.trace.disable();
      } catch {
      }
      try {
        import_api.context.disable();
      } catch {
      }
      try {
        import_api.propagation.disable();
      } catch {
      }
    }
    logger.info("OpenTelemetry tracer shut down");
  } catch (err) {
    logger.error("Failed to shut down OpenTelemetry tracer", { error: err });
  }
  try {
    (0, import_trace_aggregator.resetTraceAggregator)();
  } catch (err) {
    logger.warn("Trace aggregator reset failed during shutdown", { error: err });
  }
  try {
    import_cost_governor.costGovernor.reset();
  } catch {
  }
}
async function flushPendingTracesInChunks() {
  const aggregator = (0, import_trace_aggregator.getTraceAggregator)();
  while (aggregator.pendingCount > 0) {
    let headroom = (0, import_event_pipeline.getPipelineHeadroom)();
    if (headroom <= 0) {
      await (0, import_event_pipeline.drainPendingEventProcessing)();
      headroom = (0, import_event_pipeline.getPipelineHeadroom)();
    }
    const chunk = Math.min(500, Math.max(1, headroom));
    if (aggregator.flushBatch(chunk) === 0) break;
    await (0, import_event_pipeline.drainPendingEventProcessing)();
  }
}
async function flushTracer() {
  if (!provider) {
    for (const processor of attachedProcessors) await processor.forceFlush();
    return;
  }
  try {
    try {
      await flushPendingTracesInChunks();
    } catch {
    }
    await provider.forceFlush();
    try {
      await flushPendingTracesInChunks();
    } catch {
    }
    await (0, import_event_pipeline.drainPendingEventProcessing)();
  } catch (err) {
    (0, import_logger.getLogger)().error("Failed to flush tracer", { error: err });
  }
}
function hrTimeToMs(hrTime) {
  return hrTime[0] * 1e3 + hrTime[1] / 1e6;
}
function boundSpanName(name) {
  return name.slice(0, 256);
}
function spanKindToString(kind) {
  switch (kind) {
    case import_api.SpanKind.INTERNAL:
      return "internal";
    case import_api.SpanKind.SERVER:
      return "server";
    case import_api.SpanKind.CLIENT:
      return "client";
    case import_api.SpanKind.PRODUCER:
      return "producer";
    case import_api.SpanKind.CONSUMER:
      return "consumer";
    default:
      return "internal";
  }
}
function resolveWithSpanArgs(fnOrOptions, optionsOrFn) {
  if (typeof fnOrOptions === "function") {
    return { fn: fnOrOptions, options: optionsOrFn };
  }
  if (typeof optionsOrFn === "function") {
    return { fn: optionsOrFn, options: fnOrOptions };
  }
  throw new TypeError("withSpan requires a callback function");
}
function resolveWithSpanSyncArgs(fnOrOptions, optionsOrFn) {
  if (typeof fnOrOptions === "function") {
    return { fn: fnOrOptions, options: optionsOrFn };
  }
  if (typeof optionsOrFn === "function") {
    return { fn: optionsOrFn, options: fnOrOptions };
  }
  throw new TypeError("withSpanSync requires a callback function");
}
function toOtelSpanOptions(options) {
  const otelOptions = {};
  otelOptions.attributes = withRequestContextAttributes((0, import_span.boundSpanAttributes)(options?.attributes));
  if (options?.kind) {
    const kind = toOtelSpanKind(options.kind);
    if (kind !== void 0) {
      otelOptions.kind = kind;
    }
  }
  if (options?.startTime) otelOptions.startTime = options.startTime;
  if (options?.links) otelOptions.links = import_span.LynkTraceSpan.toOTelLinks(options.links);
  return otelOptions;
}
function toOtelSpanKind(kind) {
  switch (kind) {
    case "internal":
      return import_api.SpanKind.INTERNAL;
    case "server":
      return import_api.SpanKind.SERVER;
    case "client":
      return import_api.SpanKind.CLIENT;
    case "producer":
      return import_api.SpanKind.PRODUCER;
    case "consumer":
      return import_api.SpanKind.CONSUMER;
    default:
      return void 0;
  }
}
function resolveParentContext(parent) {
  if (!parent) return void 0;
  if (typeof parent.getValue === "function" && typeof parent.setValue === "function") {
    return parent;
  }
  if (typeof parent.getOTelSpan === "function") {
    return import_api.trace.setSpan(import_api.context.active(), parent.getOTelSpan());
  }
  if (parent.otelSpan) {
    return import_api.trace.setSpan(import_api.context.active(), parent.otelSpan);
  }
  if (typeof parent.spanContext === "function") {
    return import_api.trace.setSpan(import_api.context.active(), parent);
  }
  if (typeof parent.traceId === "string" && typeof parent.spanId === "string") {
    const spanContext = {
      traceId: parent.traceId,
      spanId: parent.spanId,
      traceFlags: typeof parent.traceFlags === "number" ? parent.traceFlags : 1,
      ...typeof parent.isRemote === "boolean" ? { isRemote: parent.isRemote } : {},
      ...parent.traceState ? { traceState: parent.traceState } : {}
    };
    return import_api.trace.setSpanContext(import_api.context.active(), spanContext);
  }
  return void 0;
}
function resolveParentSpanId(options, parentContext) {
  if (options?.parent) {
    const p = options.parent;
    if (typeof p.spanId === "string") return p.spanId;
    if (typeof p.spanContext === "function") return p.spanContext().spanId;
    if (typeof p.getOTelSpan === "function") return p.getOTelSpan().spanContext().spanId;
  }
  if (parentContext) {
    try {
      const span = import_api.trace.getSpan(parentContext);
      if (span) return span.spanContext().spanId;
    } catch {
    }
  }
  return snapshotActiveSpanId();
}
function withRequestContextAttributes(attributes) {
  const requestCtx = (0, import_context.getRequestContext)();
  if (!requestCtx) return (0, import_span.boundSpanAttributes)(attributes);
  const tenantId = requestCtx.extra?.["tenantId"];
  const enriched = {
    ...(0, import_span.boundSpanAttributes)(attributes),
    [import_context.PULSE_CONTEXT_ATTRIBUTES.requestId]: requestCtx.requestId
  };
  if (requestCtx.sessionId) enriched[import_context.PULSE_CONTEXT_ATTRIBUTES.sessionId] = requestCtx.sessionId;
  if (requestCtx.userId) enriched[import_context.PULSE_CONTEXT_ATTRIBUTES.userId] = requestCtx.userId;
  if (typeof tenantId === "string" && tenantId) enriched[import_context.PULSE_CONTEXT_ATTRIBUTES.tenantId] = tenantId;
  return enriched;
}
function toAttrString(value) {
  return typeof value === "string" && value.length > 0 ? value : void 0;
}
import_runtime_modules.runtimeModules.tracer = { flushTracer, shutdownTracer };
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  MAX_CONCURRENT_BACKGROUND_SPANS,
  TracingContextManager,
  flushTracer,
  getActiveBackgroundSpanCount,
  getActiveSpan,
  getTracer,
  initTracer,
  isLocalTailSamplingEnabled,
  shutdownTracer,
  startBackgroundSpan,
  startSpan,
  trace,
  withBackgroundSpan,
  withOtelContext,
  withSpan,
  withSpanSync,
  wrap
});
