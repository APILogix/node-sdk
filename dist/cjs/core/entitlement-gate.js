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
var entitlement_gate_exports = {};
__export(entitlement_gate_exports, {
  EntitlementGate: () => EntitlementGate
});
module.exports = __toCommonJS(entitlement_gate_exports);
var import_logger = require("../utils/logger.js");
class EntitlementGate {
  static instance = null;
  currentState;
  destroyed = false;
  constructor(initialState) {
    this.currentState = { ...initialState };
  }
  static initialize(entitlements) {
    if (EntitlementGate.instance) {
      EntitlementGate.instance.destroy();
    }
    EntitlementGate.instance = new EntitlementGate(entitlements);
    return EntitlementGate.instance;
  }
  static getInstance() {
    return EntitlementGate.instance;
  }
  /**
   * Check whether an optional telemetry API family is entitled.
   * Instance method — hot path, allocation-free.
   */
  isAllowed(entitlement) {
    return this.currentState[entitlement];
  }
  /**
   * Static convenience for call sites that may run before `initialize()`
   * (for bootstrap capture before a validated snapshot exists). This temporary
   * pre-init behavior preserves buffering; it is not a wire-schema default.
   */
  static isAllowed(entitlement) {
    const gate = EntitlementGate.instance;
    if (!gate || gate.destroyed) return true;
    return gate.currentState[entitlement];
  }
  /** Get the full entitlement state (defensive copy). */
  getState() {
    return { ...this.currentState };
  }
  /**
   * Handle config change event. Called by ConfigManager.onConfigChange().
   * Entitlement flips take effect immediately for new API calls; in-flight
   * spans are allowed to finish so traces stay coherent.
   */
  async handleConfigChange(_diff, newConfig) {
    if (this.destroyed) return;
    const next = { ...newConfig.entitlements };
    const logger = (0, import_logger.getLogger)();
    for (const key of Object.keys(next)) {
      if (key === "profiling") continue;
      const was = this.currentState[key];
      const is = next[key];
      if (was === is) continue;
      if (is) {
        logger.info(`[EntitlementGate] entitlement ENABLED: ${key}`);
      } else {
        logger.warn(`[EntitlementGate] entitlement REVOKED: ${key} \u2014 developer API becomes no-op`);
      }
    }
    this.currentState = next;
  }
  destroy() {
    this.destroyed = true;
    EntitlementGate.instance = null;
  }
  static reset() {
    if (EntitlementGate.instance) {
      EntitlementGate.instance.destroy();
    }
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  EntitlementGate
});
