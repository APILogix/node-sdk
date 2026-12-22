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
var error_classifier_exports = {};
__export(error_classifier_exports, {
  classifyError: () => classifyError
});
module.exports = __toCommonJS(error_classifier_exports);
function classifyError(handled, mechanism, severity) {
  const isUnhandled = handled === false;
  const normalizedSeverity = typeof severity === "string" ? severity.trim().toLowerCase() : "";
  const isFatal = normalizedSeverity === "fatal" || normalizedSeverity === "critical" || normalizedSeverity === "panic";
  const isCrash = mechanism === "uncaughtException";
  return {
    unhandled: isUnhandled,
    fatal: isFatal,
    crash: isCrash
  };
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  classifyError
});
