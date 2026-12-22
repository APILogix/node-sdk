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
var single_flight_exports = {};
__export(single_flight_exports, {
  SingleFlight: () => SingleFlight
});
module.exports = __toCommonJS(single_flight_exports);
class SingleFlight {
  inFlight = null;
  isInFlight() {
    return this.inFlight !== null;
  }
  getPromise() {
    return this.inFlight;
  }
  execute(fn) {
    if (this.inFlight) {
      return this.inFlight;
    }
    const promise = fn().finally(() => {
      if (this.inFlight === promise) {
        this.inFlight = null;
      }
    });
    this.inFlight = promise;
    return promise;
  }
  setPromise(promise) {
    this.inFlight = promise;
  }
  reset() {
    this.inFlight = null;
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  SingleFlight
});
