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
var context_exports = {};
__export(context_exports, {
  LYNKTRACE_CONTEXT_ATTRIBUTES: () => LYNKTRACE_CONTEXT_ATTRIBUTES,
  PULSE_CONTEXT_ATTRIBUTES: () => PULSE_CONTEXT_ATTRIBUTES,
  addBreadcrumb: () => addBreadcrumb,
  attachRequestContextToActiveSpan: () => attachRequestContextToActiveSpan,
  bindContext: () => bindContext,
  createContextStore: () => createContextStore,
  getBreadcrumbs: () => getBreadcrumbs,
  getRequestContext: () => getRequestContext,
  getRequestContextFromOtelContext: () => getRequestContextFromOtelContext,
  getSpanId: () => getSpanId,
  getTraceId: () => getTraceId,
  withContext: () => withContext
});
module.exports = __toCommonJS(context_exports);
var import_async_hooks = require("async_hooks");
var import_api = require("@opentelemetry/api");
var import_severity = require("../types/severity.js");
var import_time = require("../utils/time.js");
var import_ring_buffer = require("./ring-buffer.js");
var import_client = require("./client.js");
var import_logger = require("../utils/logger.js");
const CONTEXT_STORE_KEY = (0, import_api.createContextKey)("lynktrace-sdk-context-store");
const LEGACY_CONTEXT_STORE_KEY = (0, import_api.createContextKey)("pulse-sdk-context-store");
const contextStorage = new import_async_hooks.AsyncLocalStorage();
const LYNKTRACE_CONTEXT_ATTRIBUTES = {
  requestId: "lynktrace.request_id",
  sessionId: "lynktrace.session_id",
  userId: "lynktrace.user_id",
  tenantId: "lynktrace.tenant_id"
};
const PULSE_CONTEXT_ATTRIBUTES = {
  requestId: "pulse.request_id",
  sessionId: "pulse.session_id",
  userId: "pulse.user_id",
  tenantId: "pulse.tenant_id"
};
function getRequestContext() {
  return contextStorage.getStore() ?? getRequestContextFromOtelContext();
}
function getRequestContextFromOtelContext(ctx = import_api.context.active()) {
  return ctx.getValue(CONTEXT_STORE_KEY) ?? ctx.getValue(LEGACY_CONTEXT_STORE_KEY);
}
function getTraceId() {
  const activeSpan = import_api.trace.getActiveSpan();
  if (activeSpan) {
    const traceId = activeSpan.spanContext().traceId;
    if (traceId) {
      const store = getRequestContext();
      if (store && !store.traceId) {
        store.traceId = traceId;
      }
      return traceId;
    }
  }
  return getRequestContext()?.traceId;
}
function getSpanId() {
  const activeSpan = import_api.trace.getActiveSpan();
  if (activeSpan) {
    const spanId = activeSpan.spanContext().spanId;
    if (spanId) {
      const store = getRequestContext();
      if (store && !store.spanId) {
        store.spanId = spanId;
      }
      return spanId;
    }
  }
  return getRequestContext()?.spanId;
}
function attachRequestContextToActiveSpan(store = getRequestContext()) {
  if (!store) return;
  const activeSpan = import_api.trace.getActiveSpan();
  if (!activeSpan) return;
  const spanContext = activeSpan.spanContext();
  if (spanContext) {
    if (!store.traceId && spanContext.traceId) {
      store.traceId = spanContext.traceId;
    }
    if (!store.spanId && spanContext.spanId) {
      store.spanId = spanContext.spanId;
    }
  }
  if (activeSpan.isRecording?.() === false) return;
  const tenantId = store.extra?.["tenantId"];
  const attributes = {
    [LYNKTRACE_CONTEXT_ATTRIBUTES.requestId]: store.requestId,
    [PULSE_CONTEXT_ATTRIBUTES.requestId]: store.requestId
  };
  if (store.sessionId) {
    attributes[LYNKTRACE_CONTEXT_ATTRIBUTES.sessionId] = store.sessionId;
    attributes[PULSE_CONTEXT_ATTRIBUTES.sessionId] = store.sessionId;
  }
  if (store.userId) {
    attributes[LYNKTRACE_CONTEXT_ATTRIBUTES.userId] = store.userId;
    attributes[PULSE_CONTEXT_ATTRIBUTES.userId] = store.userId;
  }
  if (typeof tenantId === "string" && tenantId) {
    attributes[LYNKTRACE_CONTEXT_ATTRIBUTES.tenantId] = tenantId;
    attributes[PULSE_CONTEXT_ATTRIBUTES.tenantId] = tenantId;
  }
  try {
    activeSpan.setAttributes(attributes);
  } catch {
  }
}
function addBreadcrumb(input) {
  try {
    if (!input || typeof input !== "object") return;
    const store = getRequestContext();
    if (!store) return;
    let breadcrumb = {
      timestamp: (0, import_time.isoNow)(),
      category: input.category,
      message: input.message,
      level: input.level ?? import_severity.Severity.Info,
      type: input.type ?? "default",
      data: input.data
    };
    const logger = (0, import_logger.getLogger)();
    const hint = input.data === void 0 ? { originalEvent: input } : { originalEvent: input, data: input.data };
    if (import_client.client.options?.beforeBreadcrumb) {
      try {
        const result = import_client.client.options.beforeBreadcrumb(breadcrumb, hint);
        if (result === null) return;
        breadcrumb = result;
      } catch (error) {
        logger.warn("beforeBreadcrumb threw", { error });
      }
    }
    if (import_client.client.initialized) {
      for (const plugin of import_client.client.plugins) {
        if (!plugin.processBreadcrumb) continue;
        try {
          const result = plugin.processBreadcrumb(breadcrumb, hint);
          if (result === null) return;
          breadcrumb = result;
        } catch (error) {
          logger.warn("Plugin processBreadcrumb threw", {
            pluginName: plugin.meta.name,
            error
          });
        }
      }
    }
    store.breadcrumbs.push(breadcrumb);
  } catch {
  }
}
function getBreadcrumbs() {
  const store = getRequestContext();
  if (!store) return [];
  return store.breadcrumbs.toArray();
}
function createContextStore(requestId, maxBreadcrumbs, overrides) {
  const activeSpanContext = import_api.trace.getActiveSpan()?.spanContext();
  return {
    requestId,
    traceId: activeSpanContext?.traceId ?? overrides?.traceId,
    spanId: activeSpanContext?.spanId ?? overrides?.spanId,
    userId: overrides?.userId,
    sessionId: overrides?.sessionId,
    baggage: overrides?.baggage,
    breadcrumbs: new import_ring_buffer.RingBuffer(maxBreadcrumbs),
    tags: overrides?.tags,
    extra: overrides?.extra
  };
}
function withContext(store, fn) {
  const current = import_api.context.active();
  if (contextStorage.getStore() === store && current.getValue(CONTEXT_STORE_KEY) === store && current.getValue(LEGACY_CONTEXT_STORE_KEY) === store) {
    attachRequestContextToActiveSpan(store);
    return fn();
  }
  const ctx = current.setValue(CONTEXT_STORE_KEY, store).setValue(LEGACY_CONTEXT_STORE_KEY, store);
  return contextStorage.run(store, () => import_api.context.with(ctx, () => {
    attachRequestContextToActiveSpan(store);
    return fn();
  }));
}
function bindContext(fn, store = getRequestContext()) {
  if (!store) return fn;
  return function boundContext(...args) {
    return withContext(store, () => fn.apply(this, args));
  };
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  LYNKTRACE_CONTEXT_ATTRIBUTES,
  PULSE_CONTEXT_ATTRIBUTES,
  addBreadcrumb,
  attachRequestContextToActiveSpan,
  bindContext,
  createContextStore,
  getBreadcrumbs,
  getRequestContext,
  getRequestContextFromOtelContext,
  getSpanId,
  getTraceId,
  withContext
});
