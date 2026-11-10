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
var source_map_resolver_exports = {};
__export(source_map_resolver_exports, {
  SourceMapResolver: () => SourceMapResolver,
  sourceMapResolver: () => sourceMapResolver
});
module.exports = __toCommonJS(source_map_resolver_exports);
var import_promises = require("fs/promises");
var import_path = require("path");
var import_source_map_js = require("source-map-js");
var import_logger = require("../utils/logger.js");
var import_source_context = require("./source-context.js");
const DEFAULT_MAX_CACHE_SIZE = 100;
const DEFAULT_CACHE_TTL_MS = 3e5;
const SOURCE_MAP_URL_REGEX = /\/\/[#@]\s*sourceMappingURL\s*=\s*(\S+)/;
const MAX_SOURCE_MAP_SIZE_BYTES = 16 * 1024 * 1024;
class SourceMapResolver {
  cache = /* @__PURE__ */ new Map();
  loadingPromises = /* @__PURE__ */ new Map();
  sourceMapPaths = [];
  allowRemoteSourceMaps = false;
  maxCacheSize = DEFAULT_MAX_CACHE_SIZE;
  cacheTtlMs = DEFAULT_CACHE_TTL_MS;
  embedSourceContent = false;
  initialized = false;
  hits = 0;
  misses = 0;
  errors = 0;
  configure(options = {}) {
    this.sourceMapPaths = options.sourceMapPaths ?? [];
    this.allowRemoteSourceMaps = options.allowRemoteSourceMaps ?? false;
    this.maxCacheSize = options.maxCacheSize ?? DEFAULT_MAX_CACHE_SIZE;
    this.cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
    this.embedSourceContent = options.embedSourceContent ?? false;
    this.initialized = true;
  }
  /**
   * Resolve source maps for all stack frames in an error.
   * Returns the original (de-obfuscated) frames.
   */
  async resolveStackFrames(frames) {
    if (!this.initialized || frames.length === 0) return frames;
    const resolved = [];
    for (const frame of frames) {
      const resolvedFrame = await this.resolveFrame(frame);
      resolved.push(resolvedFrame);
    }
    return resolved;
  }
  /**
   * Get source map resolver statistics.
   */
  getStats() {
    const total = this.hits + this.misses;
    return {
      initialized: this.initialized,
      cacheSize: this.cache.size,
      hits: this.hits,
      misses: this.misses,
      errors: this.errors,
      hitRate: total > 0 ? Math.round(this.hits / total * 100) / 100 : 0
    };
  }
  /**
   * Clear the source map cache.
   */
  clearCache() {
    this.cache.clear();
    this.loadingPromises.clear();
  }
  /**
   * Reset all state — for testing and SDK lifecycle shutdown.
   */
  reset() {
    this.clearCache();
    this.sourceMapPaths = [];
    this.allowRemoteSourceMaps = false;
    this.maxCacheSize = DEFAULT_MAX_CACHE_SIZE;
    this.cacheTtlMs = DEFAULT_CACHE_TTL_MS;
    this.embedSourceContent = false;
    this.initialized = false;
    this.hits = 0;
    this.misses = 0;
    this.errors = 0;
  }
  // ─── Internal ─────────────────────────────────────────────────────────
  async resolveFrame(frame) {
    if (!frame.lineno || !frame.colno || !(0, import_source_context.isTrustedSourceContextFile)(frame.filename)) return frame;
    const sourceMapUrl = await this.findSourceMapUrl(frame.filename);
    if (!sourceMapUrl) {
      this.misses++;
      return frame;
    }
    const entry = await this.loadSourceMap(sourceMapUrl, frame.filename);
    if (!entry) {
      this.misses++;
      return frame;
    }
    const mapped = this.lookupMapping(entry, frame.filename, frame.lineno, frame.colno - 1);
    if (!mapped) {
      this.misses++;
      return frame;
    }
    this.hits++;
    const resolvedFrame = {
      ...frame,
      filename: this.resolveSourcePath(entry.rawMap, mapped.source),
      lineno: mapped.line,
      colno: mapped.column + 1,
      function: mapped.name || frame.function
    };
    if (this.embedSourceContent && entry.rawMap.sourcesContent) {
      const sourceIndex = entry.rawMap.sources.indexOf(mapped.source);
      if (sourceIndex >= 0 && entry.rawMap.sourcesContent[sourceIndex]) {
        const frameObj = resolvedFrame;
        frameObj["sourceContent"] = entry.rawMap.sourcesContent[sourceIndex];
      }
    }
    return resolvedFrame;
  }
  async findSourceMapUrl(filename) {
    try {
      const content = await (0, import_promises.readFile)(filename, { encoding: "utf8" });
      const match = SOURCE_MAP_URL_REGEX.exec(content);
      if (!match) return null;
      const url = match[1];
      if (!url) return null;
      if (url.startsWith("data:")) return url;
      if (url.startsWith("http://") || url.startsWith("https://")) {
        return this.allowRemoteSourceMaps && this.isRemoteSourceMapUrlAllowed(url) ? url : null;
      }
      const resolvedPath = (0, import_path.resolve)((0, import_path.dirname)(filename), url);
      if (!this.isPathWithinAppRoot(resolvedPath)) return null;
      return resolvedPath;
    } catch {
      return null;
    }
  }
  async loadSourceMap(sourceMapUrl, filename) {
    const cacheKey = sourceMapUrl.startsWith("data:") ? this.hashString(sourceMapUrl) : sourceMapUrl;
    const cached = this.cache.get(cacheKey);
    if (cached) {
      if (Date.now() - cached.loadedAt > this.cacheTtlMs) {
        this.cache.delete(cacheKey);
      } else {
        cached.hitCount++;
        cached.lastAccessedAt = Date.now();
        return cached;
      }
    }
    let loadPromise = this.loadingPromises.get(cacheKey);
    if (loadPromise) return loadPromise;
    loadPromise = this.doLoadSourceMap(sourceMapUrl, filename);
    this.loadingPromises.set(cacheKey, loadPromise);
    try {
      const entry = await loadPromise;
      if (entry) {
        this.cache.set(cacheKey, entry);
        this.evictCache();
      }
      return entry;
    } finally {
      this.loadingPromises.delete(cacheKey);
    }
  }
  async doLoadSourceMap(sourceMapUrl, _filename) {
    const logger = (0, import_logger.getLogger)();
    try {
      let rawJson = null;
      if (sourceMapUrl.startsWith("data:")) {
        const base64Match = sourceMapUrl.match(/^data:application\/json;[^,]*;base64,(.+)/);
        if (base64Match && base64Match[1]) {
          rawJson = Buffer.from(base64Match[1], "base64").toString("utf8");
        } else {
          const jsonPart = sourceMapUrl.split(",")[1];
          if (jsonPart) {
            rawJson = decodeURIComponent(jsonPart);
          }
        }
      } else if (sourceMapUrl.startsWith("http://") || sourceMapUrl.startsWith("https://")) {
        if (!this.isRemoteSourceMapUrlAllowed(sourceMapUrl)) return null;
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 5e3);
        timeoutId.unref?.();
        try {
          const response = await fetch(sourceMapUrl, {
            signal: controller.signal,
            redirect: "manual"
          });
          if (response.status >= 300 && response.status < 400) return null;
          if (!response.ok) return null;
          const contentLength = response.headers.get("content-length");
          if (contentLength && parseInt(contentLength, 10) > MAX_SOURCE_MAP_SIZE_BYTES) return null;
          rawJson = await response.text();
          if (Buffer.byteLength(rawJson, "utf8") > MAX_SOURCE_MAP_SIZE_BYTES) return null;
        } finally {
          clearTimeout(timeoutId);
        }
      } else if (this.isPathWithinAppRoot(sourceMapUrl)) {
        try {
          rawJson = await (0, import_promises.readFile)(sourceMapUrl, { encoding: "utf8" });
        } catch {
        }
      }
      if (!rawJson && !sourceMapUrl.startsWith("http://") && !sourceMapUrl.startsWith("https://")) {
        for (const searchPath of this.sourceMapPaths) {
          const fullPath = (0, import_path.join)(searchPath, sourceMapUrl.replace(/^.*[\\/]/, ""));
          try {
            rawJson = await (0, import_promises.readFile)(fullPath, { encoding: "utf8" });
            break;
          } catch {
          }
        }
      }
      if (!rawJson) return null;
      const rawMap = JSON.parse(rawJson);
      const consumer = new import_source_map_js.SourceMapConsumer(rawMap);
      return {
        consumer,
        rawMap,
        loadedAt: Date.now(),
        lastAccessedAt: Date.now(),
        hitCount: 1
      };
    } catch (error) {
      this.errors++;
      logger.debug("Source map load failed", { sourceMapUrl, error });
    }
    return null;
  }
  /**
   * Look up the original location for a generated position using
   * source-map-js's SourceMapConsumer — handles all VLQ decoding,
   * binary search over segments, and source resolution internally.
   */
  lookupMapping(entry, _generatedFile, generatedLine, generatedColumn) {
    try {
      const position = entry.consumer.originalPositionFor({
        line: generatedLine,
        column: generatedColumn
      });
      if (!position.source) return null;
      return {
        source: position.source,
        line: position.line ?? generatedLine,
        column: position.column ?? generatedColumn,
        name: position.name ?? null
      };
    } catch {
      return null;
    }
  }
  resolveSourcePath(rawMap, source) {
    if (rawMap.sourceRoot) {
      return rawMap.sourceRoot.replace(/\/$/, "") + "/" + source;
    }
    return source;
  }
  evictCache() {
    while (this.cache.size > this.maxCacheSize) {
      let oldestKey = null;
      let oldestAccess = Infinity;
      for (const [key, entry] of this.cache) {
        if (entry.lastAccessedAt < oldestAccess) {
          oldestAccess = entry.lastAccessedAt;
          oldestKey = key;
        }
      }
      if (oldestKey === null) return;
      this.cache.delete(oldestKey);
    }
  }
  /**
   * SSRF guard for remote source maps. Only plain http(s) URLs to public
   * hosts are fetchable — loopback, RFC-1918, link-local (cloud metadata
   * endpoints live at 169.254.169.254), multicast, and internal-suffix
   * hostnames are refused. This runs even when allowRemoteSourceMaps is on.
   */
  isRemoteSourceMapUrlAllowed(rawUrl) {
    let parsed;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return false;
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    const hostname = parsed.hostname.toLowerCase();
    if (!hostname) return false;
    if (/^(localhost|.*\.(local|internal|lan|home|corp))$/.test(hostname)) return false;
    const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(hostname);
    if (ipv4) {
      const a = Number(ipv4[1]);
      const b = Number(ipv4[2]);
      if (a === 0 || a === 10 || a === 127) return false;
      if (a === 169 && b === 254) return false;
      if (a === 172 && b >= 16 && b <= 31) return false;
      if (a === 192 && b === 168) return false;
      if (a >= 224) return false;
    }
    const v6 = hostname.replace(/^\[|\]$/g, "");
    if (v6 === "::1" || v6 === "::" || v6.startsWith("fe80:") || v6.startsWith("fc") || v6.startsWith("fd")) {
      return false;
    }
    return true;
  }
  /**
   * Path traversal guard — absolute paths must stay inside the app root
   * (process.cwd). Refuses `..` escapes and cross-drive absolute paths.
   */
  isPathWithinAppRoot(absolutePath) {
    const appRoot = process.cwd();
    const rel = (0, import_path.relative)(appRoot, absolutePath);
    if (rel === "") return false;
    if (rel.startsWith("..") || (0, import_path.isAbsolute)(rel)) return false;
    return !rel.split(import_path.sep).includes("..");
  }
  hashString(str) {
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
      const char = str.charCodeAt(i);
      hash = (hash << 5) - hash + char;
      hash = hash & hash;
    }
    return hash.toString(36);
  }
}
const sourceMapResolver = new SourceMapResolver();
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  SourceMapResolver,
  sourceMapResolver
});
