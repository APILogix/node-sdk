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
var global_errors_exports = {};
__export(global_errors_exports, {
  CAPTURED_ERROR_MARKER: () => CAPTURED_ERROR_MARKER,
  isProcessCrashing: () => isProcessCrashing,
  resetGlobalErrorHandlers: () => resetGlobalErrorHandlers,
  setupGlobalErrorHandlers: () => setupGlobalErrorHandlers,
  writeCrashDumpSync: () => writeCrashDumpSync
});
module.exports = __toCommonJS(global_errors_exports);
var import_captureException = require("../capture/captureException.js");
var import_captureMessage = require("../capture/captureMessage.js");
var import_errors = require("../core/errors.js");
var import_logger = require("../utils/logger.js");
var import_internal_defaults = require("../constants/internal-defaults.js");
var import_lifecycle = require("../core/lifecycle.js");
var import_http_lifecycle_guard = require("./http-lifecycle-guard.js");
var import_security_scrubber = require("../processors/security-scrubber.js");
var import_severity = require("../types/severity.js");
var import_context = require("../core/context.js");
var import_client = require("../core/client.js");
var import_observe_async_result = require("../utils/observe-async-result.js");
var import_config_manager = require("../core/config-manager.js");
var import_node_fs = __toESM(require("node:fs"), 1);
var import_node_path = __toESM(require("node:path"), 1);
var import_node_os = __toESM(require("node:os"), 1);
var import_persistent_storage = require("../storage/persistent-storage.js");
var import_transport_router = require("../transport/transport-router.js");
var import_queue = require("../transport/queue.js");
let registered = false;
let isCrashing = false;
const CAPTURED_ERROR_MARKER = /* @__PURE__ */ Symbol.for("lynktrace.captured_error");
const rethrownRejections = /* @__PURE__ */ new WeakSet();
function isProcessCrashing() {
  return isCrashing;
}
let uncaughtHandler = null;
let rejectionHandler = null;
function getErrorsConfig() {
  const remoteErrors = import_config_manager.ConfigManager.getCurrent()?.getConfig()?.errors;
  if (remoteErrors) {
    return {
      captureUnhandledRejections: remoteErrors.captureUnhandledRejections ?? import_internal_defaults.ERROR_DEFAULTS.captureUnhandledRejections,
      captureUncaughtExceptions: remoteErrors.captureUncaughtExceptions ?? import_internal_defaults.ERROR_DEFAULTS.captureUncaughtExceptions,
      captureConsoleErrors: remoteErrors.captureConsoleErrors ?? import_internal_defaults.ERROR_DEFAULTS.captureConsoleErrors,
      stackTraceLimit: remoteErrors.stackTraceLimit ?? import_internal_defaults.ERROR_DEFAULTS.stackTraceLimit,
      attachSourceContext: remoteErrors.attachSourceContext ?? import_internal_defaults.ERROR_DEFAULTS.attachSourceContext,
      grouping: remoteErrors.grouping ?? import_internal_defaults.ERROR_DEFAULTS.grouping
    };
  }
  return import_internal_defaults.ERROR_DEFAULTS;
}
function setupGlobalErrorHandlers() {
  if (registered) return;
  registered = true;
  const errorsConfig = getErrorsConfig();
  const logger = (0, import_logger.getLogger)();
  if (errorsConfig.captureUncaughtExceptions !== false) {
    uncaughtHandler = (err) => {
      if (isCrashing) {
        try {
          process.stderr.write(`[Telemetry] Secondary uncaught exception during crash flush: ${err?.stack || err?.message || err}
`);
        } catch {
        }
        return;
      }
      isCrashing = true;
      if ((0, import_http_lifecycle_guard.isOtelInstrumentationError)(err)) {
        isCrashing = false;
        logger.debug("OTel instrumentation lifecycle error (non-fatal, suppressed)", {
          error: err.message,
          hint: "Socket destroyed before HTTP response \u2014 known OTel race condition"
        });
        return;
      }
      if (!(err && typeof err === "object" && rethrownRejections.has(err))) {
        try {
          const store = (0, import_context.createContextStore)("uncaught", 10, {
            extra: { mechanism: "uncaughtException", handled: false }
          });
          (0, import_context.withContext)(store, () => {
            (0, import_captureException.captureException)(err, "fatal");
          });
        } catch (captureErr) {
          try {
            process.stderr.write(`[Telemetry] Failed to capture uncaught exception: ${captureErr}
`);
          } catch {
          }
        }
      }
      try {
        writeCrashDumpSync(err);
      } catch {
      }
      logger.error("Uncaught exception detected \u2014 flushing telemetry before process termination", {
        error: err instanceof Error ? err.message : String(err),
        stack: err instanceof Error ? err.stack : void 0
      });
      const clientOptions = import_client.client.options;
      const hasHostHandler = process.listenerCount("uncaughtException") > 1;
      const shouldExit = clientOptions?.exitOnUncaughtException === true || clientOptions?.exitOnUncaughtException !== false && !hasHostHandler;
      if (shouldExit && (!process.exitCode || process.exitCode === 0)) {
        process.exitCode = 1;
      }
      const crashTimeoutMs = clientOptions?.crashTimeoutMs ?? 2e3;
      const onFatalError = clientOptions?.onFatalError;
      const targetExitCode = process.exitCode || 1;
      let fallbackTimer;
      if (shouldExit) {
        fallbackTimer = setTimeout(() => {
          try {
            process.stderr.write("[Telemetry] Crash flush timeout reached \u2014 forcing process termination\n");
          } catch {
          }
          if (typeof onFatalError === "function") {
            try {
              (0, import_observe_async_result.observeAsyncResult)(onFatalError(err), "onFatalError hook failed");
            } catch {
            }
          }
          process.exit(targetExitCode);
        }, crashTimeoutMs + 500);
        fallbackTimer.unref?.();
      }
      void (async () => {
        try {
          await (0, import_lifecycle.emergencyFlush)(crashTimeoutMs);
        } catch (flushErr) {
          try {
            process.stderr.write(`[Telemetry] Error during crash flush: ${flushErr}
`);
          } catch {
          }
        } finally {
          if (fallbackTimer) {
            clearTimeout(fallbackTimer);
            fallbackTimer = void 0;
          }
          if (typeof onFatalError === "function") {
            try {
              (0, import_observe_async_result.observeAsyncResult)(onFatalError(err), "onFatalError hook failed");
            } catch {
            }
          }
          if (shouldExit) {
            await new Promise((r) => setTimeout(r, 200));
            process.exit(targetExitCode);
          } else {
            isCrashing = false;
          }
        }
      })();
    };
    process.on("uncaughtException", uncaughtHandler);
    logger.debug("Registered uncaughtException handler");
  }
  if (errorsConfig.captureUnhandledRejections !== false) {
    rejectionHandler = (reason) => {
      const err = (0, import_errors.toError)(reason);
      try {
        const store = (0, import_context.createContextStore)("unhandled", 10, {
          extra: { mechanism: "unhandledRejection", handled: false }
        });
        (0, import_context.withContext)(store, () => {
          (0, import_captureException.captureException)(err, "error");
        });
      } catch {
      }
      if (process.listenerCount("unhandledRejection") <= 1) {
        const mode = getUnhandledRejectionMode();
        if (mode === "throw" || mode === "strict") {
          rethrownRejections.add(err);
          setImmediate(() => {
            throw err;
          });
        } else if (mode === "warn-with-error-code") {
          process.exitCode = 1;
        }
      }
    };
    process.on("unhandledRejection", rejectionHandler);
    logger.debug("Registered unhandledRejection handler");
  }
  if (errorsConfig.captureConsoleErrors) {
    wrapConsoleError();
    logger.debug("console.error wrapped for error capture");
  }
}
const CONSOLE_ERROR_MARKER = /* @__PURE__ */ Symbol.for("lynktrace.global-errors.console-error-wrapper");
const CONSOLE_ERROR_MARKER_LEGACY = /* @__PURE__ */ Symbol.for("pulse-sdk.global-errors.console-error-wrapper");
const PROCESS_WARNING_PATTERN = /^(?:\(node:\d+\)\s+)?(?:\[[A-Z0-9_-]+\]\s+)?(?:SECURITY\s+)?(?:Warning|DeprecationWarning|ExperimentalWarning):/i;
function isProcessWarning(error, message) {
  if (error && (error.name === "Warning" || error.name === "DeprecationWarning" || error.name === "ExperimentalWarning")) {
    return true;
  }
  if (message && PROCESS_WARNING_PATTERN.test(message.trim())) {
    return true;
  }
  return false;
}
function getUnhandledRejectionMode() {
  const parse = (args) => {
    let selected;
    for (let i = 0; i < args.length; i++) {
      const arg = args[i] ?? "";
      const value = arg.startsWith("--unhandled-rejections=") ? arg.slice("--unhandled-rejections=".length) : arg === "--unhandled-rejections" ? args[i + 1] : void 0;
      if (value === "strict" || value === "throw" || value === "warn" || value === "warn-with-error-code" || value === "none") {
        selected = value;
      }
    }
    return selected;
  };
  const cliMode = parse(process.execArgv);
  if (cliMode) return cliMode;
  const nodeOptions = process.env["NODE_OPTIONS"] ?? "";
  const envArgs = nodeOptions.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g)?.map((value) => value.replace(/^['"]|['"]$/g, "")) ?? [];
  return parse(envArgs) ?? "throw";
}
const consoleErrorWrappers = /* @__PURE__ */ new WeakMap();
let activeConsoleErrorWrapper = null;
function wrapConsoleError() {
  if (activeConsoleErrorWrapper) return;
  const current = console.error;
  const existing = consoleErrorWrappers.get(current);
  if (existing) {
    existing.active = true;
    activeConsoleErrorWrapper = current;
    return;
  }
  const state = {
    target: current,
    active: true
  };
  const wrapped = function(...args) {
    if (!state.active || consoleErrorReentry) {
      return state.target.apply(this ?? console, args);
    }
    consoleErrorReentry = true;
    let result;
    try {
      result = state.target.apply(this ?? console, args);
      const store = (0, import_context.getRequestContext)();
      const scrubber = import_security_scrubber.SecurityScrubber.getInstance();
      const scrubbedArgs = scrubber ? args.map((a) => a instanceof Error ? a : scrubber.scrubValue(a)) : args.map((a) => a instanceof Error ? a : "[Redacted]");
      const error = scrubbedArgs.find((a) => a instanceof Error);
      if (error && error[CAPTURED_ERROR_MARKER]) {
        return result;
      }
      const captured = store?.extra && store.extra.expressCapturedStack;
      if (!error && typeof captured === "string" && args.length === 1 && args[0] === captured) {
        return result;
      }
      const message = scrubbedArgs.map((a) => {
        if (a instanceof Error) return a.message;
        if (typeof a === "string") return a;
        try {
          return JSON.stringify(a);
        } catch {
          return String(a);
        }
      }).join(" ");
      if (isProcessWarning(error, message)) {
        (0, import_captureMessage.captureMessage)(message, import_severity.Severity.Warning, {
          mechanism: "console.error.warning",
          warning: true
        });
        return result;
      }
      (0, import_captureException.captureException)(error ?? new Error(message), { severity: "error", mechanism: "console.error", handled: true });
    } catch {
    } finally {
      consoleErrorReentry = false;
    }
    return result;
  };
  wrapped[CONSOLE_ERROR_MARKER] = true;
  wrapped[CONSOLE_ERROR_MARKER_LEGACY] = true;
  consoleErrorWrappers.set(wrapped, state);
  activeConsoleErrorWrapper = wrapped;
  console.error = wrapped;
}
function unwrapConsoleError() {
  const wrapper = activeConsoleErrorWrapper;
  if (!wrapper) return;
  activeConsoleErrorWrapper = null;
  const state = consoleErrorWrappers.get(wrapper);
  if (!state) return;
  state.active = false;
  if (console.error === wrapper) {
    console.error = state.target;
    consoleErrorWrappers.delete(wrapper);
  }
}
let consoleErrorReentry = false;
function resetGlobalErrorHandlers() {
  isCrashing = false;
  if (uncaughtHandler) {
    process.removeListener("uncaughtException", uncaughtHandler);
    uncaughtHandler = null;
  }
  if (rejectionHandler) {
    process.removeListener("unhandledRejection", rejectionHandler);
    rejectionHandler = null;
  }
  unwrapConsoleError();
  registered = false;
}
function writeCrashDumpSync(err) {
  try {
    const rawErrorObj = err instanceof Error ? {
      name: err.name,
      message: err.message,
      stack: err.stack
    } : err && typeof err === "object" ? { ...err } : { message: String(err) };
    const scrubber = import_security_scrubber.SecurityScrubber.getInstance();
    const errorObj = scrubber ? scrubber.scrubValue(rawErrorObj) : rawErrorObj;
    const crashData = {
      timestamp: (/* @__PURE__ */ new Date()).toISOString(),
      pid: process.pid,
      type: "uncaughtException",
      error: errorObj
    };
    if (import_persistent_storage.persistentStorage.isInitialized) {
      try {
        const router = import_transport_router.TransportRouter.getInstance();
        const residual = router ? router.drainAllForExit() : [];
        const legacy = import_queue.eventQueue.drainAll();
        import_persistent_storage.persistentStorage.flushSync([...residual, ...legacy]);
      } catch {
      }
    }
    const targetDir = import_persistent_storage.persistentStorage.isInitialized && import_persistent_storage.persistentStorage.directory ? import_persistent_storage.persistentStorage.directory : import_node_os.default.tmpdir();
    const crashFileName = `lynktrace-crash-${process.pid}.json`;
    const crashFilePath = import_node_path.default.join(targetDir, crashFileName);
    try {
      import_node_fs.default.writeFileSync(crashFilePath, JSON.stringify(crashData, null, 2), { encoding: "utf8", mode: 384 });
    } catch {
      const fallbackPath = import_node_path.default.join(import_node_os.default.tmpdir(), crashFileName);
      import_node_fs.default.writeFileSync(fallbackPath, JSON.stringify(crashData, null, 2), { encoding: "utf8", mode: 384 });
      return fallbackPath;
    }
    try {
      process.stderr.write(`[Telemetry] Synchronous crash dump written to ${crashFilePath}
`);
    } catch {
    }
    return crashFilePath;
  } catch {
    return null;
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  CAPTURED_ERROR_MARKER,
  isProcessCrashing,
  resetGlobalErrorHandlers,
  setupGlobalErrorHandlers,
  writeCrashDumpSync
});
