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
var client_exports = {};
__export(client_exports, {
  client: () => client
});
module.exports = __toCommonJS(client_exports);
var import_node_crypto = require("node:crypto");
var import_ring_buffer = require("./ring-buffer.js");
var import_errors = require("./errors.js");
var import_config_manager = require("./config-manager.js");
var import_version = require("../constants/version.js");
var import_package_metadata = require("../utils/package-metadata.js");
var import_state = require("./state.js");
var import_single_flight = require("./single-flight.js");
class SDKClient {
  static instance;
  stateMachine = new import_state.LifecycleStateMachine();
  singleFlight = new import_single_flight.SingleFlight();
  initMetadataValue = null;
  apiKeyValue = null;
  initIdentityValue = null;
  pendingInitIdentityValue = null;
  optionsValue = null;
  pluginRegistry = [];
  eventProcessorRegistry = [];
  disabledBeforeSendHooks = /* @__PURE__ */ new WeakSet();
  metadataValue = Object.freeze({
    sdkName: import_version.SDK_NAME,
    sdkVersion: import_version.SDK_VERSION,
    applicationName: "unknown-application",
    applicationVersion: "0.0.0-unknown",
    // Bootstrap-only placeholder. The authoritative value is applied by
    // `applyRemoteIdentity()` from `config.sdk.projectId` before the SDK
    // is marked initialized — no event can transport with this placeholder.
    projectId: "unknown-project",
    environment: "production",
    release: "0.0.0-unknown"
  });
  breadcrumbBuffer = new import_ring_buffer.RingBuffer(100);
  constructor() {
  }
  static getInstance() {
    if (!SDKClient.instance) SDKClient.instance = new SDKClient();
    return SDKClient.instance;
  }
  get initialized() {
    const state = this.stateMachine.getState();
    return (state === "initialized" || state === "stopping") && import_config_manager.ConfigManager.getCurrent()?.isLive() === true;
  }
  getState() {
    return this.stateMachine.getState();
  }
  setState(nextState) {
    this.stateMachine.transition(nextState);
  }
  get remoteConfig() {
    return import_config_manager.ConfigManager.getCurrent()?.getConfigOrNull() ?? null;
  }
  get initResponse() {
    const config = this.remoteConfig;
    if (!this.initMetadataValue || !config) return null;
    return Object.freeze({ ...this.initMetadataValue, config });
  }
  get projectId() {
    return this.remoteConfig?.sdk.projectId ?? null;
  }
  get options() {
    return this.optionsValue;
  }
  get metadata() {
    return this.metadataValue;
  }
  get plugins() {
    return this.pluginRegistry;
  }
  get eventProcessors() {
    return this.eventProcessorRegistry;
  }
  get breadcrumbs() {
    return this.breadcrumbBuffer;
  }
  setOptions(options) {
    this.optionsValue = options;
    this.apiKeyValue = options.apiKey;
    this.initIdentityValue = createInitIdentity(options);
    const applicationPackage = (0, import_package_metadata.resolveApplicationPackage)(options);
    this.metadataValue = Object.freeze({
      sdkName: import_version.SDK_NAME,
      sdkVersion: import_version.SDK_VERSION,
      applicationName: applicationPackage.name,
      applicationVersion: applicationPackage.version,
      // Bootstrap-only. The validated backend identity (including
      // projectId) is applied via applyRemoteIdentity() before the SDK is
      // marked initialized.
      projectId: this.metadataValue.projectId,
      environment: "production",
      release: applicationPackage.version
    });
  }
  /**
   * Apply the authoritative identity fields from the active remote
   * configuration snapshot. `projectId` always comes exclusively from
   * `config.sdk.projectId` — never from init options, local config,
   * package.json, environment variables, or any other fallback.
   */
  applyRemoteIdentity(config) {
    this.metadataValue = Object.freeze({
      ...this.metadataValue,
      projectId: config.sdk.projectId,
      environment: config.sdk.environment,
      release: config.sdk.release
    });
  }
  markInitialized() {
    this.setState("initialized");
  }
  setInitResponse(response) {
    const { config: _config, ...metadata } = response;
    this.initMetadataValue = deepFreeze(structuredClone(metadata));
  }
  clearConfig() {
    if (this.stateMachine.canTransitionTo("recovering")) {
      this.setState("recovering");
    }
    this.initMetadataValue = null;
  }
  clear() {
    if (this.stateMachine.getState() !== "stopped") {
      this.stateMachine.reset();
    }
    this.initMetadataValue = null;
    this.apiKeyValue = null;
    this.initIdentityValue = null;
    this.pendingInitIdentityValue = null;
    this.optionsValue = null;
    this.singleFlight.reset();
    this.pluginRegistry.length = 0;
    this.eventProcessorRegistry.length = 0;
    this.disabledBeforeSendHooks = /* @__PURE__ */ new WeakSet();
    this.breadcrumbBuffer.clear();
  }
  getApiKey() {
    if (!this.apiKeyValue) throw new import_errors.SDKError("Telemetry API key missing", "SDK_API_KEY_MISSING");
    return this.apiKeyValue;
  }
  hasSameIdentity(options) {
    return this.initIdentityValue === createInitIdentity(options);
  }
  setPendingIdentity(options) {
    this.pendingInitIdentityValue = createInitIdentity(options);
  }
  clearPendingIdentity() {
    this.pendingInitIdentityValue = null;
  }
  hasSamePendingIdentity(options) {
    if (this.pendingInitIdentityValue !== null) {
      return this.pendingInitIdentityValue === createInitIdentity(options);
    }
    if (this.initIdentityValue !== null) {
      return this.initIdentityValue === createInitIdentity(options);
    }
    return false;
  }
  get singleFlightCoordinator() {
    return this.singleFlight;
  }
  setInitPromise(promise) {
    this.singleFlight.setPromise(promise);
  }
  getInitPromise() {
    return this.singleFlight.getPromise();
  }
  isInFlight() {
    return this.singleFlight.isInFlight();
  }
  registerPlugin(plugin) {
    if (this.pluginRegistry.some((existing) => existing.meta.name === plugin.meta.name)) {
      throw new import_errors.SDKError(`Plugin "${plugin.meta.name}" is already registered`, "DUPLICATE_PLUGIN", {
        pluginName: plugin.meta.name
      });
    }
    this.pluginRegistry.push(plugin);
  }
  unregisterPlugin(plugin) {
    const index = this.pluginRegistry.indexOf(plugin);
    if (index >= 0) this.pluginRegistry.splice(index, 1);
  }
  registerEventProcessor(processor) {
    this.eventProcessorRegistry.push(processor);
  }
  unregisterEventProcessor(processor) {
    const index = this.eventProcessorRegistry.indexOf(processor);
    if (index >= 0) this.eventProcessorRegistry.splice(index, 1);
  }
  isBeforeSendHookDisabled(hook) {
    return this.disabledBeforeSendHooks.has(hook);
  }
  disableBeforeSendHook(hook) {
    this.disabledBeforeSendHooks.add(hook);
  }
  initBreadcrumbs(capacity) {
    this.breadcrumbBuffer = new import_ring_buffer.RingBuffer(capacity);
  }
}
const client = SDKClient.getInstance();
function createInitIdentity(options) {
  return (0, import_node_crypto.createHash)("sha256").update(options.apiKey).digest("hex");
}
function deepFreeze(value) {
  if (value && typeof value === "object") {
    for (const nested of Object.values(value)) deepFreeze(nested);
    Object.freeze(value);
  }
  return value;
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  client
});
