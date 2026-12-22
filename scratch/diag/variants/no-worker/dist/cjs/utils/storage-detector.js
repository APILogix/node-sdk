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
var storage_detector_exports = {};
__export(storage_detector_exports, {
  StorageDetector: () => StorageDetector
});
module.exports = __toCommonJS(storage_detector_exports);
var import_node_fs = require("node:fs");
class StorageDetector {
  /**
   * Sample filesystem capacity for the specified directory mount.
   * @param targetPath - Path on the target volume (defaults to process.cwd()).
   * @returns StorageSnapshot or null if statfs is unavailable or access is restricted.
   */
  static sample(targetPath = process.cwd()) {
    try {
      if (typeof import_node_fs.statfsSync !== "function") return null;
      const stats = (0, import_node_fs.statfsSync)(targetPath);
      const bsize = BigInt(stats.bsize);
      const totalBytesBI = bsize * BigInt(stats.blocks);
      const freeBytesBI = bsize * BigInt(stats.bfree);
      const totalBytes = Number(totalBytesBI);
      const freeBytes = Number(freeBytesBI);
      const usedBytes = Math.max(0, totalBytes - freeBytes);
      const usedPercent = totalBytes > 0 ? Math.round(usedBytes / totalBytes * 1e4) / 100 : 0;
      return {
        totalBytes,
        freeBytes,
        usedBytes,
        usedPercent
      };
    } catch {
      return null;
    }
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  StorageDetector
});
