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
var sdk_console_exports = {};
__export(sdk_console_exports, {
  SDK_CONSOLE_BYPASS: () => SDK_CONSOLE_BYPASS,
  SDK_CONSOLE_BYPASS_LEGACY: () => SDK_CONSOLE_BYPASS_LEGACY,
  isSdkConsoleBypass: () => isSdkConsoleBypass,
  sdkConsoleLog: () => sdkConsoleLog
});
module.exports = __toCommonJS(sdk_console_exports);
const SDK_CONSOLE_BYPASS = /* @__PURE__ */ Symbol.for("lynktrace.console-bypass");
const SDK_CONSOLE_BYPASS_LEGACY = /* @__PURE__ */ Symbol.for("pulse-sdk.console-bypass");
function isSdkConsoleBypass(value) {
  return Boolean(
    value && typeof value === "object" && (value[SDK_CONSOLE_BYPASS] || value[SDK_CONSOLE_BYPASS_LEGACY])
  );
}
function sdkConsoleLog(message, details) {
  if (process.env["LYNKTRACE_SDK_CONSOLE_DEBUG"] !== "true" && process.env["PULSE_SDK_CONSOLE_DEBUG"] !== "true" && process.env["LYNKTRACE_TRANSPORT_CONSOLE"] !== "true" && process.env["PULSE_TRANSPORT_CONSOLE"] !== "true") return;
  const safeDetails = { ...details };
  Object.defineProperty(safeDetails, SDK_CONSOLE_BYPASS, {
    value: true,
    enumerable: false
  });
  Object.defineProperty(safeDetails, SDK_CONSOLE_BYPASS_LEGACY, {
    value: true,
    enumerable: false
  });
  console.log(message, safeDetails);
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  SDK_CONSOLE_BYPASS,
  SDK_CONSOLE_BYPASS_LEGACY,
  isSdkConsoleBypass,
  sdkConsoleLog
});
