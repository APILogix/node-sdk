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
var import_captureException = require("../capture/captureException.js");
var import_captureRequest = require("../capture/captureRequest.js");
var import_api = require("@opentelemetry/api");
var import_client = require("../core/client.js");
var import_context = require("../core/context.js");
var import_feature_controller = require("../core/feature-controller.js");
var import_killswitch_engine = require("../core/killswitch-engine.js");
var import_config_manager = require("../core/config-manager.js");
var import_version = require("../constants/version.js");
var import_logger = require("../utils/logger.js");
var import_uuid = require("../utils/uuid.js");
var import_context_propagation = require("../tracing/context-propagation.js");
var import_tracer = require("../tracing/tracer.js");
var import_trace_aggregator = require("../tracing/trace-aggregator.js");
var import_request_capture_utils = require("./request-capture-utils.js");
const LAYER_PATCH_GUARD = /* @__PURE__ */ Symbol.for("lynktrace.express.layer-patched");
const LEGACY_LAYER_PATCH_GUARD = /* @__PURE__ */ Symbol.for("pulse-sdk.express.layer-patched");
function isLayerIgnored(name, ignoreMiddlewares) {
  if (!ignoreMiddlewares || ignoreMiddlewares.length === 0) return false;
  return ignoreMiddlewares.some((pattern) => {
    if (typeof pattern === "string") return name === pattern;
    if (pattern instanceof RegExp) return pattern.test(name);
    return false;
  });
}
function ensureExpressLayersInstrumented(app, minDurationMs = 2, ignoreMiddlewares) {
  try {
    const globalState = globalThis;
    if (globalState[LAYER_PATCH_GUARD] || globalState[LEGACY_LAYER_PATCH_GUARD]) return;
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
    layerProto[handleMethod] = function lynktraceLayerHandle(req, res, next) {
      try {
        const layerName = this?.name || this?.handle && this.handle.name || "<anonymous>";
        if (layerName === "lynktraceExpressMiddleware" || layerName === "pulseExpressMiddleware" || layerName === "expressInit" || layerName === "query" || layerName === "router" || isLayerIgnored(layerName, ignoreMiddlewares)) {
          return originalHandle.call(this, req, res, next);
        }
        let activeSpan = null;
        try {
          activeSpan = import_api.trace.getActiveSpan();
        } catch {
        }
        if (!activeSpan) {
          return originalHandle.call(this, req, res, next);
        }
        const startTime = Date.now();
        let startHr;
        try {
          startHr = process.hrtime.bigint();
        } catch {
          startHr = BigInt(0);
        }
        let recorded = false;
        const recordTiming = (err) => {
          if (recorded) return;
          recorded = true;
          try {
            let durationMs = 0;
            if (startHr !== BigInt(0)) {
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
function lynktraceMiddleware(options = {}) {
  return function lynktraceExpressMiddleware(req, res, next) {
    let nextCalled = false;
    const safeNext = (err) => {
      if (!nextCalled) {
        nextCalled = true;
        next(err);
      }
    };
    try {
      if (options.instrumentMiddleware !== false && req?.app) {
        try {
          ensureExpressLayersInstrumented(
            req.app,
            options.minMiddlewareDurationMs ?? 2,
            options.ignoreMiddlewares
          );
        } catch {
        }
      }
      let path = "/";
      try {
        path = (req?.path || req?.originalUrl || req?.url || "/").split("?")[0] || "/";
      } catch {
        path = "/";
      }
      if ((0, import_request_capture_utils.matchesIgnoredPath)(path, options.ignorePaths)) {
        safeNext();
        return;
      }
      const headers = req?.headers || {};
      const requestId = (0, import_request_capture_utils.headerString)(headers["x-request-id"]) ?? (0, import_request_capture_utils.headerString)(headers["x-correlation-id"]) ?? (0, import_uuid.generateId)();
      const tenantId = (0, import_request_capture_utils.headerString)(headers["x-tenant-id"]);
      let decision = {
        capture: false,
        allowHeaders: false,
        allowQuery: false,
        allowBody: false,
        allowResponse: false,
        allowCookies: false,
        maskIp: true,
        sampledRate: 0
      };
      try {
        decision = (0, import_request_capture_utils.evaluateCaptureGate)({
          path,
          method: req?.method ?? "GET",
          sampleKey: requestId,
          localIgnorePaths: options.ignorePaths,
          localIgnoreMethods: options.ignoreMethods
        });
      } catch {
        safeNext();
        return;
      }
      if (!decision.capture) {
        safeNext();
        return;
      }
      const userId = extractUserId(req);
      const sessionId = (0, import_request_capture_utils.headerString)(headers["x-session-id"]);
      const userAgent = (0, import_request_capture_utils.headerString)(headers["user-agent"]);
      const referer = (0, import_request_capture_utils.headerString)(headers["referer"] ?? headers["referrer"]);
      const clientIp = (0, import_request_capture_utils.resolveClientIp)(headers, req?.socket?.remoteAddress, options.trustedProxies, decision.maskIp);
      const startTime = Date.now();
      const extra = tenantId ? { tenantId } : {};
      try {
        Object.defineProperties(extra, {
          getStatusCode: { value: () => res?.statusCode, enumerable: false, configurable: true, writable: true },
          getMethod: { value: () => req?.method, enumerable: false, configurable: true, writable: true },
          getUrl: { value: () => req?.originalUrl || req?.url, enumerable: false, configurable: true, writable: true },
          getRoute: { value: () => normalizeRoute(req), enumerable: false, configurable: true, writable: true }
        });
      } catch {
      }
      const store = (0, import_context.createContextStore)(
        requestId,
        options.maxBreadcrumbs ?? 100,
        {
          userId,
          sessionId,
          extra,
          tags: { framework: "express" }
        }
      );
      const captureHeaders = decision.allowHeaders;
      const captureQuery = decision.allowQuery;
      const captureBody = decision.allowBody;
      const configManager = import_config_manager.ConfigManager.getInstance();
      let httpInstrumentationEnabled = false;
      try {
        const config = configManager.getConfigOrNull();
        const instr = config?.instrumentation;
        httpInstrumentationEnabled = typeof instr === "boolean" ? instr : Boolean(instr?.http ?? instr?.enabled ?? true);
      } catch {
      }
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
      try {
        parentContext = (0, import_context_propagation.extractTraceContext)(headers);
      } catch {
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
            try {
              (0, import_context.attachRequestContextToActiveSpan)(store);
            } catch {
            }
            let captured = false;
            const captureCompletion = () => {
              if (captured) return;
              captured = true;
              const statusCode = res?.statusCode ?? 200;
              const latencyMs = Date.now() - startTime;
              const responseSize = typeof res?.getHeader === "function" ? extractContentLength(res.getHeader("content-length")) : void 0;
              const rawBody = req?.body;
              const rawReqHeaders = req?.headers;
              const rawReqQuery = req?.query;
              const route = normalizeRoute(req);
              const method = req?.method ?? "GET";
              const url = req?.originalUrl || req?.url || "/";
              try {
                Object.defineProperties(extra, {
                  getStatusCode: { value: () => statusCode, enumerable: false, configurable: true, writable: true },
                  getMethod: { value: () => method, enumerable: false, configurable: true, writable: true },
                  getUrl: { value: () => url, enumerable: false, configurable: true, writable: true },
                  getRoute: { value: () => route, enumerable: false, configurable: true, writable: true }
                });
              } catch {
              }
              const currentActiveSpan = import_api.trace.getActiveSpan() ?? activeSpan;
              if (currentActiveSpan) {
                try {
                  if (typeof currentActiveSpan.updateName === "function") {
                    ;
                    currentActiveSpan.updateName(`HTTP ${req?.method ?? "GET"} ${route}`);
                  }
                  const enrichmentAttrs = {
                    "http.route": route,
                    "http.status_code": statusCode,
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
                  if (clientIp) enrichmentAttrs["http.client_ip"] = clientIp;
                  if (userAgent) enrichmentAttrs["http.user_agent"] = userAgent;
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
                  const serverSpan = activeSpan;
                  const traceId = serverSpan.spanContext().traceId;
                  let ended = false;
                  const endServerSpan = () => {
                    if (ended) return;
                    ended = true;
                    try {
                      serverSpan.end();
                    } catch (endErr) {
                      (0, import_logger.getLogger)().error("Failed to end server span", { error: endErr });
                    }
                  };
                  const aggregator = (0, import_trace_aggregator.getTraceAggregator)();
                  if (aggregator.getActiveSpanCount(traceId) > 1) {
                    aggregator.waitForActiveChildren(traceId, endServerSpan, 1e4);
                  } else {
                    endServerSpan();
                  }
                } catch {
                }
              }
              setImmediate(() => {
                (0, import_context.withContext)(store, () => {
                  try {
                    const bodySnapshot = (0, import_request_capture_utils.captureBodySnapshot)(rawBody, captureBody);
                    if (currentActiveSpan && bodySnapshot.bodySize !== void 0) {
                      try {
                        currentActiveSpan.setAttribute("http.request.body.size", bodySnapshot.bodySize);
                      } catch {
                      }
                    }
                    (0, import_captureRequest.captureRequest)({
                      type: "request",
                      requestId,
                      method: req?.method ?? "GET",
                      url: route,
                      statusCode,
                      latency: latencyMs,
                      timestamp: startTime,
                      traceId: (0, import_context.getTraceId)() ?? store.traceId ?? activeSpan?.spanContext()?.traceId,
                      spanId: (0, import_context.getSpanId)() ?? store.spanId ?? activeSpan?.spanContext()?.spanId,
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
                res.once("error", (error) => {
                  (0, import_context.withContext)(store, () => {
                    try {
                      if (store.extra) {
                        ;
                        store.extra.mechanism = "express.res.error";
                        store.extra.handled = true;
                      }
                      (0, import_captureException.captureException)(error);
                      const currentActiveSpan = import_api.trace.getActiveSpan() ?? activeSpan;
                      if (currentActiveSpan) {
                        try {
                          currentActiveSpan.recordException(error);
                          currentActiveSpan.setStatus({ code: import_api.SpanStatusCode.ERROR, message: error.message });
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
            const wrappedNext = (err) => {
              if (err) {
                const error = err instanceof Error ? err : new Error(String(err));
                (0, import_context.withContext)(store, () => {
                  try {
                    if (store.extra) {
                      ;
                      store.extra.mechanism = "express.next";
                      store.extra.handled = true;
                    }
                    (0, import_captureException.captureException)(error);
                    const currentActiveSpan = import_api.trace.getActiveSpan() ?? activeSpan;
                    if (currentActiveSpan) {
                      try {
                        currentActiveSpan.recordException(error);
                        currentActiveSpan.setStatus({ code: import_api.SpanStatusCode.ERROR, message: error.message });
                      } catch {
                      }
                    }
                  } catch (captureErr) {
                    (0, import_logger.getLogger)().error("lynktraceMiddleware next(err) capture failed", { error: captureErr });
                  }
                });
              }
              safeNext(err);
            };
            wrappedNext();
          });
        } catch {
          safeNext();
        }
      };
      if (activeSpan) {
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
      safeNext();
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
function normalizeRoute(req) {
  try {
    const routePath = routePathToString(req?.route?.path);
    if (routePath) {
      const base = req?.baseUrl && req.baseUrl !== "/" ? req.baseUrl : "";
      return `${base}${routePath}`;
    }
    return (req?.path || req?.originalUrl || req?.url || "").split("?")[0] || "/";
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
function scrubHeadersSafe(headers) {
  if (!headers || typeof headers !== "object") return {};
  try {
    const clone = {};
    for (const [key, value] of Object.entries(headers)) clone[key] = value;
    return (0, import_request_capture_utils.scrubHeaders)(clone) ?? {};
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
