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
var __reExport = (target, mod, secondTarget) => (__copyProps(target, mod, "default"), secondTarget && __copyProps(secondTarget, mod, "default"));
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);
var analysis_exports = {};
__export(analysis_exports, {
  ANALYSIS_MODULE_VERSION: () => ANALYSIS_MODULE_VERSION
});
module.exports = __toCommonJS(analysis_exports);
__reExport(analysis_exports, require("./types.js"), module.exports);
__reExport(analysis_exports, require("./coordinator/index.js"), module.exports);
__reExport(analysis_exports, require("./static/index.js"), module.exports);
__reExport(analysis_exports, require("./runtime/index.js"), module.exports);
__reExport(analysis_exports, require("./reports/index.js"), module.exports);
const ANALYSIS_MODULE_VERSION = "1.0.0";
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  ANALYSIS_MODULE_VERSION,
  ...require("./types.js"),
  ...require("./coordinator/index.js"),
  ...require("./static/index.js"),
  ...require("./runtime/index.js"),
  ...require("./reports/index.js")
});
