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
var cpu_monitor_exports = {};
__export(cpu_monitor_exports, {
  CpuMonitor: () => CpuMonitor,
  cpuMonitor: () => cpuMonitor
});
module.exports = __toCommonJS(cpu_monitor_exports);
var import_node_os = __toESM(require("node:os"), 1);
var import_node_fs = __toESM(require("node:fs"), 1);
const CGROUP_V2_CPU_STAT = "/sys/fs/cgroup/cpu.stat";
const CGROUP_V1_CPU_STAT = "/sys/fs/cgroup/cpu/cpu.stat";
class CpuMonitor {
  lastCpuUsage = null;
  lastTimestampNs = null;
  lastCgroupStats = null;
  _coreCount = null;
  get coreCount() {
    if (this._coreCount === null) {
      this._coreCount = Math.max(1, import_node_os.default.cpus().length);
    }
    return this._coreCount;
  }
  constructor() {
  }
  /** Reset baselines to the current instant (used on startup or warmup). */
  reset() {
    this.lastCpuUsage = process.cpuUsage();
    this.lastTimestampNs = process.hrtime.bigint();
    this.lastCgroupStats = this.readCgroupCpuStats();
  }
  /**
   * Samples process CPU usage, host load averages, and container throttling
   * since the last call to `sample()`.
   */
  sample() {
    if (!this.lastCpuUsage || !this.lastTimestampNs) {
      this.reset();
    }
    const currentCpu = process.cpuUsage();
    const currentTimestampNs = process.hrtime.bigint();
    const currentCgroup = this.readCgroupCpuStats();
    let processCpuPercent = 0;
    let userCpuPercent = 0;
    let systemCpuPercent = 0;
    let normalizedCpuPercent = 0;
    if (this.lastCpuUsage && this.lastTimestampNs) {
      const elapsedNs = currentTimestampNs - this.lastTimestampNs;
      const elapsedMicroseconds = Number(elapsedNs) / 1e3;
      if (elapsedMicroseconds > 0) {
        const userDiff = currentCpu.user - this.lastCpuUsage.user;
        const systemDiff = currentCpu.system - this.lastCpuUsage.system;
        const totalDiff = userDiff + systemDiff;
        userCpuPercent = Math.round(userDiff / elapsedMicroseconds * 1e4) / 100;
        systemCpuPercent = Math.round(systemDiff / elapsedMicroseconds * 1e4) / 100;
        processCpuPercent = Math.round(totalDiff / elapsedMicroseconds * 1e4) / 100;
        normalizedCpuPercent = Math.round(processCpuPercent / this.coreCount * 100) / 100;
      }
    }
    this.lastCpuUsage = currentCpu;
    this.lastTimestampNs = currentTimestampNs;
    const loadavg = import_node_os.default.loadavg();
    const loadAverage1m = Math.round((loadavg[0] ?? 0) * 100) / 100;
    const loadAverage5m = Math.round((loadavg[1] ?? 0) * 100) / 100;
    const loadAverage15m = Math.round((loadavg[2] ?? 0) * 100) / 100;
    let throttledPeriodsDelta;
    let throttledTimeMsDelta;
    if (currentCgroup && this.lastCgroupStats) {
      throttledPeriodsDelta = Math.max(0, currentCgroup.nrThrottled - this.lastCgroupStats.nrThrottled);
      const usecDelta = Math.max(0, currentCgroup.throttledUsec - this.lastCgroupStats.throttledUsec);
      throttledTimeMsDelta = Math.round(usecDelta / 1e3 * 100) / 100;
    }
    if (currentCgroup) {
      this.lastCgroupStats = currentCgroup;
    }
    return {
      processCpuPercent,
      userCpuPercent,
      systemCpuPercent,
      normalizedCpuPercent,
      loadAverage1m,
      loadAverage5m,
      loadAverage15m,
      throttledPeriodsDelta,
      throttledTimeMsDelta
    };
  }
  /**
   * Reads Linux Cgroup CPU throttling statistics if available.
   * Returns `null` on Windows, macOS, or unconstrained host Linux.
   */
  readCgroupCpuStats() {
    if (import_node_os.default.platform() !== "linux") return null;
    try {
      let content = null;
      if (import_node_fs.default.existsSync(CGROUP_V2_CPU_STAT)) {
        content = import_node_fs.default.readFileSync(CGROUP_V2_CPU_STAT, "utf-8");
      } else if (import_node_fs.default.existsSync(CGROUP_V1_CPU_STAT)) {
        content = import_node_fs.default.readFileSync(CGROUP_V1_CPU_STAT, "utf-8");
      }
      if (!content) return null;
      let nrPeriods = 0;
      let nrThrottled = 0;
      let throttledUsec = 0;
      for (const line of content.split("\n")) {
        const parts = line.trim().split(/\s+/);
        if (parts.length >= 2) {
          const key = parts[0];
          const val = Number(parts[1]);
          if (!Number.isNaN(val)) {
            if (key === "nr_periods") nrPeriods = val;
            else if (key === "nr_throttled") nrThrottled = val;
            else if (key === "throttled_usec" || key === "throttled_time") {
              throttledUsec = key === "throttled_time" ? Math.floor(val / 1e3) : val;
            }
          }
        }
      }
      return { nrPeriods, nrThrottled, throttledUsec };
    } catch {
      return null;
    }
  }
}
const cpuMonitor = new CpuMonitor();
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  CpuMonitor,
  cpuMonitor
});
