"use strict";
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
var memory_detector_exports = {};
__export(memory_detector_exports, {
  clearMemoryDetectionCache: () => clearMemoryDetectionCache,
  detectMemoryLimit: () => detectMemoryLimit,
  resolveMaxMemoryMb: () => resolveMaxMemoryMb
});
module.exports = __toCommonJS(memory_detector_exports);
var import_node_fs = require("node:fs");
var v8 = __toESM(require("node:v8"), 1);
var os = __toESM(require("node:os"), 1);
var import_logger = require("./logger.js");
const MIN_MEMORY_MB = 64;
const MAX_MEMORY_MB = 1024;
const FALLBACK_LIMIT_MB = 256;
const UTILIZATION_FACTOR = 0.5;
const CGROUP_UNLIMITED_THRESHOLD = 1099511627776;
const CGROUP_V1_UNLIMITED = 9223372036854772e3;
const CGROUP_V2_PATH = "/sys/fs/cgroup/memory.max";
const CGROUP_V1_PATH = "/sys/fs/cgroup/memory/memory.limit_in_bytes";
let cachedResult = null;
function bytesToMb(bytes) {
  return Math.floor(bytes / (1024 * 1024));
}
function computeEffectiveLimit(detectedLimitMb) {
  return Math.min(Math.max(Math.floor(detectedLimitMb * UTILIZATION_FACTOR), MIN_MEMORY_MB), MAX_MEMORY_MB);
}
function tryCgroupV2() {
  try {
    const raw = (0, import_node_fs.readFileSync)(CGROUP_V2_PATH, "utf-8").trim();
    if (raw === "max") {
      return null;
    }
    const value = Number(raw);
    if (Number.isNaN(value) || value <= 0) {
      return null;
    }
    if (value >= CGROUP_UNLIMITED_THRESHOLD) {
      return null;
    }
    return value;
  } catch {
    return null;
  }
}
function tryCgroupV1() {
  try {
    const raw = (0, import_node_fs.readFileSync)(CGROUP_V1_PATH, "utf-8").trim();
    const value = Number(raw);
    if (Number.isNaN(value) || value <= 0) {
      return null;
    }
    if (value === CGROUP_V1_UNLIMITED) {
      return null;
    }
    if (value >= CGROUP_UNLIMITED_THRESHOLD) {
      return null;
    }
    return value;
  } catch {
    return null;
  }
}
function tryV8Heap() {
  return v8.getHeapStatistics().heap_size_limit;
}
function tryWindowsOs() {
  if (os.platform() !== "win32") {
    return null;
  }
  return os.totalmem();
}
function performDetection() {
  const cgroupV2 = tryCgroupV2();
  if (cgroupV2 !== null) {
    const detectedLimitMb = bytesToMb(cgroupV2);
    return {
      detectedLimitMb,
      effectiveLimitMb: computeEffectiveLimit(detectedLimitMb),
      source: "cgroup-v2",
      confidence: "high"
    };
  }
  const cgroupV1 = tryCgroupV1();
  if (cgroupV1 !== null) {
    const detectedLimitMb = bytesToMb(cgroupV1);
    return {
      detectedLimitMb,
      effectiveLimitMb: computeEffectiveLimit(detectedLimitMb),
      source: "cgroup-v1",
      confidence: "high"
    };
  }
  const heapLimit = tryV8Heap();
  if (heapLimit > 0) {
    const detectedLimitMb = bytesToMb(heapLimit);
    return {
      detectedLimitMb,
      effectiveLimitMb: computeEffectiveLimit(detectedLimitMb),
      source: "v8-heap",
      confidence: "medium"
    };
  }
  const winMem = tryWindowsOs();
  if (winMem !== null && winMem > 0) {
    const detectedLimitMb = bytesToMb(winMem);
    return {
      detectedLimitMb,
      effectiveLimitMb: computeEffectiveLimit(detectedLimitMb),
      source: "windows-os",
      confidence: "low"
    };
  }
  return {
    detectedLimitMb: FALLBACK_LIMIT_MB,
    effectiveLimitMb: computeEffectiveLimit(FALLBACK_LIMIT_MB),
    source: "fallback",
    confidence: "low"
  };
}
function detectMemoryLimit() {
  if (cachedResult !== null) {
    return cachedResult;
  }
  const result = performDetection();
  cachedResult = result;
  try {
    const logger = (0, import_logger.getLogger)();
    logger.debug(
      `[memory-detector] Detected memory limit: ${result.detectedLimitMb} MB (effective: ${result.effectiveLimitMb} MB) via ${result.source} [confidence: ${result.confidence}]`
    );
  } catch {
  }
  return result;
}
function resolveMaxMemoryMb(userValue) {
  if (userValue === "auto") {
    return detectMemoryLimit().effectiveLimitMb;
  }
  return Math.min(Math.max(Math.floor(userValue), MIN_MEMORY_MB), MAX_MEMORY_MB);
}
function clearMemoryDetectionCache() {
  cachedResult = null;
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  clearMemoryDetectionCache,
  detectMemoryLimit,
  resolveMaxMemoryMb
});
