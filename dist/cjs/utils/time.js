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
var time_exports = {};
__export(time_exports, {
  computeDurationMs: () => computeDurationMs,
  durationMs: () => durationMs,
  epochMs: () => epochMs,
  getEpochMs: () => getEpochMs,
  getHrtimeNs: () => getHrtimeNs,
  getIsoNow: () => getIsoNow,
  hrtimeNs: () => hrtimeNs,
  isoNow: () => isoNow,
  sleep: () => sleep
});
module.exports = __toCommonJS(time_exports);
function getHrtimeNs() {
  return process.hrtime.bigint();
}
const hrtimeNs = getHrtimeNs;
function getEpochMs() {
  return Date.now();
}
const epochMs = getEpochMs;
function getIsoNow() {
  return (/* @__PURE__ */ new Date()).toISOString();
}
const isoNow = getIsoNow;
function computeDurationMs(startNs) {
  const deltaNs = process.hrtime.bigint() - startNs;
  return Number(deltaNs / 1000000n);
}
const durationMs = computeDurationMs;
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  computeDurationMs,
  durationMs,
  epochMs,
  getEpochMs,
  getHrtimeNs,
  getIsoNow,
  hrtimeNs,
  isoNow,
  sleep
});
