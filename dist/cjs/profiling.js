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
var profiling_exports = {};
__export(profiling_exports, {
  ProfilingSubsystem: () => import_profiling_subsystem.ProfilingSubsystem,
  startHeapProfile: () => import_captureProfile.startHeapProfile,
  startProfile: () => import_captureProfile.startProfile,
  stopHeapProfile: () => import_captureProfile.stopHeapProfile,
  stopProfile: () => import_captureProfile.stopProfile
});
module.exports = __toCommonJS(profiling_exports);
var import_profiling_subsystem = require("./subsystems/profiling-subsystem.js");
var import_captureProfile = require("./capture/captureProfile.js");
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  ProfilingSubsystem,
  startHeapProfile,
  startProfile,
  stopHeapProfile,
  stopProfile
});
