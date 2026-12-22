"use strict";
const { pathToFileURL } = require('node:url');
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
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
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);
var esm_loader_exports = {};
__export(esm_loader_exports, {
  isEsmLoaderHookRegistered: () => isEsmLoaderHookRegistered,
  registerEsmLoaderHooks: () => registerEsmLoaderHooks
});
module.exports = __toCommonJS(esm_loader_exports);
var nodeModule = __toESM(require("node:module"), 1);
var import_logger = require("../utils/logger.js");
const import_meta = { url: pathToFileURL(__filename).href };
const ESM_HOOKS_APPLIED = /* @__PURE__ */ Symbol.for("lynktrace.esm-loader-hooks.applied");
const ESM_HOOKS_APPLIED_LEGACY = /* @__PURE__ */ Symbol.for("pulse-sdk.esm-loader-hooks.applied");
function registerEsmLoaderHooks() {
  const g = globalThis;
  if (g[ESM_HOOKS_APPLIED] || g[ESM_HOOKS_APPLIED_LEGACY]) {
    return true;
  }
  const logger = (0, import_logger.getLogger)();
  try {
    try {
      const req = nodeModule.createRequire(import_meta.url);
      const iitm = req("import-in-the-middle/register-hooks.mjs");
      if (typeof iitm?.supportsSyncHooks === "function" && iitm.supportsSyncHooks()) {
        iitm.register();
        g[ESM_HOOKS_APPLIED] = true;
        g[ESM_HOOKS_APPLIED_LEGACY] = true;
        logger.debug("Registered synchronous in-thread ESM loader hooks via import-in-the-middle");
        return true;
      }
    } catch {
    }
    const registerFn = nodeModule.register;
    if (typeof registerFn === "function") {
      registerFn("import-in-the-middle/hook.mjs", import_meta.url);
      g[ESM_HOOKS_APPLIED] = true;
      g[ESM_HOOKS_APPLIED_LEGACY] = true;
      logger.debug("Registered asynchronous ESM loader hook via module.register");
      return true;
    }
    logger.debug("ESM loader hooks not supported by current Node.js runtime version");
    return false;
  } catch (err) {
    logger.warn("Failed to register ESM loader hooks", { error: String(err) });
    return false;
  }
}
function isEsmLoaderHookRegistered() {
  const g = globalThis;
  return Boolean(g[ESM_HOOKS_APPLIED] || g[ESM_HOOKS_APPLIED_LEGACY]);
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  isEsmLoaderHookRegistered,
  registerEsmLoaderHooks
});
