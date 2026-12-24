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
var fastify_exports = {};
__export(fastify_exports, {
  lynktraceFastifyPlugin: () => lynktraceFastifyPlugin
});
module.exports = __toCommonJS(fastify_exports);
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
var import_trace_aggregator = require("../tracing/trace-aggregator.js");
var import_load_shedder = require("../transport/load-shedder.js");
var import_request_capture_utils = require("./request-capture-utils.js");
function lynktraceFastifyPlugin(fastify, opts, done) {
  const options = opts ?? {};
  fastify.addHook("onRequest", (request, _reply, hookDone) => {
    try {
      const path = request.url.split("?")[0] || "/";
      if ((0, import_request_capture_utils.matchesIgnoredPath)(path, options.ignorePaths)) {
        hookDone();
        return;
      }
      const headers = request.headers || {};
      const requestId = (0, import_request_capture_utils.headerString)(headers["x-request-id"]) ?? (0, import_request_capture_utils.headerString)(headers["x-correlation-id"]) ?? request.id ?? (0, import_uuid.generateId)();
      const tenantId = (0, import_request_capture_utils.headerString)(headers["x-tenant-id"]);
      const resolveSampleKey = () => (0, import_request_capture_utils.resolveTraceIdForSampling)(headers, import_api.trace.getActiveSpan()) ?? requestId;
      const decision = (0, import_request_capture_utils.evaluateCaptureGate)({
        path,
        method: request.method,
        sampleKey: resolveSampleKey,
        localIgnorePaths: options.ignorePaths,
        localIgnoreMethods: options.ignoreMethods
      });
      if (!decision.capture) {
        hookDone();
        return;
      }
      const userId = extractUserId(request);
      const sessionId = (0, import_request_capture_utils.headerString)(headers["x-session-id"]);
      const userAgent = (0, import_request_capture_utils.headerString)(headers["user-agent"]);
      const referer = (0, import_request_capture_utils.headerString)(headers["referer"] ?? headers["referrer"]);
      const clientIp = (0, import_request_capture_utils.resolveClientIp)(headers, request.socket?.remoteAddress, options.trustedProxies, decision.maskIp, request.ip);
      const extra = tenantId ? { tenantId } : {};
      Object.defineProperties(extra, {
        getStatusCode: { value: () => request.raw?.statusCode ?? request.reply?.statusCode, enumerable: false, configurable: true, writable: true },
        getMethod: { value: () => request.method, enumerable: false, configurable: true, writable: true },
        getUrl: { value: () => request.url, enumerable: false, configurable: true, writable: true },
        getRoute: { value: () => normalizeRoute(request), enumerable: false, configurable: true, writable: true }
      });
      const store = (0, import_context.createContextStore)(
        requestId,
        options.maxBreadcrumbs ?? 100,
        {
          userId,
          sessionId,
          extra,
          tags: { framework: "fastify" }
        }
      );
      const tracer = import_api.trace.getTracer(import_version.SDK_NAME, import_version.SDK_VERSION);
      let activeSpan = import_api.trace.getActiveSpan();
      let createdServerSpan = false;
      const featureCtrl = import_feature_controller.FeatureController.getInstance();
      const killswitchEngine = import_killswitch_engine.KillswitchEngine.getInstance();
      const isTracingActive = !killswitchEngine?.isKilled("disableTracing") && (!featureCtrl || featureCtrl.isEnabled("tracing"));
      const parentContext = (0, import_context_propagation.extractTraceContext)(headers);
      if (!activeSpan && isTracingActive) {
        try {
          activeSpan = tracer.startSpan(
            `HTTP ${request.method} ${path}`,
            {
              kind: import_api.SpanKind.SERVER,
              attributes: {
                "http.method": request.method,
                "http.url": request.url,
                "http.route": path,
                "http.target": request.url,
                ...request.headers.host ? { "http.host": String(request.headers.host) } : {},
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
      request.lynktrace = {
        requestId,
        store,
        startTime: Date.now(),
        captured: false,
        activeSpan,
        createdServerSpan,
        tenantId,
        userId,
        sessionId,
        clientIp,
        userAgent,
        referer,
        captureHeaders: decision.allowHeaders,
        captureQuery: decision.allowQuery,
        captureBody: decision.allowBody
      };
      request.pulse = request.lynktrace;
      let doneCalled = false;
      const safeHookDone = () => {
        if (doneCalled) return;
        doneCalled = true;
        hookDone();
      };
      const runHook = () => {
        (0, import_context.withContext)(store, () => {
          try {
            (0, import_context.attachRequestContextToActiveSpan)(store);
          } catch {
          }
          safeHookDone();
        });
      };
      if (createdServerSpan && activeSpan) {
        import_api.context.with(import_api.trace.setSpan(parentContext ?? import_api.context.active(), activeSpan), runHook);
      } else {
        runHook();
      }
    } catch (err) {
      (0, import_logger.getLogger)().error("lynktraceFastifyPlugin onRequest failed", { error: err });
      hookDone();
    }
  });
  fastify.addHook("preHandler", (request, _reply, hookDone) => {
    const state = request.lynktrace ?? request.pulse;
    if (!state) {
      hookDone();
      return;
    }
    let doneCalled = false;
    const safeHookDone = () => {
      if (doneCalled) return;
      doneCalled = true;
      hookDone();
    };
    const runInScope = () => {
      (0, import_context.withContext)(state.store, () => {
        try {
          (0, import_context.attachRequestContextToActiveSpan)(state.store);
        } catch {
        }
        safeHookDone();
      });
    };
    try {
      if (state.createdServerSpan && state.activeSpan) {
        import_api.context.with(import_api.trace.setSpan(import_api.context.active(), state.activeSpan), runInScope);
      } else {
        runInScope();
      }
    } catch {
      safeHookDone();
    }
  });
  fastify.addHook("onResponse", (request, reply, hookDone) => {
    const state = request.lynktrace ?? request.pulse;
    if (!state) {
      hookDone();
      return;
    }
    (0, import_context.withContext)(state.store, () => {
      try {
        const statusCode = reply.statusCode ?? reply.raw?.statusCode ?? 0;
        if (statusCode >= 500 && !state.store.extra?.["fastifyErrorCaptured"]) {
          const defaultMsg = `Fastify HTTP ${statusCode} error`;
          const err = reply?.raw?._error ?? request?.raw?._error ?? new Error(defaultMsg);
          if (state.store.extra) {
            ;
            state.store.extra.mechanism = "fastify.onError";
            state.store.extra.handled = true;
            state.store.extra.statusCode = statusCode;
            state.store.extra.getStatusCode = () => statusCode;
            state.store.extra.fastifyErrorCaptured = true;
          }
          (0, import_context.attachRequestContextToActiveSpan)(state.store);
          (0, import_captureException.captureException)(err);
        }
        captureFastifyCompletion(request, reply, state);
      } catch (err) {
        (0, import_logger.getLogger)().error("lynktraceFastifyPlugin completion failed", { error: err });
      }
      hookDone();
    });
  });
  fastify.addHook("preSerialization", (request, reply, payload, hookDone) => {
    try {
      const state = request.lynktrace ?? request.pulse;
      if (state) {
        const actualStatusCode = payload?.statusCode ?? reply.statusCode ?? reply.raw?.statusCode ?? 200;
        if (shouldCaptureFastifyError(actualStatusCode, payload instanceof Error, options.captureValidationErrors === true) && (payload instanceof Error || payload && typeof payload === "object" && payload.message)) {
          (0, import_context.withContext)(state.store, () => {
            try {
              if (state.store.extra) {
                ;
                state.store.extra.mechanism = "fastify.onError";
                state.store.extra.handled = true;
                state.store.extra.statusCode = actualStatusCode;
                state.store.extra.getStatusCode = () => actualStatusCode;
                state.store.extra.fastifyErrorCaptured = true;
              }
              (0, import_context.attachRequestContextToActiveSpan)(state.store);
              (0, import_captureException.captureException)(payload instanceof Error ? payload : new Error(String(payload.message)));
            } catch (err) {
              (0, import_logger.getLogger)().error("lynktraceFastifyPlugin preSerialization error capture failed", { error: err });
            }
          });
        }
      }
    } catch {
    }
    hookDone(null, payload);
  });
  fastify.addHook("onError", (request, reply, error, hookDone) => {
    try {
      const state = request.lynktrace ?? request.pulse;
      if (!state) {
        if (typeof hookDone === "function") hookDone();
        return;
      }
      const errStatusCode = error?.statusCode ?? error?.status ?? (reply.statusCode && reply.statusCode !== 200 ? reply.statusCode : void 0) ?? (reply.raw?.statusCode && reply.raw.statusCode !== 200 ? reply.raw.statusCode : void 0) ?? 500;
      if (!shouldCaptureFastifyError(errStatusCode, true, options.captureValidationErrors === true)) {
        if (typeof hookDone === "function") hookDone();
        return;
      }
      (0, import_context.withContext)(state.store, () => {
        try {
          if (state.store.extra) {
            ;
            state.store.extra.mechanism = "fastify.onError";
            state.store.extra.handled = true;
            state.store.extra.statusCode = errStatusCode;
            state.store.extra.getStatusCode = () => errStatusCode;
            state.store.extra.fastifyErrorCaptured = true;
          }
          (0, import_context.attachRequestContextToActiveSpan)(state.store);
          (0, import_captureException.captureException)(error);
          const currentActiveSpan = import_api.trace.getActiveSpan() ?? state.activeSpan;
          if (currentActiveSpan) {
            try {
              currentActiveSpan.recordException(error);
              currentActiveSpan.setStatus({ code: import_api.SpanStatusCode.ERROR, message: error?.message ?? String(error) });
            } catch {
            }
          }
        } catch (err) {
          (0, import_logger.getLogger)().error("lynktraceFastifyPlugin error capture failed", { error: err });
        }
      });
    } catch {
    }
    if (typeof hookDone === "function") hookDone();
  });
  fastify.addHook("onSend", (request, reply, payload, hookDone) => {
    try {
      const state = request.lynktrace ?? request.pulse;
      const statusCode = reply.statusCode ?? reply.raw?.statusCode ?? 200;
      if (statusCode < 400 && !(payload instanceof Error)) {
        hookDone(null, payload);
        return;
      }
      if (state && !state.store.extra?.["fastifyErrorCaptured"]) {
        let errToCapture = null;
        let effectiveStatusCode = statusCode;
        if (payload instanceof Error) {
          errToCapture = payload;
          effectiveStatusCode = payload.statusCode ?? effectiveStatusCode;
        } else {
          let payloadStr = "";
          const MAX_ERROR_PAYLOAD_BYTES = 64 * 1024;
          if (typeof payload === "string") {
            if (payload.length <= MAX_ERROR_PAYLOAD_BYTES) {
              payloadStr = payload;
            }
          } else if (Buffer.isBuffer(payload)) {
            if (payload.byteLength <= MAX_ERROR_PAYLOAD_BYTES) {
              payloadStr = payload.toString("utf8");
            }
          } else if (payload && typeof payload === "object") {
            const obj = payload;
            if (typeof obj["statusCode"] === "number") {
              effectiveStatusCode = obj["statusCode"];
            }
            if (typeof obj["message"] === "string" && effectiveStatusCode >= 400) {
              errToCapture = new Error(String(obj["message"]));
            }
          }
          if (payloadStr) {
            try {
              const parsed = JSON.parse(payloadStr);
              if (parsed && typeof parsed === "object") {
                if (typeof parsed["statusCode"] === "number") {
                  effectiveStatusCode = parsed["statusCode"];
                }
                if (typeof parsed["message"] === "string" && effectiveStatusCode >= 400) {
                  errToCapture = new Error(parsed["message"]);
                }
              }
            } catch {
            }
          }
        }
        if (errToCapture && shouldCaptureFastifyError(
          effectiveStatusCode,
          payload instanceof Error,
          options.captureValidationErrors === true
        )) {
          (0, import_context.withContext)(state.store, () => {
            try {
              if (state.store.extra) {
                ;
                state.store.extra.mechanism = "fastify.onError";
                state.store.extra.handled = true;
                state.store.extra.statusCode = effectiveStatusCode;
                state.store.extra.getStatusCode = () => effectiveStatusCode;
                state.store.extra.fastifyErrorCaptured = true;
              }
              (0, import_context.attachRequestContextToActiveSpan)(state.store);
              (0, import_captureException.captureException)(errToCapture);
            } catch (err) {
              (0, import_logger.getLogger)().error("lynktraceFastifyPlugin onSend error capture failed", { error: err });
            }
          });
        }
      }
    } catch {
    }
    hookDone(null, payload);
  });
  done();
}
function shouldCaptureFastifyError(statusCode, isError, captureValidationErrors) {
  if (statusCode >= 500) return true;
  if (statusCode === 422) return captureValidationErrors;
  if (statusCode >= 400) return false;
  return isError;
}
;
lynktraceFastifyPlugin[/* @__PURE__ */ Symbol.for("skip-override")] = true;
lynktraceFastifyPlugin[/* @__PURE__ */ Symbol.for("fastify.display-name")] = "lynktrace-fastify";
function captureFastifyCompletion(request, reply, state) {
  if (state.captured) return;
  state.captured = true;
  const statusCode = reply.statusCode ?? reply.raw?.statusCode ?? 0;
  const latencyMs = Date.now() - state.startTime;
  const responseSize = extractContentLength(reply.getHeader?.("content-length"));
  const rawBody = request.body;
  const rawHeaders = request.headers;
  const rawQuery = request.query;
  const route = normalizeRoute(request);
  const method = request.method;
  const reqUrl = String(request.url ?? "");
  if (state.store.extra) {
    const extra = state.store.extra;
    extra.statusCode = statusCode;
    extra.getStatusCode = () => statusCode;
    extra.getMethod = () => method;
    extra.getUrl = () => reqUrl;
    extra.getRoute = () => route;
  }
  const currentActiveSpan = import_api.trace.getActiveSpan() ?? state.activeSpan;
  if (currentActiveSpan) {
    const enrichmentAttrs = {
      "http.route": route,
      "http.status_code": statusCode,
      "lynktrace.request_id": state.requestId,
      "lynktrace.latency_ms": latencyMs,
      "pulse.request_id": state.requestId,
      "pulse.latency_ms": latencyMs
    };
    if (state.tenantId) {
      enrichmentAttrs["lynktrace.tenant_id"] = state.tenantId;
      enrichmentAttrs["pulse.tenant_id"] = state.tenantId;
    }
    if (state.userId) {
      enrichmentAttrs["lynktrace.user_id"] = state.userId;
      enrichmentAttrs["pulse.user_id"] = state.userId;
    }
    if (state.sessionId) {
      enrichmentAttrs["lynktrace.session_id"] = state.sessionId;
      enrichmentAttrs["pulse.session_id"] = state.sessionId;
    }
    if (state.clientIp) enrichmentAttrs["http.client_ip"] = state.clientIp;
    if (state.userAgent) enrichmentAttrs["http.user_agent"] = state.userAgent;
    if (state.referer) enrichmentAttrs["http.referer"] = state.referer;
    if (responseSize !== void 0) enrichmentAttrs["http.response.body.size"] = responseSize;
    currentActiveSpan.setAttributes(enrichmentAttrs);
    if (statusCode >= 500) {
      currentActiveSpan.setStatus({ code: import_api.SpanStatusCode.ERROR });
    } else if (statusCode >= 100 && statusCode < 400) {
      currentActiveSpan.setStatus({ code: import_api.SpanStatusCode.OK });
    }
  }
  if (state.createdServerSpan && state.activeSpan) {
    try {
      state.activeSpan.end();
    } catch (endErr) {
      (0, import_logger.getLogger)().error("Failed to end Fastify server span", { error: endErr });
    }
  }
  if (import_load_shedder.loadShedder.shouldShedCompletedRequest(
    statusCode,
    () => currentActiveSpan?.spanContext().traceId || state.store.traceId || state.requestId
  )) return;
  setImmediate(() => {
    (0, import_context.withContext)(state.store, () => {
      try {
        const bodySnapshot = (0, import_request_capture_utils.captureBodySnapshot)(rawBody, state.captureBody);
        (0, import_captureRequest.captureRequest)({
          type: "request",
          requestId: state.requestId,
          method,
          url: route,
          statusCode,
          latency: latencyMs,
          timestamp: Date.now(),
          traceId: (0, import_context.getTraceId)() ?? state.store.traceId ?? state.activeSpan?.spanContext().traceId,
          spanId: (0, import_context.getSpanId)() ?? state.store.spanId ?? state.activeSpan?.spanContext().spanId,
          ...state.userId ? { userId: state.userId } : {},
          ...state.tenantId ? { tenantId: state.tenantId } : {},
          ...state.sessionId ? { sessionId: state.sessionId } : {},
          ...state.clientIp ? { clientIp: state.clientIp } : {},
          ...state.userAgent ? { userAgent: state.userAgent } : {},
          ...state.referer ? { referer: state.referer } : {},
          ...state.captureHeaders ? { headers: scrubHeadersSafe(rawHeaders) } : {},
          ...state.captureQuery && isRecord(rawQuery) ? { query: (0, import_request_capture_utils.scrubQuery)(rawQuery) } : {},
          ...bodySnapshot.body ? { body: bodySnapshot.body } : {},
          ...bodySnapshot.bodySize !== void 0 ? { bodySize: bodySnapshot.bodySize } : {},
          ...responseSize !== void 0 ? { responseSize } : {},
          route
        });
      } catch (err) {
        (0, import_logger.getLogger)().error("captureFastifyCompletion deferred capture failed", { error: err });
      }
    });
  });
}
function normalizeRoute(request) {
  return request.routeOptions?.url ?? request.routerPath ?? request.url.split("?")[0] ?? "/";
}
function extractUserId(request) {
  const value = request.user?.id ?? request.user?.userId;
  return typeof value === "string" || typeof value === "number" ? String(value) : void 0;
}
function scrubHeadersSafe(headers) {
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
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  lynktraceFastifyPlugin
});
