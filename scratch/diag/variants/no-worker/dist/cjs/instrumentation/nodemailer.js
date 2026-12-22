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
var nodemailer_exports = {};
__export(nodemailer_exports, {
  LynkTraceNodemailerInstrumentation: () => NodemailerInstrumentation,
  NodemailerInstrumentation: () => NodemailerInstrumentation,
  createNodemailerInstrumentation: () => createNodemailerInstrumentation,
  default: () => nodemailer_default
});
module.exports = __toCommonJS(nodemailer_exports);
var import_instrumentation = require("@opentelemetry/instrumentation");
var import_api = require("@opentelemetry/api");
var import_logger = require("../utils/logger.js");
const MODULE_NAME = "nodemailer";
const INSTRUMENTATION_NAME = "@lynktrace/instrumentation-nodemailer";
const INSTRUMENTATION_VERSION = "1.0.0";
class NodemailerInstrumentation extends import_instrumentation.InstrumentationBase {
  _captureConfig;
  _isPatched = false;
  _originalSendMail = null;
  _originalCreateTransport = null;
  constructor(config = { enabled: true }, captureConfig) {
    super(INSTRUMENTATION_NAME, INSTRUMENTATION_VERSION, config);
    this._captureConfig = captureConfig;
  }
  init() {
    return [
      new import_instrumentation.InstrumentationNodeModuleDefinition(
        MODULE_NAME,
        [">=4.0.0 <7"],
        (moduleExports) => {
          this._patchNodemailer(moduleExports);
          return moduleExports;
        },
        (moduleExports) => {
          this._unpatchNodemailer(moduleExports);
        }
      )
    ];
  }
  updateCaptureConfig(captureConfig) {
    this._captureConfig = captureConfig;
  }
  _extractRecipientDomain(to) {
    try {
      if (!to) return "unknown";
      const first = Array.isArray(to) ? to[0] : to;
      const recipientStr = typeof first === "object" && first !== null && "address" in first ? String(first.address ?? "") : String(first ?? "");
      const atIndex = recipientStr.lastIndexOf("@");
      if (atIndex === -1) return "unknown";
      const domain = recipientStr.slice(atIndex + 1).replace(/[>\s].*$/, "").trim();
      return /^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(domain) ? domain : "unknown";
    } catch {
      return "unknown";
    }
  }
  _patchNodemailer(moduleExports) {
    if (!moduleExports || this._isPatched) return false;
    const self = this;
    const logger = (0, import_logger.getLogger)();
    if (typeof moduleExports.createTransport === "function" && !this._originalCreateTransport) {
      this._originalCreateTransport = moduleExports.createTransport;
      const origCreateTransport = this._originalCreateTransport;
      moduleExports.createTransport = function lynktracePatchedCreateTransport(...args) {
        const transporter = origCreateTransport.apply(this, args);
        if (transporter && typeof transporter.sendMail === "function") {
          self._patchTransporter(transporter);
        }
        return transporter;
      };
    }
    this._isPatched = true;
    logger.debug("Nodemailer auto-instrumentation attached");
    return true;
  }
  _patchTransporter(transporter) {
    if (transporter._lynktracePatched || transporter._pulsePatched) return;
    transporter._lynktracePatched = true;
    transporter._pulsePatched = true;
    const self = this;
    const origSendMail = transporter.sendMail;
    transporter.sendMail = function lynktracePatchedSendMail(...args) {
      if (!self.isEnabled()) {
        return origSendMail.apply(this, args);
      }
      const [mailOptions, callback] = args;
      const tracer = self.tracer;
      const domain = self._extractRecipientDomain(mailOptions?.to);
      const spanName = `email.send ${domain}`;
      const hasAttachments = Boolean(
        mailOptions?.attachments && Array.isArray(mailOptions.attachments) && mailOptions.attachments.length > 0
      );
      const attributes = {
        "email.system": "nodemailer",
        "email.operation": "sendMail",
        "email.recipient.domain": domain,
        "email.has_attachments": hasAttachments
      };
      if (mailOptions?.subject && (self._captureConfig?.body ?? false)) {
        attributes["email.subject"] = String(mailOptions.subject);
      }
      return tracer.startActiveSpan(
        spanName,
        {
          kind: import_api.SpanKind.CLIENT,
          attributes
        },
        (span) => {
          let ended = false;
          const endOk = (info) => {
            if (ended) return;
            ended = true;
            if (info?.messageId) {
              span.setAttribute("email.message_id", String(info.messageId));
            }
            span.end();
          };
          const endWithError = (err) => {
            if (ended) return;
            ended = true;
            span.recordException(err);
            span.setStatus({ code: import_api.SpanStatusCode.ERROR, message: err?.message || String(err) });
            span.end();
          };
          if (typeof callback === "function") {
            const wrappedCallback = (err, info) => {
              if (err) endWithError(err);
              else endOk(info);
              return callback(err, info);
            };
            return origSendMail.call(this, mailOptions, wrappedCallback);
          }
          try {
            const result = origSendMail.call(this, mailOptions);
            if (result && typeof result.then === "function") {
              return result.then(
                (info) => {
                  endOk(info);
                  return info;
                },
                (err) => {
                  endWithError(err);
                  throw err;
                }
              );
            }
            endOk();
            return result;
          } catch (err) {
            endWithError(err);
            throw err;
          }
        }
      );
    };
  }
  _unpatchNodemailer(moduleExports) {
    if (this._originalCreateTransport && moduleExports) {
      moduleExports.createTransport = this._originalCreateTransport;
      this._originalCreateTransport = null;
    }
    this._isPatched = false;
  }
}
function createNodemailerInstrumentation(enabled = true, options, captureConfig) {
  if (!enabled) return null;
  return new NodemailerInstrumentation({ enabled: true, ...options }, captureConfig);
}
var nodemailer_default = createNodemailerInstrumentation;
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  LynkTraceNodemailerInstrumentation,
  NodemailerInstrumentation,
  createNodemailerInstrumentation
});
