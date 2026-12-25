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
  detectProcessMemoryLimits: () => detectProcessMemoryLimits,
  resolveMaxMemoryMb: () => resolveMaxMemoryMb
});
module.exports = __toCommonJS(memory_detector_exports);
var import_node_fs = require("node:fs");
var v8 = __toESM(require("node:v8"), 1);
var os = __toESM(require("node:os"), 1);
var import_limits = require("../constants/limits.js");
var import_logger = require("./logger.js");
const FALLBACK_PROCESS_LIMIT_MB = 1024;
const BYTES_PER_MB = 1024n * 1024n;
const CGROUP_UNLIMITED_SENTINEL_BYTES = 1n << 50n;
const CGROUP_V2_PATH = "/sys/fs/cgroup/memory.max";
const CGROUP_V1_PATH = "/sys/fs/cgroup/memory/memory.limit_in_bytes";
let cachedResult = null;
let cachedProcessBase = null;
function bytesToMb(bytes) {
  return Math.floor(bytes / (1024 * 1024));
}
function readTotalMemBytes(probes) {
  try {
    const value = probes?.totalmem ? probes.totalmem() : os.totalmem();
    return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
  } catch {
    return 0;
  }
}
function readPlatform(probes) {
  try {
    return probes?.platform ? probes.platform() : os.platform();
  } catch {
    return "linux";
  }
}
function readV8HeapLimitBytes(probes) {
  try {
    const value = probes?.heapSizeLimit ? probes.heapSizeLimit() : v8.getHeapStatistics().heap_size_limit;
    return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
  } catch {
    return 0;
  }
}
function parseCgroupLimitMb(raw, totalMemBytes) {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed === "max" || !/^\d+$/.test(trimmed)) {
    return null;
  }
  let bytes;
  try {
    bytes = BigInt(trimmed);
  } catch {
    return null;
  }
  if (bytes <= 0n) {
    return null;
  }
  if (bytes >= CGROUP_UNLIMITED_SENTINEL_BYTES) {
    return null;
  }
  if (totalMemBytes > 0 && bytes >= BigInt(Math.floor(totalMemBytes))) {
    return null;
  }
  const mb = Number(bytes / BYTES_PER_MB);
  return mb >= 1 ? mb : null;
}
function tryCgroupMb(path, totalMemBytes, probes) {
  try {
    const reader = probes?.readFileSync ?? import_node_fs.readFileSync;
    const raw = reader(path, "utf-8");
    return parseCgroupLimitMb(raw, totalMemBytes);
  } catch {
    return null;
  }
}
function detectContainerOrOsLimit(probes) {
  const totalMemBytes = readTotalMemBytes(probes);
  const cgroupV2Mb = tryCgroupMb(CGROUP_V2_PATH, totalMemBytes, probes);
  if (cgroupV2Mb !== null) {
    return {
      processLimitMb: cgroupV2Mb,
      processLimitSource: "cgroup-v2",
      confidence: "high"
    };
  }
  const cgroupV1Mb = tryCgroupMb(CGROUP_V1_PATH, totalMemBytes, probes);
  if (cgroupV1Mb !== null) {
    return {
      processLimitMb: cgroupV1Mb,
      processLimitSource: "cgroup-v1",
      confidence: "high"
    };
  }
  if (totalMemBytes > 0) {
    const totalMemMb = bytesToMb(totalMemBytes);
    if (totalMemMb >= 1) {
      const source = readPlatform(probes) === "win32" ? "windows-os" : "os-totalmem";
      return {
        processLimitMb: totalMemMb,
        processLimitSource: source,
        confidence: "medium"
      };
    }
  }
  return {
    processLimitMb: null,
    processLimitSource: null,
    confidence: "low"
  };
}
function performDetection(probes) {
  const base = detectContainerOrOsLimit(probes);
  if (base.processLimitMb !== null && base.processLimitSource !== null) {
    return {
      detectedLimitMb: base.processLimitMb,
      effectiveLimitMb: base.processLimitMb,
      source: base.processLimitSource,
      confidence: base.confidence
    };
  }
  const heapLimitBytes = readV8HeapLimitBytes(probes);
  if (heapLimitBytes > 0) {
    const heapLimitMb = bytesToMb(heapLimitBytes);
    if (heapLimitMb >= 1) {
      return {
        detectedLimitMb: heapLimitMb,
        effectiveLimitMb: heapLimitMb,
        source: "v8-heap",
        confidence: "medium"
      };
    }
  }
  return {
    detectedLimitMb: FALLBACK_PROCESS_LIMIT_MB,
    effectiveLimitMb: FALLBACK_PROCESS_LIMIT_MB,
    source: "fallback",
    confidence: "low"
  };
}
function detectMemoryLimit(probes) {
  if (!probes && cachedResult !== null) {
    return cachedResult;
  }
  const result = performDetection(probes);
  if (!probes) {
    cachedResult = result;
    try {
      (0, import_logger.getLogger)().debug(
        `[memory-detector] Detected process memory limit: ${result.detectedLimitMb} MB via ${result.source} [confidence: ${result.confidence}]`
      );
    } catch {
    }
  }
  return result;
}
function detectProcessMemoryLimits(probes) {
  let base;
  if (!probes) {
    if (cachedProcessBase === null) {
      cachedProcessBase = detectContainerOrOsLimit();
    }
    base = cachedProcessBase;
  } else {
    base = detectContainerOrOsLimit(probes);
  }
  const heapLimitBytes = readV8HeapLimitBytes(probes);
  const v8HeapLimitMb = heapLimitBytes > 0 ? bytesToMb(heapLimitBytes) : null;
  return {
    processLimitMb: base.processLimitMb,
    processLimitSource: base.processLimitSource,
    v8HeapLimitMb: v8HeapLimitMb !== null && v8HeapLimitMb >= 1 ? v8HeapLimitMb : null,
    confidence: base.confidence
  };
}
function resolveMaxMemoryMb(userValue) {
  if (userValue === "auto") {
    return import_limits.DEFAULT_MAX_MEMORY_MB;
  }
  const min = import_limits.SAFETY_CEILINGS.minMemoryMb;
  const max = import_limits.SAFETY_CEILINGS.maxMemoryMb;
  if (!Number.isFinite(userValue)) {
    try {
      (0, import_logger.getLogger)().warn(
        `[memory-detector] Invalid limits.maxMemoryMb=${String(userValue)}; using default ${import_limits.DEFAULT_MAX_MEMORY_MB} MB`
      );
    } catch {
    }
    return import_limits.DEFAULT_MAX_MEMORY_MB;
  }
  const floored = Math.floor(userValue);
  const clamped = Math.min(Math.max(floored, min), max);
  if (clamped !== floored) {
    try {
      (0, import_logger.getLogger)().warn(
        `[memory-detector] Clamped limits.maxMemoryMb from ${userValue} MB to ${clamped} MB (allowed range: [${min}, ${max}] MB)`
      );
    } catch {
    }
  }
  return clamped;
}
function clearMemoryDetectionCache() {
  cachedResult = null;
  cachedProcessBase = null;
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  clearMemoryDetectionCache,
  detectMemoryLimit,
  detectProcessMemoryLimits,
  resolveMaxMemoryMb
});
