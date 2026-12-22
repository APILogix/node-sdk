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
var config_cache_exports = {};
__export(config_cache_exports, {
  clearConfigCache: () => clearConfigCache,
  loadConfigCache: () => loadConfigCache,
  saveConfigCache: () => saveConfigCache
});
module.exports = __toCommonJS(config_cache_exports);
var import_node_crypto = require("node:crypto");
var import_node_fs = require("node:fs");
var import_promises = require("node:fs/promises");
var import_node_path = require("node:path");
var import_config_validator = require("../core/config-validator.js");
var import_logger = require("../utils/logger.js");
function getCacheDir() {
  const lynkDir = (0, import_node_path.join)(process.cwd(), ".lynktrace");
  const pulseDir = (0, import_node_path.join)(process.cwd(), ".pulse");
  try {
    if ((0, import_node_fs.existsSync)(lynkDir)) return lynkDir;
    if ((0, import_node_fs.existsSync)(pulseDir)) return pulseDir;
  } catch {
  }
  return lynkDir;
}
function getCacheFilePath(apiKey) {
  const hash = (0, import_node_crypto.createHash)("sha256").update(apiKey).digest("hex");
  return (0, import_node_path.join)(getCacheDir(), `config-cache-${hash}.json`);
}
function getLegacyCacheFilePath(apiKey) {
  const hash = (0, import_node_crypto.createHash)("sha256").update(apiKey).digest("hex");
  return (0, import_node_path.join)((0, import_node_path.join)(process.cwd(), ".pulse"), `config-cache-${hash}.json`);
}
async function saveConfigCache(apiKey, response) {
  if (!apiKey || !response.config) return;
  try {
    const dir = getCacheDir();
    try {
      await (0, import_promises.mkdir)(dir, { mode: 448 });
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
    const payload = {
      version: 1,
      cachedAt: (/* @__PURE__ */ new Date()).toISOString(),
      projectId: response.projectId,
      environment: response.environment,
      release: response.release,
      ...response.configRevision !== void 0 ? { configRevision: response.configRevision } : {},
      config: response.config
    };
    const filePath = getCacheFilePath(apiKey);
    await (0, import_promises.writeFile)(filePath, JSON.stringify(payload, null, 2), "utf8");
    (0, import_logger.getLogger)().debug("Saved Last-Known-Good configuration cache to disk");
  } catch (error) {
    (0, import_logger.getLogger)().debug("Failed to write configuration cache to disk", { error });
  }
}
async function loadConfigCache(apiKey) {
  if (!apiKey) return null;
  try {
    let filePath = getCacheFilePath(apiKey);
    let raw = null;
    try {
      raw = await (0, import_promises.readFile)(filePath, "utf8");
    } catch {
      filePath = getLegacyCacheFilePath(apiKey);
      raw = await (0, import_promises.readFile)(filePath, "utf8");
    }
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.version !== 1 || !parsed.config) {
      return null;
    }
    (0, import_config_validator.assertRemoteConfig)(parsed.config);
    const response = {
      success: true,
      projectId: parsed.projectId || parsed.config.sdk.projectId,
      environment: parsed.environment || parsed.config.sdk.environment,
      release: parsed.release || parsed.config.sdk.release,
      organizationId: "",
      config: parsed.config,
      ...parsed.configRevision !== void 0 ? { configRevision: parsed.configRevision } : {}
    };
    (0, import_logger.getLogger)().info("Loaded validated Last-Known-Good configuration from cache");
    return response;
  } catch (error) {
    (0, import_logger.getLogger)().debug("Could not load configuration cache", { error });
    return null;
  }
}
async function clearConfigCache(apiKey) {
  if (!apiKey) return;
  try {
    await (0, import_promises.unlink)(getCacheFilePath(apiKey));
  } catch {
  }
  try {
    await (0, import_promises.unlink)(getLegacyCacheFilePath(apiKey));
  } catch {
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  clearConfigCache,
  loadConfigCache,
  saveConfigCache
});
