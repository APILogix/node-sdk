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
var hash_exports = {};
__export(hash_exports, {
  hmacSha256: () => hmacSha256,
  sha1: () => sha1,
  sha256: () => sha256
});
module.exports = __toCommonJS(hash_exports);
var import_crypto = require("crypto");
function sha256(input) {
  return (0, import_crypto.createHash)("sha256").update(input).digest("hex");
}
function sha1(input) {
  return (0, import_crypto.createHash)("sha1").update(input).digest("hex");
}
function hmacSha256(key, data) {
  return (0, import_crypto.createHmac)("sha256", key).update(data).digest("hex");
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  hmacSha256,
  sha1,
  sha256
});
