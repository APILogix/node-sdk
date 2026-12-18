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
var handler_exports = {};
__export(handler_exports, {
  invocationFlushBudget: () => invocationFlushBudget,
  wrapHandler: () => wrapHandler
});
module.exports = __toCommonJS(handler_exports);
var import_lifecycle = require("../core/lifecycle.js");
var import_captureException = require("../capture/captureException.js");
var import_context = require("../core/context.js");
var import_uuid = require("../utils/uuid.js");
var import_logger = require("../utils/logger.js");
const DEFAULT_FLUSH_TIMEOUT_MS = 1500;
function wrapHandler(handler, options = {}) {
  const flushTimeoutMs = options.flushTimeoutMs ?? DEFAULT_FLUSH_TIMEOUT_MS;
  const captureErrors = options.captureErrors ?? true;
  const setCallbackWaits = options.callbackWaitsForEmptyEventLoop ?? true;
  return async (event, context, callback) => {
    let requestId;
    if (context && typeof context === "object") {
      const ctxObj = context;
      try {
        const id = ctxObj["awsRequestId"];
        if (typeof id === "string" && id) requestId = id.slice(0, 256);
      } catch {
      }
      if (setCallbackWaits) {
        try {
          ctxObj.callbackWaitsForEmptyEventLoop = false;
        } catch {
        }
      }
    }
    const store = (0, import_context.createContextStore)(requestId ?? (0, import_uuid.generateId)(), 100, {
      tags: { runtime: "serverless" }
    });
    return (0, import_context.withContext)(store, async () => {
      let hasError = false;
      let caughtError = null;
      let result;
      try {
        result = await executeHandler(handler, event, context, options.completionMode ?? (typeof callback === "function" ? "callback" : "auto"));
      } catch (error) {
        hasError = true;
        caughtError = error;
        if (captureErrors) {
          try {
            (0, import_captureException.captureException)(error instanceof Error ? error : new Error(String(error)));
          } catch (captureErr) {
            (0, import_logger.getLogger)().debug("Failed to capture serverless handler exception", { error: captureErr });
          }
        }
      }
      const budget = invocationFlushBudget(context, flushTimeoutMs);
      if (budget > 0) await flushSafely(budget);
      if (typeof callback === "function") {
        try {
          if (hasError) {
            ;
            callback(caughtError);
          } else {
            ;
            callback(null, result);
          }
        } catch {
        }
      }
      if (hasError) {
        throw caughtError;
      }
      return result;
    });
  };
}
function executeHandler(handler, event, context, completionMode = "auto") {
  if (completionMode === "callback" || completionMode === "auto" && handler.length >= 3) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const cb = (err, res) => {
        if (settled) return;
        settled = true;
        if (err) reject(err);
        else resolve(res);
      };
      try {
        const maybePromise = handler(event, context, cb);
        if (maybePromise && typeof maybePromise.then === "function") {
          ;
          maybePromise.then(
            (res) => {
              if (!settled) {
                settled = true;
                resolve(res);
              }
            },
            (err) => {
              if (!settled) {
                settled = true;
                reject(err);
              }
            }
          );
        }
      } catch (syncErr) {
        if (!settled) {
          settled = true;
          reject(syncErr);
        }
      }
    });
  }
  return Promise.resolve(handler(event, context));
}
function invocationFlushBudget(context, requested) {
  const limit = Number.isFinite(requested) ? Math.max(0, requested) : DEFAULT_FLUSH_TIMEOUT_MS;
  try {
    const ctx = context;
    const remaining = ctx?.getRemainingTimeInMillis?.();
    if (typeof remaining === "number" && Number.isFinite(remaining)) {
      return Math.max(0, Math.min(limit, Math.floor(remaining) - 100));
    }
  } catch {
  }
  return limit;
}
async function flushSafely(timeoutMs) {
  let timer;
  try {
    const timeoutPromise = new Promise((resolve) => {
      timer = setTimeout(resolve, timeoutMs);
      timer.unref?.();
    });
    await Promise.race([(0, import_lifecycle.flush)(timeoutMs), timeoutPromise]);
  } catch (error) {
    (0, import_logger.getLogger)().debug("Serverless flush timed out or failed", { error });
  } finally {
    if (timer) clearTimeout(timer);
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  invocationFlushBudget,
  wrapHandler
});
