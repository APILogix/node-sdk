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
var captureException_exports = {};
__export(captureException_exports, {
  captureException: () => captureException
});
module.exports = __toCommonJS(captureException_exports);
var import_errors = require("../core/errors.js");
var import_logger = require("../utils/logger.js");
var import_stack_parser = require("../processors/stack-parser.js");
var import_fingerprint = require("../processors/fingerprint.js");
var import_context = require("../core/context.js");
var import_captureEvent = require("./captureEvent.js");
var import_severity = require("../types/severity.js");
var import_time = require("../utils/time.js");
var import_killswitch_engine = require("../core/killswitch-engine.js");
var import_internal_defaults = require("../constants/internal-defaults.js");
var import_api = require("@opentelemetry/api");
var import_security_scrubber = require("../processors/security-scrubber.js");
var import_error_classifier = require("../core/error-classifier.js");
var import_sampling_engine = require("../core/sampling-engine.js");
var import_client = require("../core/client.js");
function captureException(error, severity) {
  const logger = (0, import_logger.getLogger)();
  try {
    const killswitch = import_killswitch_engine.KillswitchEngine.getInstance();
    if (killswitch?.isKilled("disableErrors")) {
      return;
    }
    const normalized = (0, import_errors.toError)(error);
    let severityInput = severity;
    let mechanismOverride = void 0;
    let handledOverride = void 0;
    if (typeof severity === "object" && severity !== null) {
      if ("severity" in severity) {
        severityInput = severity.severity;
      }
      if ("mechanism" in severity && typeof severity.mechanism === "string") {
        mechanismOverride = severity.mechanism;
      }
      if ("handled" in severity && typeof severity.handled === "boolean") {
        handledOverride = severity.handled;
      }
    }
    const resolvedSeverity = severityInput ? (0, import_severity.severityFromString)(severityInput, import_severity.Severity.Error) : import_severity.Severity.Error;
    let statusCode = void 0;
    let method = void 0;
    let route = void 0;
    let url = void 0;
    let mechanism = mechanismOverride ?? "manual";
    let handled = handledOverride ?? true;
    const ctx = (0, import_context.getRequestContext)();
    const errRecord = normalized;
    if (typeof errRecord["statusCode"] === "number" && Number.isFinite(errRecord["statusCode"])) {
      statusCode = errRecord["statusCode"];
    } else if (typeof errRecord["status"] === "number" && Number.isFinite(errRecord["status"])) {
      statusCode = errRecord["status"];
    }
    if (ctx?.extra) {
      if (statusCode === void 0) {
        if (typeof ctx.extra.getStatusCode === "function") {
          try {
            const resStatus = ctx.extra.getStatusCode();
            if (typeof resStatus === "number" && resStatus >= 400) {
              statusCode = resStatus;
            }
          } catch {
          }
        } else if (typeof ctx.extra["statusCode"] === "number") {
          statusCode = ctx.extra["statusCode"];
        }
      }
      if (typeof ctx.extra.getMethod === "function") {
        try {
          method = ctx.extra.getMethod();
        } catch {
        }
      }
      if (typeof ctx.extra.getRoute === "function") {
        try {
          route = ctx.extra.getRoute();
        } catch {
        }
      }
      if (typeof ctx.extra.getUrl === "function") {
        try {
          url = ctx.extra.getUrl();
        } catch {
        }
      }
      if (mechanismOverride === void 0 && typeof ctx.extra.mechanism === "string" && ctx.extra.mechanism) {
        mechanism = ctx.extra.mechanism;
      }
      if (handledOverride === void 0 && typeof ctx.extra.handled === "boolean") {
        handled = ctx.extra.handled;
      }
    }
    const activeSpan = import_api.trace.getActiveSpan();
    if (activeSpan) {
      try {
        activeSpan.recordException(normalized);
        if (handled === false) {
          activeSpan.setStatus({ code: import_api.SpanStatusCode.ERROR, message: normalized.message });
        }
      } catch {
      }
    }
    const classification = (0, import_error_classifier.classifyError)(handled, mechanism, resolvedSeverity);
    if (import_client.client.initialized && resolvedSeverity !== import_severity.Severity.Fatal && mechanism !== "uncaughtException" && import_sampling_engine.SamplingEngine.getInstance()?.shouldSampleError("").rate === 0) return;
    const stackFrames = (0, import_stack_parser.parseStack)(void 0, normalized);
    let normalizedFrames = stackFrames;
    try {
      if (import_internal_defaults.ERROR_DEFAULTS.grouping.enabled && import_internal_defaults.ERROR_DEFAULTS.grouping.normalizePaths) {
        normalizedFrames = stackFrames.map((frame) => {
          if (frame.filename) {
            const normalized2 = frame.filename.replace(/^.*?[/\\](src|lib|dist|app)[/\\]/, "$1/");
            return { ...frame, filename: normalized2 };
          }
          return frame;
        });
      }
    } catch {
    }
    const fingerprint = (0, import_fingerprint.generateFingerprint)(normalized, normalizedFrames);
    const scrubber = import_security_scrubber.SecurityScrubber.getInstance();
    const safeMessage = scrubber ? scrubber.scrubValue(normalized.message) : normalized.message;
    const rawBreadcrumbs = ctx?.breadcrumbs.toArray() ?? [];
    const breadcrumbs = rawBreadcrumbs.length > 0 ? scrubber ? rawBreadcrumbs.map((b) => scrubBreadcrumb(b, scrubber)) : rawBreadcrumbs : void 0;
    const event = {
      type: "error",
      message: safeMessage,
      name: normalized.name,
      stack: stackFrames,
      // Keep original stack for display
      fingerprint,
      severity: resolvedSeverity,
      timestamp: (0, import_time.epochMs)(),
      context: normalized.cause ? { causeChain: (0, import_errors.extractErrorCauseChain)(normalized) } : {},
      mechanism,
      handled,
      classification,
      breadcrumbs,
      requestId: ctx?.requestId,
      traceId: (0, import_context.getTraceId)(),
      spanId: (0, import_context.getSpanId)(),
      ...statusCode !== void 0 ? { statusCode } : {},
      ...method !== void 0 ? { method } : {},
      ...route !== void 0 ? { route } : {},
      ...url !== void 0 ? { url } : {}
    };
    (0, import_captureEvent.captureEvent)(event);
  } catch (err) {
    logger.error("captureException failed", { error: err });
  }
}
function scrubBreadcrumb(breadcrumb, scrubber) {
  const safeMessage = breadcrumb.message !== void 0 ? scrubber.scrubValue(breadcrumb.message) : void 0;
  const safeData = breadcrumb.data !== void 0 ? scrubber.scrubValue(breadcrumb.data) : void 0;
  return {
    ...breadcrumb,
    message: safeMessage,
    data: safeData
  };
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  captureException
});
