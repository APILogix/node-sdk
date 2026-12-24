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
var source_context_exports = {};
__export(source_context_exports, {
  attachSourceContext: () => attachSourceContext,
  isTrustedSourceContextFile: () => isTrustedSourceContextFile,
  registerTrustedStackFile: () => registerTrustedStackFile,
  resetSourceContextCache: () => resetSourceContextCache
});
module.exports = __toCommonJS(source_context_exports);
var import_promises = require("node:fs/promises");
var import_node_path = require("node:path");
var import_node_module = require("node:module");
var import_node_url = require("node:url");
var import_runtime_modules = require("../core/runtime-modules.js");
var import_logger = require("../utils/logger.js");
var import_security_scrubber = require("../processors/security-scrubber.js");
var import_config_manager = require("../core/config-manager.js");
const import_meta = { url: pathToFileURL(__filename).href };
const MAX_CACHED_FILES = 50;
const MAX_LINES_PER_FILE = 500;
const CONTEXT_LINES = 5;
const FILE_READ_TIMEOUT_MS = 50;
const TOTAL_TIMEOUT_MS = 200;
const ALLOWED_EXTENSIONS = /* @__PURE__ */ new Set([".ts", ".js", ".mjs", ".cjs"]);
const SKIP_PATTERNS = [
  /node_modules/,
  /\.min\.js$/,
  /\.bundle\.js$/
];
const cjsRequire = (0, import_node_module.createRequire)(import_meta.url);
const trustedStackFiles = /* @__PURE__ */ new Set();
const MAX_TRUSTED_STACK_FILES = 4096;
function registerTrustedStackFile(filename) {
  const path = normalizeStackPath(filename);
  if (!path || !isWithinApplicationRoot(path)) return;
  if (trustedStackFiles.size >= MAX_TRUSTED_STACK_FILES && !trustedStackFiles.has(path)) {
    const oldest = trustedStackFiles.values().next().value;
    if (oldest) trustedStackFiles.delete(oldest);
  }
  trustedStackFiles.add(path);
}
function isTrustedSourceContextFile(filename) {
  const path = normalizeStackPath(filename);
  if (!path || !isAllowedFile(path) || !isWithinApplicationRoot(path)) return false;
  return trustedStackFiles.has(path) || Object.prototype.hasOwnProperty.call(cjsRequire.cache, path);
}
function normalizeStackPath(filename) {
  try {
    let path = filename.startsWith("file:") ? (0, import_node_url.fileURLToPath)(filename) : filename;
    if (process.platform === "win32" && /^\/[a-z]:\//i.test(path)) path = path.slice(1);
    return (0, import_node_path.resolve)(path);
  } catch {
    return null;
  }
}
function isWithinApplicationRoot(filename) {
  const roots = /* @__PURE__ */ new Set([(0, import_node_path.resolve)(process.cwd())]);
  if (process.argv[1]) roots.add((0, import_node_path.resolve)((0, import_node_path.dirname)(process.argv[1])));
  for (const root of roots) {
    const pathFromRoot = (0, import_node_path.relative)(root, filename);
    if (pathFromRoot === "" || !pathFromRoot.startsWith(`..${import_node_path.sep}`) && pathFromRoot !== "..") return true;
  }
  return false;
}
class FileCache {
  cache = /* @__PURE__ */ new Map();
  maxSize;
  constructor(maxSize) {
    this.maxSize = maxSize;
  }
  get(key) {
    const value = this.cache.get(key);
    if (value !== void 0) {
      this.cache.delete(key);
      this.cache.set(key, value);
    }
    return value;
  }
  set(key, value) {
    if (this.cache.has(key)) {
      this.cache.delete(key);
    } else if (this.cache.size >= this.maxSize) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== void 0) {
        this.cache.delete(oldest);
      }
    }
    this.cache.set(key, value);
  }
  clear() {
    this.cache.clear();
  }
}
const fileCache = new FileCache(MAX_CACHED_FILES);
const MAX_FAILED_FILES = 500;
const failedFiles = /* @__PURE__ */ new Set();
const inflightLoads = /* @__PURE__ */ new Map();
function markFailedFile(filename) {
  if (failedFiles.has(filename)) {
    failedFiles.delete(filename);
  } else if (failedFiles.size >= MAX_FAILED_FILES) {
    const oldest = failedFiles.keys().next().value;
    if (oldest !== void 0) {
      failedFiles.delete(oldest);
    }
  }
  failedFiles.add(filename);
}
async function attachSourceContext(frames) {
  if (!frames || frames.length === 0) return [];
  const logger = (0, import_logger.getLogger)();
  const startTime = Date.now();
  try {
    const result = [];
    let contextWindow = CONTEXT_LINES;
    try {
      const remoteLines = import_config_manager.ConfigManager.getCurrent()?.getConfigOrNull()?.errors?.contextLines;
      if (typeof remoteLines === "number" && remoteLines > 0) {
        contextWindow = remoteLines;
      }
    } catch {
    }
    for (const frame of frames) {
      if (Date.now() - startTime > TOTAL_TIMEOUT_MS) {
        logger.debug("[SourceContext] Total timeout exceeded, skipping remaining frames");
        result.push(frame);
        continue;
      }
      if (!frame.filename || !frame.lineno || frame.lineno < 1) {
        result.push(frame);
        continue;
      }
      if (!isAllowedFile(frame.filename)) {
        result.push(frame);
        continue;
      }
      try {
        const lines = await getFileLines(frame.filename);
        if (!lines) {
          result.push(frame);
          continue;
        }
        const lineno = frame.lineno;
        const lineIndex = lineno - 1;
        if (lineIndex < 0 || lineIndex >= lines.length) {
          result.push(frame);
          continue;
        }
        const preStart = Math.max(0, lineIndex - contextWindow);
        const postEnd = Math.min(lines.length, lineIndex + contextWindow + 1);
        const sourceContext = {
          pre: scrubLines(lines.slice(preStart, lineIndex)),
          line: scrubLine(lines[lineIndex] ?? ""),
          post: scrubLines(lines.slice(lineIndex + 1, postEnd))
        };
        result.push({ ...frame, sourceContext });
      } catch {
        result.push(frame);
      }
    }
    return result;
  } catch (err) {
    logger.debug("[SourceContext] Failed to attach source context", { error: String(err) });
    return [...frames];
  }
}
function scrubLine(line) {
  const scrubber = import_security_scrubber.SecurityScrubber.getInstance();
  if (!scrubber) return line;
  try {
    return scrubber.scrubValue(line);
  } catch {
    return line;
  }
}
function scrubLines(lines) {
  return lines.map(scrubLine);
}
function resetSourceContextCache() {
  fileCache.clear();
  failedFiles.clear();
  inflightLoads.clear();
  trustedStackFiles.clear();
}
function isAllowedFile(filename) {
  const ext = (0, import_node_path.extname)(filename).toLowerCase();
  if (!ALLOWED_EXTENSIONS.has(ext)) return false;
  const normalized = (0, import_node_path.normalize)(filename);
  for (const pattern of SKIP_PATTERNS) {
    if (pattern.test(normalized)) return false;
  }
  return true;
}
async function getFileLines(filename) {
  const canonicalPath = normalizeStackPath(filename);
  if (!canonicalPath) return null;
  if (failedFiles.has(canonicalPath)) return null;
  const cached = fileCache.get(canonicalPath);
  if (cached) return cached;
  const inflight = inflightLoads.get(canonicalPath);
  if (inflight) return inflight;
  const loadPromise = doReadFileLines(canonicalPath);
  inflightLoads.set(canonicalPath, loadPromise);
  try {
    return await loadPromise;
  } finally {
    inflightLoads.delete(canonicalPath);
  }
}
async function doReadFileLines(filename) {
  if (!isTrustedSourceContextFile(filename)) return null;
  try {
    const content = await withTimeout(
      (0, import_promises.readFile)(filename, "utf-8"),
      FILE_READ_TIMEOUT_MS
    );
    if (content === null) {
      markFailedFile(filename);
      return null;
    }
    let lines = content.split("\n");
    if (lines.length > MAX_LINES_PER_FILE) {
      lines = lines.slice(0, MAX_LINES_PER_FILE);
    }
    const frozenLines = Object.freeze(lines);
    fileCache.set(filename, frozenLines);
    return frozenLines;
  } catch {
    markFailedFile(filename);
    return null;
  }
}
async function withTimeout(promise, timeoutMs) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((resolve2) => {
        timer = setTimeout(() => resolve2(null), timeoutMs);
        if (typeof timer === "object" && "unref" in timer) {
          ;
          timer.unref();
        }
      })
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
import_runtime_modules.runtimeModules.sourceContext = {
  attachSourceContext,
  reset: () => resetSourceContextCache()
};
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  attachSourceContext,
  isTrustedSourceContextFile,
  registerTrustedStackFile,
  resetSourceContextCache
});
