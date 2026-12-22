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
var gpu_monitor_exports = {};
__export(gpu_monitor_exports, {
  GpuMonitor: () => GpuMonitor,
  gpuMonitor: () => gpuMonitor
});
module.exports = __toCommonJS(gpu_monitor_exports);
var import_node_child_process = require("node:child_process");
var import_node_util = require("node:util");
const execFileAsync = (0, import_node_util.promisify)(import_node_child_process.execFile);
class GpuMonitor {
  static instance = null;
  isAvailable = null;
  lastSnapshot = null;
  isQuerying = false;
  static getInstance() {
    if (!GpuMonitor.instance) {
      GpuMonitor.instance = new GpuMonitor();
    }
    return GpuMonitor.instance;
  }
  /**
   * Asynchronously queries GPU metrics.
   * If nvidia-smi is not available, immediately resolves with null and disables subsequent queries.
   */
  async sample() {
    if (this.isAvailable === false) return null;
    if (this.isQuerying) return this.lastSnapshot;
    this.isQuerying = true;
    try {
      const { stdout } = await execFileAsync("nvidia-smi", [
        "--query-gpu=index,utilization.gpu,memory.used,memory.total,temperature.gpu",
        "--format=csv,noheader,nounits"
      ], { timeout: 2e3, windowsHide: true });
      this.isAvailable = true;
      const devices = [];
      let totalMemUsed = 0;
      let totalMem = 0;
      let totalUtil = 0;
      for (const line of stdout.split("\n")) {
        const parts = line.trim().split(",").map((p) => p.trim());
        const p0 = parts[0];
        const p1 = parts[1];
        const p2 = parts[2];
        const p3 = parts[3];
        const p4 = parts[4];
        if (p0 !== void 0 && p1 !== void 0 && p2 !== void 0 && p3 !== void 0 && p4 !== void 0) {
          const index = parseInt(p0, 10);
          const util = parseFloat(p1);
          const memUsedMb = parseFloat(p2);
          const memTotalMb = parseFloat(p3);
          const temp = parseFloat(p4);
          if (!Number.isNaN(index) && !Number.isNaN(util)) {
            const safeMemUsedMb = Number.isFinite(memUsedMb) ? memUsedMb : 0;
            const safeMemTotalMb = Number.isFinite(memTotalMb) ? memTotalMb : 0;
            const safeTemp = Number.isFinite(temp) ? temp : 0;
            const memoryUsedBytes = Math.round(safeMemUsedMb * 1024 * 1024);
            const memoryTotalBytes = Math.round(safeMemTotalMb * 1024 * 1024);
            devices.push({
              index,
              utilizationPercent: util,
              memoryUsedBytes,
              memoryTotalBytes,
              temperatureCelsius: safeTemp
            });
            totalUtil += util;
            totalMemUsed += memoryUsedBytes;
            totalMem += memoryTotalBytes;
          }
        }
      }
      if (devices.length === 0) {
        this.isAvailable = false;
        return null;
      }
      this.lastSnapshot = {
        gpuCount: devices.length,
        averageUtilizationPercent: Math.round(totalUtil / devices.length * 100) / 100,
        totalMemoryUsedBytes: totalMemUsed,
        totalMemoryBytes: totalMem,
        devices
      };
      return this.lastSnapshot;
    } catch {
      this.isAvailable = false;
      return null;
    } finally {
      this.isQuerying = false;
    }
  }
  getLastSnapshot() {
    return this.lastSnapshot;
  }
  reset() {
    this.isAvailable = null;
    this.lastSnapshot = null;
    this.isQuerying = false;
  }
}
const gpuMonitor = GpuMonitor.getInstance();
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  GpuMonitor,
  gpuMonitor
});
