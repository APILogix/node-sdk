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
var console_debug_exports = {};
__export(console_debug_exports, {
  sdkConsoleDebug: () => sdkConsoleDebug
});
module.exports = __toCommonJS(console_debug_exports);
var import_sdk_console = require("./sdk-console.js");
let nextCheck = 0;
let enabled = false;
function sdkConsoleDebug(label, details) {
  const now = Date.now();
  if (now >= nextCheck || nextCheck - now > 250) {
    enabled = process.env["LYNKTRACE_SDK_CONSOLE_DEBUG"] === "true" || process.env["PULSE_SDK_CONSOLE_DEBUG"] === "true" || process.env["LYNKTRACE_TRANSPORT_CONSOLE"] === "true" || process.env["PULSE_TRANSPORT_CONSOLE"] === "true";
    nextCheck = now + 250;
  }
  if (!enabled) return;
  const safeDetails = publicDebugDetails(details);
  Object.defineProperty(safeDetails, import_sdk_console.SDK_CONSOLE_BYPASS, {
    value: true,
    enumerable: false
  });
  Object.defineProperty(safeDetails, import_sdk_console.SDK_CONSOLE_BYPASS_LEGACY, {
    value: true,
    enumerable: false
  });
  console.log(`[Telemetry] ${label}`, safeDetails);
}
function publicDebugDetails(details) {
  const eventCount = numberValue(details["eventCount"]);
  const payloadBytes = numberValue(details["payloadBytes"]);
  const statusCode = numberValue(details["statusCode"]);
  const latencyMs = numberValue(details["latencyMs"]);
  const route = stringValue(details["route"]);
  const eventType = stringValue(details["eventType"]);
  const ok = typeof details["ok"] === "boolean" ? details["ok"] : void 0;
  return {
    ...route ? { route } : {},
    ...eventType ? { eventType } : {},
    ...eventCount !== void 0 ? { eventCount } : {},
    ...payloadBytes !== void 0 ? { payloadBytes } : {},
    ...statusCode !== void 0 ? { statusCode } : {},
    ...latencyMs !== void 0 ? { latencyMs } : {},
    ...ok !== void 0 ? { ok } : {}
  };
}
function numberValue(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : void 0;
}
function stringValue(value) {
  return typeof value === "string" && value.length > 0 ? value : void 0;
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  sdkConsoleDebug
});
