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
var lazy_require_exports = {};
__export(lazy_require_exports, {
  checkNodeRuntime: () => checkNodeRuntime,
  isSupportedNodeRuntime: () => isSupportedNodeRuntime,
  requireWithDiagnostics: () => requireWithDiagnostics
});
module.exports = __toCommonJS(lazy_require_exports);
var import_logger = require("./logger.js");
function isSupportedNodeRuntime(version = process.versions.node) {
  const [major = 0, minor = 0] = version.replace(/^v/, "").split(".").map(Number);
  return major === 20 && minor >= 19 || major === 22 && minor >= 12 || major > 22;
}
function checkNodeRuntime(version = process.versions.node) {
  if (isSupportedNodeRuntime(version)) return true;
  (0, import_logger.getLogger)().error(`Unsupported Node.js ${version}. LynkTrace requires Node.js >=20.19.0 <21 or >=22.12.0.`, {
    nodeVersion: version,
    code: "ERR_UNSUPPORTED_NODE_VERSION"
  });
  return false;
}
function requireWithDiagnostics(requireModule, specifier) {
  if (!checkNodeRuntime()) {
    throw Object.assign(new Error("LynkTrace requires Node.js >=20.19.0 <21 or >=22.12.0"), {
      code: "ERR_UNSUPPORTED_NODE_VERSION"
    });
  }
  try {
    return requireModule(specifier);
  } catch (error) {
    if (error?.code === "ERR_REQUIRE_ESM" || error?.code === "ERR_REQUIRE_ASYNC_MODULE") {
      (0, import_logger.getLogger)().error(
        `Cannot synchronously load instrumentation '${specifier}' on Node.js ${process.version}. Use Node.js >=20.19.0 <21 or >=22.12.0; modules using top-level await require ESM loader hooks.`,
        { specifier, nodeVersion: process.version, error: error.message }
      );
    }
    throw error;
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  checkNodeRuntime,
  isSupportedNodeRuntime,
  requireWithDiagnostics
});
