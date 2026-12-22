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
var captureProfile_exports = {};
__export(captureProfile_exports, {
  startHeapProfile: () => startHeapProfile,
  startProfile: () => startProfile,
  stopHeapProfile: () => stopHeapProfile,
  stopProfile: () => stopProfile
});
module.exports = __toCommonJS(captureProfile_exports);
var import_profiling_subsystem = require("../subsystems/profiling-subsystem.js");
var import_client = require("../core/client.js");
var import_entitlement_gate = require("../core/entitlement-gate.js");
var import_sampling_engine = require("../core/sampling-engine.js");
async function startProfile(profileId) {
  if (!import_entitlement_gate.EntitlementGate.isAllowed("profiling")) return false;
  if (!import_client.client.initialized) return false;
  const subsystem = import_profiling_subsystem.ProfilingSubsystem.getInstance();
  if (!subsystem) return false;
  const samplingEngine = import_sampling_engine.SamplingEngine.getInstance();
  if (samplingEngine) {
    const decision = samplingEngine.shouldSampleProfile(profileId);
    if (!decision.sampled) return false;
  }
  return subsystem.startCpuProfile(profileId);
}
async function stopProfile(profileId) {
  if (!import_entitlement_gate.EntitlementGate.isAllowed("profiling")) return;
  if (!import_client.client.initialized) return;
  const subsystem = import_profiling_subsystem.ProfilingSubsystem.getInstance();
  if (!subsystem) return;
  return subsystem.stopCpuProfile(profileId);
}
async function startHeapProfile(profileId) {
  if (!import_entitlement_gate.EntitlementGate.isAllowed("profiling")) return false;
  if (!import_client.client.initialized) return false;
  const subsystem = import_profiling_subsystem.ProfilingSubsystem.getInstance();
  if (!subsystem) return false;
  const samplingEngine = import_sampling_engine.SamplingEngine.getInstance();
  if (samplingEngine) {
    const decision = samplingEngine.shouldSampleProfile(profileId);
    if (!decision.sampled) return false;
  }
  return subsystem.startHeapProfile(profileId);
}
async function stopHeapProfile(profileId) {
  if (!import_entitlement_gate.EntitlementGate.isAllowed("profiling")) return;
  if (!import_client.client.initialized) return;
  const subsystem = import_profiling_subsystem.ProfilingSubsystem.getInstance();
  if (!subsystem) return;
  return subsystem.stopHeapProfile(profileId);
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  startHeapProfile,
  startProfile,
  stopHeapProfile,
  stopProfile
});
