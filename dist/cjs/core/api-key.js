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
var api_key_exports = {};
__export(api_key_exports, {
  validateApiKey: () => validateApiKey
});
module.exports = __toCommonJS(api_key_exports);
var import_errors = require("./errors.js");
function validateApiKey(apiKey) {
  if (typeof apiKey !== "string" || apiKey.trim().length === 0) {
    throw new import_errors.SDKError("apiKey is required", "INVALID_API_KEY");
  }
  if (/[\x00-\x1f\x7f]/.test(apiKey)) {
    throw new import_errors.SDKError("apiKey contains illegal control characters", "INVALID_API_KEY");
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  validateApiKey
});
