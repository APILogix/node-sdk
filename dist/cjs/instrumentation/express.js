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
var express_exports = {};
__export(express_exports, {
  ensureExpressLayersInstrumented: () => ensureExpressLayersInstrumented,
  expressErrorHandler: () => expressErrorHandler,
  instrumentExpress: () => instrumentExpress,
  lynktraceExpressErrorHandler: () => lynktraceExpressErrorHandler,
  lynktraceMiddleware: () => lynktraceMiddleware
});
module.exports = __toCommonJS(express_exports);
var import_node_events = require("node:events");
var import_captureException = require("../capture/captureException.js");
var import_captureRequest = require("../capture/captureRequest.js");
var import_api = require("@opentelemetry/api");
var import_client = require("../core/client.js");
var import_context = require("../core/context.js");
var import_feature_controller = require("../core/feature-controller.js");
var import_killswitch_engine = require("../core/killswitch-engine.js");
var import_version = require("../constants/version.js");
var import_logger = require("../utils/logger.js");
var import_uuid = require("../utils/uuid.js");
var import_context_propagation = require("../tracing/context-propagation.js");
var import_tracer = require("../tracing/tracer.js");
var import_trace_aggregator = require("../tracing/trace-aggregator.js");
var import_load_shedder = require("../transport/load-shedder.js");
var import_request_capture_utils = require("./request-capture-utils.js");
const LAYER_PATCH_GUARD = /* @__PURE__ */ Symbol.for("lynktrace.express.layer-patched");
const LEGACY_LAYER_PATCH_GUARD = /* @__PURE__ */ Symbol.for("pulse-sdk.express.layer-patched");
const ZERO_BIGINT = 0n;
let layersPatched = false;
function compileIgnoredLayers(ignoreMiddlewares) {
  if (!ignoreMiddlewares || ignoreMiddlewares.length === 0) return { names: null, regexes: null };
  const names = /* @__PURE__ */ new Set();
  const regexes = [];
  for (const pattern of ignoreMiddlewares) {
    if (typeof pattern === "string") names.add(pattern);
    else if (pattern instanceof RegExp) regexes.push(pattern);
  }
  return { names: names.size ? names : null, regexes: regexes.length ? regexes : null };
}
function isLayerIgnoredCompiled(name, names, regexes) {
  if (names?.has(name)) return true;
  if (regexes) {
    for (let i = 0; i < regexes.length; i++) {
      if (regexes[i].test(name)) return true;
    }
  }
  return false;
}
function ensureExpressLayersInstrumented(app, minDurationMs = 2, ignoreMiddlewares) {
  try {
    if (layersPatched) return;
    const globalState = globalThis;
    if (globalState[LAYER_PATCH_GUARD] || globalState[LEGACY_LAYER_PATCH_GUARD]) {
      layersPatched = true;
      return;
    }
    const router = app?.router || app?._router;
    if (!router || !Array.isArray(router.stack) || router.stack.length === 0) return;
    const firstLayer = router.stack[0];
    if (!firstLayer) return;
    const layerProto = Object.getPrototypeOf(firstLayer);
    if (!layerProto) return;
    const handleMethod = typeof layerProto.handleRequest === "function" ? "handleRequest" : typeof layerProto.handle_request === "function" ? "handle_request" : null;
    if (!handleMethod) return;
    const originalHandle = layerProto[handleMethod];
    if (typeof originalHandle !== "function") return;
    const compiledIgnore = compileIgnoredLayers(ignoreMiddlewares);
    layerProto[handleMethod] = function lynktraceLayerHandle(req, res, next) {
      try {
        const layerName = this?.name || this?.handle && this.handle.name || "<anonymous>";
        if (layerName === "lynktraceExpressMiddleware" || layerName === "pulseExpressMiddleware" || layerName === "expressInit" || layerName === "query" || layerName === "router" || isLayerIgnoredCompiled(layerName, compiledIgnore.names, compiledIgnore.regexes)) {
          return originalHandle.call(this, req, res, next);
        }
        let activeSpan = null;
        try {
          activeSpan = import_api.trace.getActiveSpan();
        } catch {
        }
        if (!activeSpan || activeSpan.isRecording?.() === false || import_killswitch_engine.KillswitchEngine.getInstance()?.isKilled("disableTracing")) {
          return originalHandle.call(this, req, res, next);
        }
        if (!(0, import_tracer.isLocalTailSamplingEnabled)() && (activeSpan.spanContext?.().traceFlags & 1) === 0) {
          return originalHandle.call(this, req, res, next);
        }
        const startTime = Date.now();
        let startHr;
        try {
          startHr = process.hrtime.bigint();
        } catch {
          startHr = ZERO_BIGINT;
        }
        let recorded = false;
        const recordTiming = (err) => {
          if (recorded) return;
          recorded = true;
          try {
            let durationMs = 0;
            if (startHr !== ZERO_BIGINT) {
              const endHr = process.hrtime.bigint();
              durationMs = Number(endHr - startHr) / 1e6;
            } else {
              durationMs = Date.now() - startTime;
            }
            if (durationMs >= minDurationMs || err) {
              const span = (0, import_tracer.startSpan)(`express.middleware - ${layerName}`, {
                startTime,
                kind: "internal",
                attributes: {
                  "express.layer.name": layerName,
                  "express.layer.type": "middleware",
                  "express.layer.duration_ms": Math.round(durationMs * 100) / 100
                }
              });
              if (err) {
                const error = err instanceof Error ? err : new Error(String(err));
                span.recordError(error);
                span.setStatus("error", error.message);
              } else {
                span.setStatus("ok");
              }
              span.end(startTime + Math.max(1, durationMs));
            }
          } catch {
          }
        };
        const wrappedNext = (err) => {
          recordTiming(err);
          return next(err);
        };
        try {
          return originalHandle.call(this, req, res, wrappedNext);
        } catch (syncErr) {
          recordTiming(syncErr);
          throw syncErr;
        }
      } catch (layerErr) {
        return originalHandle.call(this, req, res, next);
      }
    };
    globalState[LAYER_PATCH_GUARD] = true;
    globalState[LEGACY_LAYER_PATCH_GUARD] = true;
    layersPatched = true;
    const unpatch = () => {
      try {
        layerProto[handleMethod] = originalHandle;
      } catch {
      }
      delete globalState[LAYER_PATCH_GUARD];
      delete globalState[LEGACY_LAYER_PATCH_GUARD];
      layersPatched = false;
    };
    const reg = /* @__PURE__ */ Symbol.for("lynktrace.auto-instrumentation.teardowns");
    if (!Array.isArray(globalState[reg])) globalState[reg] = [];
    globalState[reg].push(unpatch);
  } catch {
  }
}
function instrumentExpress(app, options) {
  ensureExpressLayersInstrumented(
    app,
    options?.minMiddlewareDurationMs ?? 2,
    options?.ignoreMiddlewares
  );
}
class RequestExtra {
  #req;
  #res;
  #status = 0;
  #method = "";
  #url = "";
  #route = "";
  constructor(req, res, tenantId) {
    this.#req = req;
    this.#res = res;
    if (tenantId) this.tenantId = tenantId;
  }
  getStatusCode() {
    return this.#res ? this.#res.statusCode : this.#status;
  }
  getMethod() {
    return this.#req ? this.#req.method : this.#method;
  }
  getUrl() {
    return this.#req ? this.#req.originalUrl || this.#req.url : this.#url;
  }
  getRoute() {
    return this.#req ? normalizeRoute(this.#req) : this.#route;
  }
  finish(finalStatus, finalMethod, finalUrl, finalRoute) {
    this.#status = finalStatus;
    this.#method = finalMethod;
    this.#url = finalUrl;
    this.#route = finalRoute;
    this.#req = void 0;
    this.#res = void 0;
  }
}
function lynktraceMiddleware(options = {}) {
  const ignorePaths = options.ignorePaths;
  const ignoreMethods = options.ignoreMethods;
  const instrumentMiddleware = options.instrumentMiddleware !== false;
  const minMiddlewareDurationMs = options.minMiddlewareDurationMs ?? 2;
  const ignoreMiddlewares = options.ignoreMiddlewares;
  const trustedProxies = options.trustedProxies;
  const maxBreadcrumbs = options.maxBreadcrumbs ?? 100;
  return function lynktraceExpressMiddleware(req, res, next) {
    let nextCalled = false;
    try {
      if (!layersPatched && instrumentMiddleware && req?.app) {
        try {
          ensureExpressLayersInstrumented(
            req.app,
            minMiddlewareDurationMs,
            ignoreMiddlewares
          );
        } catch {
        }
      }
      let path = "/";
      try {
        path = requestPath(req);
      } catch {
        path = "/";
      }
      if ((0, import_request_capture_utils.matchesIgnoredPath)(path, ignorePaths)) {
        nextCalled = true;
        next();
        return;
      }
      const headers = req?.headers || EMPTY_HEADERS;
      let generatedRequestId;
      const headerRequestId = (0, import_request_capture_utils.headerString)(headers["x-request-id"]) ?? (0, import_request_capture_utils.headerString)(headers["x-correlation-id"]);
      let decision;
      try {
        decision = (0, import_request_capture_utils.evaluateCaptureGate)({
          path,
          method: req?.method ?? "GET",
          sampleKey: () => {
            const span = import_api.trace.getActiveSpan() ?? req?.__lynktraceServerSpan ?? req?.__pulseServerSpan;
            return (0, import_request_capture_utils.resolveTraceIdForSampling)(headers, span) ?? headerRequestId ?? (generatedRequestId ??= (0, import_uuid.generateId)());
          },
          localIgnorePaths: ignorePaths,
          ignorePathChecked: true,
          localIgnoreMethods: ignoreMethods
        });
      } catch {
        nextCalled = true;
        next();
        return;
      }
      if (!decision.capture) {
        nextCalled = true;
        next();
        return;
      }
      const safeNext = (err) => {
        if (!nextCalled) {
          nextCalled = true;
          next(err);
        }
      };
      const requestId = headerRequestId ?? (generatedRequestId ??= (0, import_uuid.generateId)());
      const tenantId = (0, import_request_capture_utils.headerString)(headers["x-tenant-id"]);
      const userId = extractUserId(req);
      const sessionId = (0, import_request_capture_utils.headerString)(headers["x-session-id"]);
      const userAgent = (0, import_request_capture_utils.headerString)(headers["user-agent"]);
      const referer = (0, import_request_capture_utils.headerString)(headers["referer"] ?? headers["referrer"]);
      const clientIp = (0, import_request_capture_utils.resolveClientIp)(headers, req?.socket?.remoteAddress, trustedProxies, decision.maskIp);
      const startTime = Date.now();
      const extra = new RequestExtra(req, res, tenantId);
      const store = (0, import_context.createContextStore)(
        requestId,
        maxBreadcrumbs,
        {
          userId,
          sessionId,
          extra,
          tags: EXPRESS_TAGS
        }
      );
      const captureHeaders = decision.allowHeaders;
      const captureQuery = decision.allowQuery;
      const captureBody = decision.allowBody;
      let activeSpan = import_api.trace.getActiveSpan() ?? req?.__lynktraceServerSpan ?? req?.__pulseServerSpan;
      let createdServerSpan = false;
      let isTracingActive = false;
      try {
        const featureCtrl = import_feature_controller.FeatureController.getInstance();
        const killswitchEngine = import_killswitch_engine.KillswitchEngine.getInstance();
        isTracingActive = !killswitchEngine?.isKilled("disableTracing") && (!featureCtrl || featureCtrl.isEnabled("tracing"));
      } catch {
      }
      let parentContext = void 0;
      if (!activeSpan && isTracingActive) {
        try {
          parentContext = (0, import_context_propagation.extractTraceContext)(headers);
        } catch {
        }
      }
      if (!activeSpan && isTracingActive) {
        try {
          const tracer = import_api.trace.getTracer(import_version.SDK_NAME, import_version.SDK_VERSION);
          activeSpan = tracer.startSpan(
            `HTTP ${req?.method ?? "GET"} ${path}`,
            {
              kind: import_api.SpanKind.SERVER,
              attributes: {
                "http.method": req?.method ?? "GET",
                "http.url": req?.originalUrl || req?.url,
                "http.route": path,
                "http.target": req?.url,
                ...req?.headers?.host ? { "http.host": req.headers.host } : {},
                ...headers["host"] ? { "http.host": String(headers["host"]) } : {},
                ...userAgent ? { "http.user_agent": userAgent } : {},
                ...clientIp ? { "http.client_ip": clientIp } : {}
              }
            },
            parentContext ?? import_api.context.active()
          );
          createdServerSpan = true;
        } catch {
        }
      }
      const runInScope = () => {
        try {
          (0, import_context.withContext)(store, () => {
            let captured = false;
            const captureCompletion = () => {
              if (captured) return;
              captured = true;
              const statusCode = res?.statusCode ?? 200;
              const latencyMs = Date.now() - startTime;
              const responseSize = typeof res?.getHeader === "function" ? extractContentLength(res.getHeader("content-length")) : void 0;
              const rawBody = req?.body;
              const rawReqHeaders = captureHeaders ? req?.headers : void 0;
              const rawReqQuery = captureQuery ? req?.query : void 0;
              const route = normalizeRoute(req);
              const method = req?.method ?? "GET";
              const url = req?.originalUrl || req?.url || "/";
              extra.finish(statusCode, method, url, route);
              const currentActiveSpan = import_api.trace.getActiveSpan() ?? activeSpan;
              if (currentActiveSpan && currentActiveSpan.isRecording?.() !== false) {
                try {
                  if (typeof currentActiveSpan.updateName === "function") {
                    ;
                    currentActiveSpan.updateName(`HTTP ${method} ${route}`);
                  }
                  const enrichmentAttrs = {
                    "http.route": route,
                    "http.status_code": statusCode,
                    "http.response.status_code": statusCode,
                    "lynktrace.request_id": requestId,
                    "pulse.request_id": requestId,
                    "lynktrace.latency_ms": latencyMs,
                    "pulse.latency_ms": latencyMs
                  };
                  if (tenantId) {
                    enrichmentAttrs["lynktrace.tenant_id"] = tenantId;
                    enrichmentAttrs["pulse.tenant_id"] = tenantId;
                  }
                  if (userId) {
                    enrichmentAttrs["lynktrace.user_id"] = userId;
                    enrichmentAttrs["pulse.user_id"] = userId;
                  }
                  if (sessionId) {
                    enrichmentAttrs["lynktrace.session_id"] = sessionId;
                    enrichmentAttrs["pulse.session_id"] = sessionId;
                  }
                  if (clientIp) {
                    enrichmentAttrs["http.client_ip"] = clientIp;
                    enrichmentAttrs["client.address"] = clientIp;
                  }
                  if (userAgent) {
                    enrichmentAttrs["http.user_agent"] = userAgent;
                    enrichmentAttrs["user_agent.original"] = userAgent;
                  }
                  if (referer) enrichmentAttrs["http.referer"] = referer;
                  if (responseSize !== void 0) enrichmentAttrs["http.response.body.size"] = responseSize;
                  const reqContentLength = extractContentLength(headers["content-length"]);
                  if (reqContentLength !== void 0) enrichmentAttrs["http.request.body.size"] = reqContentLength;
                  currentActiveSpan.setAttributes(enrichmentAttrs);
                  if (res && res.statusCode >= 500) {
                    currentActiveSpan.setStatus({ code: import_api.SpanStatusCode.ERROR });
                  } else if (res && res.statusCode >= 100 && res.statusCode < 400) {
                    currentActiveSpan.setStatus({ code: import_api.SpanStatusCode.OK });
                  }
                } catch {
                }
              }
              if (createdServerSpan && activeSpan) {
                try {
                  activeSpan.end();
                } catch (endErr) {
                  (0, import_logger.getLogger)().error("Failed to end server span", { error: endErr });
                }
              }
              if (import_load_shedder.loadShedder.shouldShedCompletedRequest(
                statusCode,
                () => currentActiveSpan?.spanContext().traceId || store.traceId || requestId
              )) return;
              setImmediate(() => {
                (0, import_context.withContext)(store, () => {
                  try {
                    const bodySnapshot = (0, import_request_capture_utils.captureBodySnapshot)(rawBody, captureBody);
                    const ids = import_api.trace.getActiveSpan()?.spanContext();
                    const fallback = !ids?.traceId && !store.traceId || !ids?.spanId && !store.spanId ? activeSpan?.spanContext() : void 0;
                    if (ids?.traceId && !store.traceId) store.traceId = ids.traceId;
                    if (ids?.spanId && !store.spanId) store.spanId = ids.spanId;
                    (0, import_captureRequest.captureRequest)({
                      type: "request",
                      requestId,
                      method,
                      url: route,
                      statusCode,
                      latency: latencyMs,
                      timestamp: startTime,
                      traceId: ids?.traceId || store.traceId || fallback?.traceId,
                      spanId: ids?.spanId || store.spanId || fallback?.spanId,
                      ...userId ? { userId } : {},
                      ...tenantId ? { tenantId } : {},
                      ...sessionId ? { sessionId } : {},
                      ...clientIp ? { clientIp } : {},
                      ...userAgent ? { userAgent } : {},
                      ...referer ? { referer } : {},
                      ...captureHeaders ? { headers: scrubHeadersSafe(rawReqHeaders ?? headers) } : {},
                      ...captureQuery && isRecord(rawReqQuery) ? { query: (0, import_request_capture_utils.scrubQuery)(rawReqQuery) } : {},
                      ...bodySnapshot.body ? { body: bodySnapshot.body } : {},
                      ...bodySnapshot.bodySize !== void 0 ? { bodySize: bodySnapshot.bodySize } : {},
                      ...responseSize !== void 0 ? { responseSize } : {},
                      framework: "express",
                      route
                    });
                  } catch (err) {
                    (0, import_logger.getLogger)().error("lynktraceMiddleware completion failed", { error: err });
                  }
                });
              });
            };
            if (res && typeof res.once === "function") {
              try {
                res.once("finish", captureCompletion);
                res.once("close", captureCompletion);
                res.once(import_node_events.errorMonitor, (error) => {
                  const errObj = error instanceof Error ? error : new Error(String(error));
                  (0, import_context.withContext)(store, () => {
                    try {
                      if (store.extra) {
                        ;
                        store.extra.mechanism = "express.res.error";
                        store.extra.handled = true;
                      }
                      (0, import_captureException.captureException)(errObj);
                      const currentActiveSpan = import_api.trace.getActiveSpan() ?? activeSpan;
                      if (currentActiveSpan) {
                        try {
                          currentActiveSpan.recordException(errObj);
                          currentActiveSpan.setStatus({ code: import_api.SpanStatusCode.ERROR, message: errObj.message });
                        } catch {
                        }
                      }
                    } catch (err) {
                      (0, import_logger.getLogger)().error("lynktraceMiddleware error capture failed", { error: err });
                    }
                  });
                });
              } catch {
              }
            }
            safeNext();
          });
        } catch {
          safeNext();
        }
      };
      const current = import_api.context.active();
      if (activeSpan && (parentContext && parentContext !== current || import_api.trace.getSpan(current) !== activeSpan)) {
        try {
          import_api.context.with(import_api.trace.setSpan(parentContext ?? import_api.context.active(), activeSpan), runInScope);
        } catch {
          runInScope();
        }
      } else {
        runInScope();
      }
    } catch (unhandledErr) {
      try {
        (0, import_logger.getLogger)().error("lynktraceMiddleware unhandled exception", { error: unhandledErr });
      } catch {
      }
      if (!nextCalled) {
        nextCalled = true;
        next();
      }
    }
  };
}
function expressErrorHandler() {
  return function lynktraceExpressErrorHandler2(err, req, res, next) {
    try {
      if (err) {
        try {
          const store = (0, import_context.getRequestContext)();
          const error = err instanceof Error ? err : new Error(String(err));
          if (err && typeof err === "object") {
            try {
              err[/* @__PURE__ */ Symbol.for("lynktrace.captured_error")] = true;
            } catch {
            }
          }
          try {
            error[/* @__PURE__ */ Symbol.for("lynktrace.captured_error")] = true;
          } catch {
          }
          if (store && store.extra && typeof error.stack === "string") {
            ;
            store.extra.expressCapturedStack = error.stack;
          }
          (0, import_captureException.captureException)(error, { severity: "error", mechanism: "express.next", handled: true });
          const activeSpan = import_api.trace.getActiveSpan();
          if (activeSpan) {
            try {
              activeSpan.recordException(error);
              activeSpan.setStatus({ code: import_api.SpanStatusCode.ERROR, message: error.message });
            } catch {
            }
          }
        } catch {
        }
      }
    } catch {
    } finally {
      if (typeof next === "function") {
        next(err);
      }
    }
  };
}
const lynktraceExpressErrorHandler = expressErrorHandler;
function requestPath(req) {
  const rawUrl = req?.url;
  const path = typeof rawUrl === "string" && rawUrl.startsWith("/") && !rawUrl.startsWith("//") && !Object.prototype.hasOwnProperty.call(req, "path") ? rawUrl : req?.path || req?.originalUrl || rawUrl || "/";
  const query = path.indexOf("?");
  return query === -1 ? path : path.slice(0, query) || "/";
}
function normalizeRoute(req) {
  try {
    const routePath = routePathToString(req?.route?.path);
    if (routePath) {
      const base = req?.baseUrl && req.baseUrl !== "/" ? req.baseUrl : "";
      return `${base}${routePath}`;
    }
    return requestPath(req);
  } catch {
    return "/";
  }
}
function routePathToString(path) {
  if (typeof path === "string") return path;
  if (path instanceof RegExp) return path.source;
  return void 0;
}
function extractUserId(req) {
  try {
    const user = req?.user;
    const value = user?.id ?? user?.userId;
    return typeof value === "string" || typeof value === "number" ? String(value) : void 0;
  } catch {
    return void 0;
  }
}
function extractContentLength(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Number.parseInt(value, 10);
    return Number.isFinite(parsed) ? parsed : void 0;
  }
  if (Array.isArray(value) && value.length > 0) {
    const parsed = Number.parseInt(String(value[0]), 10);
    return Number.isFinite(parsed) ? parsed : void 0;
  }
  return void 0;
}
const EMPTY_HEADERS = Object.freeze({});
const EXPRESS_TAGS = Object.freeze({ framework: "express" });
function scrubHeadersSafe(headers) {
  if (!headers || typeof headers !== "object") return {};
  try {
    return (0, import_request_capture_utils.scrubHeaders)(headers) ?? {};
  } catch {
    return {};
  }
}
function isRecord(value) {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  ensureExpressLayersInstrumented,
  expressErrorHandler,
  instrumentExpress,
  lynktraceExpressErrorHandler,
  lynktraceMiddleware
});
