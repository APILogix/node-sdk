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
var captureCronCheckIn_exports = {};
__export(captureCronCheckIn_exports, {
  captureCronCheckIn: () => captureCronCheckIn
});
module.exports = __toCommonJS(captureCronCheckIn_exports);
var import_cron_subsystem = require("../subsystems/cron-subsystem.js");
var import_client = require("../core/client.js");
var import_entitlement_gate = require("../core/entitlement-gate.js");
var import_event_pipeline = require("../core/event-pipeline.js");
var import_logger = require("../utils/logger.js");
function captureCronCheckIn(monitorSlug, status, options) {
  if (!import_entitlement_gate.EntitlementGate.isAllowed("crons")) {
    return;
  }
  if (!import_client.client.initialized) {
    const now = Date.now();
    const iso = new Date(now).toISOString();
    const event = {
      type: "cron_checkin",
      monitorSlug,
      status,
      timestamp: now,
      timestampIso: iso,
      clientTimestamp: iso,
      duration: options?.duration,
      ...options?.monitorName ? { monitorName: options.monitorName } : {},
      ...options?.startedAt ? { startedAt: options.startedAt } : {},
      ...options?.finishedAt ? { finishedAt: options.finishedAt } : {},
      ...options?.checkinType ? { checkinType: options.checkinType } : {},
      ...options?.scheduleType ? { scheduleType: options.scheduleType } : {},
      environment: options?.environment
    };
    const receipt = (0, import_event_pipeline.enqueueEvent)(event);
    if (!receipt.accepted) {
      (0, import_logger.getLogger)().debug("Pre-init cron check-in dropped", {
        monitorSlug,
        reason: receipt.reason
      });
    }
    return;
  }
  const subsystem = import_cron_subsystem.CronSubsystem.getInstance();
  if (subsystem) {
    subsystem.checkIn(monitorSlug, status, options);
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  captureCronCheckIn
});
