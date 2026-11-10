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
var config_applier_exports = {};
__export(config_applier_exports, {
  ConfigApplier: () => ConfigApplier
});
module.exports = __toCommonJS(config_applier_exports);
var import_config_differ = require("./config-differ.js");
var import_logger = require("../utils/logger.js");
class ConfigApplier {
  constructor(handlers) {
    this.handlers = handlers;
  }
  handlers;
  diff(previous, current) {
    return (0, import_config_differ.diffConfigs)(previous, current);
  }
  hasChanges(diff) {
    return diff.sdkChanged || diff.featuresChanged || diff.killswitchesChanged || diff.samplingChanged || diff.transportChanged || diff.privacyChanged || diff.limitsChanged || diff.instrumentationChanged || diff.entitlementsChanged || Boolean(diff.offlineQueueChanged) || Boolean(diff.metricsSectionChanged) || Boolean(diff.metricsChanged) || Boolean(diff.tracingSectionChanged) || Boolean(diff.tracingChanged);
  }
  async apply(diff, previous, current) {
    const context = { diff, previous, current };
    const work = [
      ["identity", this.handlers.identity, diff.sdkChanged],
      ["killswitches", this.handlers.killswitches, diff.killswitchesChanged],
      ["sampling", this.handlers.sampling, diff.samplingChanged],
      ["features", this.handlers.features, diff.featuresChanged],
      ["limits", this.handlers.limits, diff.limitsChanged],
      ["privacy", this.handlers.privacy, diff.privacyChanged],
      // Only the payload limit affects BatchManager construction; route queue
      // capacity lives in transport.queue, while limits.maxQueueSize bounds
      // the separate bootstrap queue.
      ["transport", this.handlers.transport, diff.transportChanged || haveTransportLimitsChanged(diff)],
      ["instrumentation", this.handlers.instrumentation, diff.instrumentationChanged || diff.privacyChanged],
      ["entitlements", this.handlers.entitlements, diff.entitlementsChanged],
      ["offlineQueue", this.handlers.offlineQueue, Boolean(diff.offlineQueueChanged)],
      ["metrics", this.handlers.metrics, Boolean(diff.metricsSectionChanged || diff.metricsChanged)],
      ["tracing", this.handlers.tracing, Boolean(diff.tracingSectionChanged || diff.tracingChanged)]
    ];
    for (const [name, handler, changed] of work) {
      if (!changed || !handler) continue;
      try {
        await handler(context);
      } catch (error) {
        (0, import_logger.getLogger)().error(`[ConfigApplier] Failed to apply ${name} configuration`, { error });
      }
    }
  }
}
function haveTransportLimitsChanged(diff) {
  return diff.changes.has("limits.maxPayloadSize");
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  ConfigApplier
});
