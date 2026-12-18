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
var killswitch_engine_exports = {};
__export(killswitch_engine_exports, {
  KillswitchEngine: () => KillswitchEngine
});
module.exports = __toCommonJS(killswitch_engine_exports);
var import_logger = require("../utils/logger.js");
class KillswitchEngine {
  static instance = null;
  currentState;
  handlers = /* @__PURE__ */ new Map();
  sdkDisabled = false;
  destroyed = false;
  constructor(initialState) {
    this.currentState = { ...initialState };
    this.sdkDisabled = initialState.disableSDK;
  }
  static initialize(config) {
    if (KillswitchEngine.instance) {
      KillswitchEngine.instance.destroy();
    }
    KillswitchEngine.instance = new KillswitchEngine(config);
    return KillswitchEngine.instance;
  }
  static getInstance() {
    return KillswitchEngine.instance;
  }
  /**
   * Register a subsystem's shutdown/startup handlers.
   * If the killswitch is already active, immediately shuts down the subsystem.
   */
  registerSubsystem(killswitch, handlers) {
    this.handlers.set(killswitch, handlers);
    if (this.currentState[killswitch]) {
      const logger = (0, import_logger.getLogger)();
      logger.warn(`[KillswitchEngine] ${killswitch} is active, shutting down subsystem immediately`);
      const report = (err) => {
        logger.error(
          `[KillswitchEngine] Error shutting down ${killswitch}: ${err instanceof Error ? err.message : String(err)}`
        );
      };
      try {
        void Promise.resolve(handlers.shutdown()).catch(report);
      } catch (err) {
        report(err);
      }
    }
  }
  /** Check if the SDK is globally disabled. */
  isSDKDisabled() {
    return this.sdkDisabled;
  }
  /** Check if a specific subsystem is killed. */
  isKilled(killswitch) {
    return this.currentState[killswitch];
  }
  /** Get the full killswitch state. */
  getState() {
    return { ...this.currentState };
  }
  /**
   * Handle config change event. Diffs killswitches and reacts.
   * Called by ConfigManager.onConfigChange().
   */
  async handleConfigChange(_diff, newConfig) {
    if (this.destroyed) return;
    const logger = (0, import_logger.getLogger)();
    const newKillswitches = newConfig.killswitches;
    const oldState = this.currentState;
    const killswitchKeys = [
      "disableSDK",
      "disableTracing",
      "disableMetrics",
      "disableTransport",
      "disableProfiling",
      "disableErrors",
      "disableLogs"
    ];
    for (const key of killswitchKeys) {
      const wasActive = oldState[key];
      const isActive = newKillswitches[key];
      if (wasActive === isActive) continue;
      const handlers = this.handlers.get(key);
      if (isActive && !wasActive) {
        logger.warn(`[KillswitchEngine] ACTIVATED: ${key}`);
        if (handlers) {
          try {
            await Promise.resolve(handlers.shutdown());
          } catch (err) {
            logger.error(
              `[KillswitchEngine] Error during ${key} shutdown: ${err instanceof Error ? err.message : String(err)}`
            );
          }
        }
      } else if (!isActive && wasActive) {
        logger.info(`[KillswitchEngine] DEACTIVATED: ${key} \u2014 resuming subsystem`);
        if (handlers) {
          try {
            await Promise.resolve(handlers.startup());
          } catch (err) {
            logger.error(
              `[KillswitchEngine] Error during ${key} startup: ${err instanceof Error ? err.message : String(err)}`
            );
          }
        }
      }
    }
    this.currentState = { ...newKillswitches };
    this.sdkDisabled = newKillswitches.disableSDK;
  }
  destroy() {
    this.destroyed = true;
    this.handlers.clear();
    KillswitchEngine.instance = null;
  }
  static reset() {
    if (KillswitchEngine.instance) {
      KillswitchEngine.instance.destroy();
    }
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  KillswitchEngine
});
