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
var captureLog_exports = {};
__export(captureLog_exports, {
  captureLog: () => captureLog
});
module.exports = __toCommonJS(captureLog_exports);
var import_logging_subsystem = require("../subsystems/logging-subsystem.js");
var import_entitlement_gate = require("../core/entitlement-gate.js");
var import_logger = require("../utils/logger.js");
function captureLog(level, message, ...args) {
  try {
    if (!import_entitlement_gate.EntitlementGate.isAllowed("logging")) return;
    const subsystem = import_logging_subsystem.LoggingSubsystem.getInstance();
    if (!subsystem) return;
    const normalizedLevel = level === "warn" ? "warning" : level === "log" ? "info" : level;
    subsystem.captureLog(normalizedLevel, message, args, "api");
  } catch (err) {
    (0, import_logger.getLogger)().warn("captureLog failed", { error: err });
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  captureLog
});
