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
var package_metadata_exports = {};
__export(package_metadata_exports, {
  resolveApplicationPackage: () => resolveApplicationPackage
});
module.exports = __toCommonJS(package_metadata_exports);
var import_node_fs = require("node:fs");
var import_node_path = require("node:path");
function resolveApplicationPackage(options) {
  const discovered = readPackage(options.packageJsonPath);
  const name = options.applicationName ?? discovered?.name ?? "unknown-application";
  const version = options.applicationVersion ?? discovered?.version ?? "0.0.0-unknown";
  return Object.freeze({ name, version, ...discovered?.path ? { packageJsonPath: discovered.path } : {} });
}
function readPackage(explicitPath) {
  if (explicitPath) return parsePackage((0, import_node_path.isAbsolute)(explicitPath) ? explicitPath : (0, import_node_path.resolve)(process.cwd(), explicitPath));
  let directory = process.cwd();
  while (true) {
    const candidate = (0, import_node_path.join)(directory, "package.json");
    const parsed = parsePackage(candidate);
    if (parsed) return parsed;
    const parent = (0, import_node_path.dirname)(directory);
    if (parent === directory) return null;
    directory = parent;
  }
}
function parsePackage(path) {
  try {
    const value = JSON.parse((0, import_node_fs.readFileSync)(path, "utf8"));
    const name = typeof value["name"] === "string" && value["name"].trim() ? value["name"].trim() : void 0;
    const version = typeof value["version"] === "string" && value["version"].trim() ? value["version"].trim() : void 0;
    if (!name && !version) return null;
    return { ...name ? { name } : {}, ...version ? { version } : {}, path };
  } catch {
    return null;
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  resolveApplicationPackage
});
