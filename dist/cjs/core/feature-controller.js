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
var feature_controller_exports = {};
__export(feature_controller_exports, {
  FeatureController: () => FeatureController
});
module.exports = __toCommonJS(feature_controller_exports);
var import_logger = require("../utils/logger.js");
class FeatureController {
  static instance = null;
  currentFeatures;
  subsystems = /* @__PURE__ */ new Map();
  destroyed = false;
  constructor(features) {
    this.currentFeatures = { ...features };
  }
  static initialize(features) {
    if (FeatureController.instance) {
      FeatureController.instance.destroy();
    }
    FeatureController.instance = new FeatureController(features);
    return FeatureController.instance;
  }
  static getInstance() {
    return FeatureController.instance;
  }
  /** Check whether a backend-owned feature is enabled. */
  isEnabled(feature) {
    return this.currentFeatures[feature] ?? false;
  }
  /**
   * Register a subsystem with its factory and teardown functions.
   * The factory is called only if the feature is currently enabled.
   */
  async register(feature, factory, teardown) {
    const registration = {
      feature,
      factory,
      teardown,
      alive: false
    };
    this.subsystems.set(feature, registration);
    if (this.isEnabled(feature)) {
      const logger = (0, import_logger.getLogger)();
      try {
        await Promise.resolve(factory());
        registration.alive = true;
        logger.debug(`[FeatureController] Started subsystem: ${feature}`);
      } catch (err) {
        logger.error(
          `[FeatureController] Failed to start subsystem ${feature}: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    } else {
      (0, import_logger.getLogger)().debug(`[FeatureController] Skipping subsystem (disabled): ${feature}`);
    }
  }
  /**
   * Handle config change. Start/stop subsystems based on feature diffs.
   */
  async handleConfigChange(_diff, newConfig) {
    if (this.destroyed) return;
    const logger = (0, import_logger.getLogger)();
    const newFeatures = newConfig.features;
    const oldFeatures = this.currentFeatures;
    for (const [feature, registration] of this.subsystems) {
      const wasEnabled = oldFeatures[feature];
      const isEnabled = newFeatures[feature];
      if (!wasEnabled && isEnabled && !registration.alive) {
        logger.debug(`[FeatureController] Feature enabled, starting: ${feature}`);
        try {
          await Promise.resolve(registration.factory());
          registration.alive = true;
        } catch (err) {
          logger.error(
            `[FeatureController] Failed to start ${feature}: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      } else if (wasEnabled && !isEnabled && registration.alive) {
        logger.debug(`[FeatureController] Feature disabled, stopping: ${feature}`);
        try {
          await Promise.resolve(registration.teardown());
          registration.alive = false;
        } catch (err) {
          logger.error(
            `[FeatureController] Failed to stop ${feature}: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      }
    }
    this.currentFeatures = { ...newFeatures };
  }
  /** Get currently active subsystems. */
  getActiveSubsystems() {
    const active = [];
    for (const [feature, reg] of this.subsystems) {
      if (reg.alive) active.push(feature);
    }
    return active;
  }
  /** Teardown all active subsystems. */
  async teardownAll() {
    const logger = (0, import_logger.getLogger)();
    for (const [feature, registration] of this.subsystems) {
      if (registration.alive) {
        try {
          await Promise.resolve(registration.teardown());
          registration.alive = false;
          logger.debug(`[FeatureController] Stopped subsystem: ${feature}`);
        } catch (err) {
          logger.error(
            `[FeatureController] Error stopping ${feature}: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      }
    }
  }
  destroy() {
    this.destroyed = true;
    this.subsystems.clear();
    if (FeatureController.instance === this) {
      FeatureController.instance = null;
    }
  }
  static reset() {
    if (FeatureController.instance) {
      const inst = FeatureController.instance;
      FeatureController.instance = null;
      void inst.teardownAll().finally(() => {
        inst.destroy();
      });
    }
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  FeatureController
});
