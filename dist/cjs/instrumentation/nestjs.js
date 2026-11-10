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
var nestjs_exports = {};
__export(nestjs_exports, {
  NestInstrumentation: () => import_instrumentation_nestjs_core.NestInstrumentation,
  OTelNestInstrumentation: () => import_instrumentation_nestjs_core.NestInstrumentation,
  createNestJSInstrumentation: () => createNestJSInstrumentation
});
module.exports = __toCommonJS(nestjs_exports);
var import_instrumentation_nestjs_core = require("@opentelemetry/instrumentation-nestjs-core");
function createNestJSInstrumentation(enabled) {
  if (!enabled) return null;
  try {
    return new import_instrumentation_nestjs_core.NestInstrumentation();
  } catch {
    return null;
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  NestInstrumentation,
  OTelNestInstrumentation,
  createNestJSInstrumentation
});
