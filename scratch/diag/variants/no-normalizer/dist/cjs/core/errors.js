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
var errors_exports = {};
__export(errors_exports, {
  SDKError: () => SDKError,
  extractErrorCauseChain: () => extractErrorCauseChain,
  toError: () => toError
});
module.exports = __toCommonJS(errors_exports);
class SDKError extends Error {
  code;
  context;
  constructor(message, code, context = {}, cause) {
    super(message, { cause });
    this.name = "SDKError";
    this.code = code;
    this.context = context;
  }
}
function toError(value) {
  if (value instanceof Error) return value;
  if (typeof value === "string") return new Error(value);
  if (value && typeof value === "object") {
    const record = value;
    const msg = typeof record.message === "string" && record.message ? record.message : (() => {
      try {
        return JSON.stringify(value);
      } catch {
        return String(value);
      }
    })();
    const err = new Error(msg);
    if (typeof record.name === "string") err.name = record.name;
    if (typeof record.stack === "string") err.stack = record.stack;
    if (typeof record.statusCode === "number") err.statusCode = record.statusCode;
    if (typeof record.status === "number") err.status = record.status;
    if (typeof record.code === "string" || typeof record.code === "number") err.code = record.code;
    return err;
  }
  return new Error(String(value));
}
function extractErrorCauseChain(error, maxDepth = 5) {
  const chain = [];
  let cur = error;
  while (cur && cur.cause && chain.length < maxDepth) {
    cur = cur.cause;
    chain.push({ name: cur.name ?? "Error", message: cur.message ?? String(cur), stack: cur.stack });
  }
  return chain;
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  SDKError,
  extractErrorCauseChain,
  toError
});
