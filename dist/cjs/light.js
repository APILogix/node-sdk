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
var light_exports = {};
__export(light_exports, {
  addBreadcrumb: () => import_context.addBreadcrumb,
  addUpDownCounter: () => import_captureMetric.addUpDownCounter,
  captureException: () => import_captureException.captureException,
  captureLog: () => import_captureLog.captureLog,
  captureMessage: () => import_captureMessage.captureMessage,
  captureMetric: () => import_captureMetric.captureMetric,
  createContextStore: () => import_context.createContextStore,
  flush: () => import_lifecycle.flush,
  getRequestContext: () => import_context.getRequestContext,
  incrementCounter: () => import_captureMetric.incrementCounter,
  init: () => init,
  recordHistogram: () => import_captureMetric.recordHistogram,
  setGauge: () => import_captureMetric.setGauge,
  shutdown: () => import_lifecycle.shutdown,
  withContext: () => import_context.withContext
});
module.exports = __toCommonJS(light_exports);
var import_init = require("./core/init.js");
var import_captureException = require("./capture/captureException.js");
var import_captureMessage = require("./capture/captureMessage.js");
var import_captureLog = require("./capture/captureLog.js");
var import_captureMetric = require("./capture/captureMetric.js");
var import_context = require("./core/context.js");
var import_lifecycle = require("./core/lifecycle.js");
function init(options) {
  const supplied = typeof options === "string" ? { apiKey: options } : options;
  return (0, import_init.init)({ offlineQueue: false, ...supplied, mode: "light" });
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  addBreadcrumb,
  addUpDownCounter,
  captureException,
  captureLog,
  captureMessage,
  captureMetric,
  createContextStore,
  flush,
  getRequestContext,
  incrementCounter,
  init,
  recordHistogram,
  setGauge,
  shutdown,
  withContext
});
