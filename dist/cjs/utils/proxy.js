"use strict";
const { pathToFileURL } = require('node:url');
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
var proxy_exports = {};
__export(proxy_exports, {
  getProxyDispatcher: () => getProxyDispatcher,
  getProxyUrl: () => getProxyUrl,
  hasProxyForTarget: () => hasProxyForTarget,
  resetProxyDispatcher: () => resetProxyDispatcher
});
module.exports = __toCommonJS(proxy_exports);
var import_node_module = require("node:module");
const import_meta = { url: pathToFileURL(__filename).href };
let cachedDispatcher = null;
let cachedProxyUrl = null;
function getProxyUrl(targetUrl) {
  const url = new URL(targetUrl);
  const noProxy = process.env.NO_PROXY || process.env.no_proxy;
  if (noProxy) {
    const parts = noProxy.split(",").map((p) => p.trim().toLowerCase());
    const host = url.hostname.toLowerCase();
    const port = url.port || (url.protocol === "https:" ? "443" : "80");
    if (parts.some((part) => {
      if (part === "*") return true;
      const match = part.match(/^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/);
      if (!match || match[2] && match[2] !== port) return false;
      const domain = match[1].replace(/^\*?\./, "");
      return host === domain || host.endsWith("." + domain);
    })) {
      return void 0;
    }
  }
  const isHttps = url.protocol === "https:";
  return isHttps ? process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy : process.env.HTTP_PROXY || process.env.http_proxy;
}
function hasProxyForTarget(targetUrl) {
  if (process.env.NODE_USE_ENV_PROXY === "1") return true;
  try {
    return Boolean(getProxyUrl(targetUrl));
  } catch {
    return false;
  }
}
function getProxyDispatcher(targetUrl) {
  const proxyUrl = getProxyUrl(targetUrl);
  if (!proxyUrl) return void 0;
  if (cachedDispatcher && cachedProxyUrl === proxyUrl) {
    return cachedDispatcher;
  }
  const { ProxyAgent } = (0, import_node_module.createRequire)(import_meta.url)("undici");
  const dispatcher = new ProxyAgent(proxyUrl);
  const previous = cachedDispatcher;
  cachedDispatcher = dispatcher;
  cachedProxyUrl = proxyUrl;
  if (previous) void previous.close().catch(() => {
  });
  return dispatcher;
}
function resetProxyDispatcher() {
  const previous = cachedDispatcher;
  cachedDispatcher = null;
  cachedProxyUrl = null;
  if (previous) void previous.close().catch(() => {
  });
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  getProxyDispatcher,
  getProxyUrl,
  hasProxyForTarget,
  resetProxyDispatcher
});
