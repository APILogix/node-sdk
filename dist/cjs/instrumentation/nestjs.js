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
  createNestJSInstrumentation: () => createNestJSInstrumentation
});
module.exports = __toCommonJS(nestjs_exports);
var import_api = require("@opentelemetry/api");
var import_safe_wrapper = require("./safe-wrapper.js");
const NESTJS_GUARD = /* @__PURE__ */ Symbol.for("pulse-sdk.patch.nestjs");
function createNestJSInstrumentation(enabled) {
  if (!enabled) return null;
  const nest = (0, import_safe_wrapper.resolveModuleSafe)("@nestjs/core");
  if (!nest) return null;
  let active = true;
  return {
    enable: () => {
      active = true;
    },
    disable: () => {
      active = false;
    },
    teardown: () => {
      active = false;
    }
  };
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  createNestJSInstrumentation
});
