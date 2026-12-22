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
var severity_exports = {};
__export(severity_exports, {
  Severity: () => Severity,
  doesSeverityMeetThreshold: () => doesSeverityMeetThreshold,
  isSeverityGte: () => isSeverityGte,
  severityFromString: () => severityFromString
});
module.exports = __toCommonJS(severity_exports);
const Severity = {
  Debug: "debug",
  Info: "info",
  Warning: "warning",
  Error: "error",
  Fatal: "fatal"
};
const SEVERITY_ORDER = [
  Severity.Debug,
  Severity.Info,
  Severity.Warning,
  Severity.Error,
  Severity.Fatal
];
const SEVERITY_WEIGHT = new Map(
  SEVERITY_ORDER.map((level, index) => [level, index])
);
function severityFromString(value, fallback = Severity.Info) {
  if (!value || typeof value !== "string") return fallback;
  const normalized = value.trim().toLowerCase();
  switch (normalized) {
    case "debug":
    case "trace":
      return Severity.Debug;
    case "info":
    case "log":
    case "information":
      return Severity.Info;
    case "warn":
    case "warning":
      return Severity.Warning;
    case "error":
    case "err":
    case "exception":
      return Severity.Error;
    case "fatal":
    case "critical":
    case "panic":
      return Severity.Fatal;
    default:
      return fallback;
  }
}
function isSeverityGte(a, b) {
  return (SEVERITY_WEIGHT.get(a) ?? 0) >= (SEVERITY_WEIGHT.get(b) ?? 0);
}
function doesSeverityMeetThreshold(severity, threshold) {
  return isSeverityGte(severity, threshold);
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  Severity,
  doesSeverityMeetThreshold,
  isSeverityGte,
  severityFromString
});
