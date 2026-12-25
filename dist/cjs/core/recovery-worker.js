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
var recovery_worker_exports = {};
__export(recovery_worker_exports, {
  BackgroundRecoveryWorker: () => BackgroundRecoveryWorker,
  DEFAULT_SLOW_BASE_DELAY_MS: () => DEFAULT_SLOW_BASE_DELAY_MS,
  DEFAULT_SLOW_MAX_DELAY_MS: () => DEFAULT_SLOW_MAX_DELAY_MS,
  getDefaultBaseDelayMs: () => getDefaultBaseDelayMs
});
module.exports = __toCommonJS(recovery_worker_exports);
var import_client = require("./client.js");
var import_logger = require("../utils/logger.js");
var import_remote_config_client = require("./remote-config-client.js");
var import_config_manager = require("./config-manager.js");
var import_retry_classifier = require("./retry-classifier.js");
var import_lifecycle = require("./lifecycle.js");
var import_auto_instrument = require("../instrumentation/auto-instrument.js");
var import_queue = require("../transport/queue.js");
function getDefaultBaseDelayMs() {
  if (typeof process !== "undefined" && process.env) {
    const isProduction = process.env["NODE_ENV"] === "production" || process.env["LYNKTRACE_ENV"] === "production" || process.env["PULSE_ENV"] === "production";
    const testDelay = process.env["LYNKTRACE_TEST_RECOVERY_DELAY_MS"] ?? process.env["PULSE_TEST_RECOVERY_DELAY_MS"];
    if (!isProduction && testDelay) {
      const parsed = Number(testDelay);
      if (Number.isFinite(parsed) && parsed > 0) {
        return Math.max(10, Math.min(Math.round(parsed), 6e4));
      }
    }
  }
  return 1e3;
}
const DEFAULT_MAX_DELAY_MS = 3e5;
const DEFAULT_SLOW_BASE_DELAY_MS = 6e4;
const DEFAULT_SLOW_MAX_DELAY_MS = 6e5;
class BackgroundRecoveryWorker {
  static activeInstance = null;
  options;
  baseDelayMs;
  maxDelayMs;
  slowBaseDelayMs;
  slowMaxDelayMs;
  initialSlowBackoff;
  activateFn;
  abortController = new AbortController();
  attempt = 0;
  timer = null;
  running = false;
  stopped = false;
  constructor(options, workerOptions) {
    this.options = options;
    this.baseDelayMs = workerOptions?.baseDelayMs ?? getDefaultBaseDelayMs();
    this.maxDelayMs = workerOptions?.maxDelayMs ?? DEFAULT_MAX_DELAY_MS;
    this.slowBaseDelayMs = workerOptions?.slowBaseDelayMs ?? DEFAULT_SLOW_BASE_DELAY_MS;
    this.slowMaxDelayMs = workerOptions?.slowMaxDelayMs ?? DEFAULT_SLOW_MAX_DELAY_MS;
    this.initialSlowBackoff = workerOptions?.initialSlowBackoff === true;
    this.activateFn = workerOptions?.activateFn;
  }
  static getInstance() {
    return BackgroundRecoveryWorker.activeInstance;
  }
  static start(options, workerOptions) {
    if (BackgroundRecoveryWorker.activeInstance && !BackgroundRecoveryWorker.activeInstance.isStopped()) {
      return BackgroundRecoveryWorker.activeInstance;
    }
    const worker = new BackgroundRecoveryWorker(options, workerOptions);
    BackgroundRecoveryWorker.activeInstance = worker;
    worker.start();
    return worker;
  }
  static stop() {
    if (BackgroundRecoveryWorker.activeInstance) {
      BackgroundRecoveryWorker.activeInstance.stop();
      BackgroundRecoveryWorker.activeInstance = null;
    }
  }
  isStopped() {
    return this.stopped;
  }
  isRunning() {
    return this.running;
  }
  getAttemptCount() {
    return this.attempt;
  }
  start() {
    if (this.stopped || this.running) return;
    this.running = true;
    const logger = (0, import_logger.getLogger)();
    logger.debug("SDK entering background recovery mode.");
    this.scheduleNextAttempt(void 0, this.initialSlowBackoff);
  }
  stop() {
    if (this.stopped) return;
    this.stopped = true;
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.abortController.abort();
    if (BackgroundRecoveryWorker.activeInstance === this) {
      BackgroundRecoveryWorker.activeInstance = null;
    }
  }
  scheduleNextAttempt(retryAfterMs, slowBackoff = false) {
    if (this.stopped || (0, import_lifecycle.isSDKShuttingDown)() || import_client.client.getState() === "stopping" || import_client.client.getState() === "stopped") {
      this.stop();
      return;
    }
    const base = slowBackoff ? this.slowBaseDelayMs : this.baseDelayMs;
    const max = slowBackoff ? this.slowMaxDelayMs : this.maxDelayMs;
    let delayMs;
    if (typeof retryAfterMs === "number" && retryAfterMs > 0) {
      delayMs = Math.min(max, retryAfterMs);
    } else {
      const exponential = Math.min(
        max,
        base * Math.pow(2, this.attempt)
      );
      const jitter = 0.5 + Math.random();
      delayMs = Math.round(Math.min(max, exponential * jitter));
    }
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.executeAttempt();
    }, delayMs);
    this.timer.unref?.();
  }
  async executeAttempt() {
    if (this.stopped || (0, import_lifecycle.isSDKShuttingDown)() || import_client.client.getState() === "stopping" || import_client.client.getState() === "stopped") {
      this.stop();
      return;
    }
    this.attempt++;
    const logger = (0, import_logger.getLogger)();
    logger.info(`SDK recovery attempt #${this.attempt}.`);
    let attemptError = null;
    try {
      import_client.client.setPendingIdentity(this.options);
      const coordinator = import_client.client.singleFlightCoordinator;
      await coordinator.execute(async () => {
        if (this.abortController.signal.aborted || this.stopped || (0, import_lifecycle.isSDKShuttingDown)() || import_client.client.getState() === "stopping" || import_client.client.getState() === "stopped") {
          return void 0;
        }
        try {
          const remoteClient = new import_remote_config_client.RemoteConfigClient({
            apiKey: this.options.apiKey,
            initTimeoutMs: this.options.initTimeoutMs ?? 1e4,
            initRetries: 0
          });
          const initResponse = await remoteClient.initialize();
          if (!initResponse) {
            throw new Error("Empty init response received during recovery");
          }
          if (this.stopped || (0, import_lifecycle.isSDKShuttingDown)() || import_client.client.getState() === "stopping" || import_client.client.getState() === "stopped") {
            return void 0;
          }
          if (this.activateFn) {
            await this.activateFn(initResponse);
          }
          return import_config_manager.ConfigManager.getCurrent()?.getConfigOrNull() ?? void 0;
        } catch (err) {
          attemptError = err;
          return void 0;
        }
      });
      if (attemptError) {
        throw attemptError;
      }
      if (this.stopped || (0, import_lifecycle.isSDKShuttingDown)() || import_client.client.getState() === "stopping" || import_client.client.getState() === "stopped") {
        return;
      }
      logger.info("SDK recovery succeeded. Telemetry is now fully initialized.");
      this.stop();
    } catch (error) {
      if (this.stopped || (0, import_lifecycle.isSDKShuttingDown)() || import_client.client.getState() === "stopping" || import_client.client.getState() === "stopped") {
        return;
      }
      const decision = (0, import_retry_classifier.classifyError)(error);
      if (decision.permanent || (0, import_retry_classifier.isPermanentError)(error)) {
        logger.error("SDK initialization stopped: permanent authentication/configuration error.", {
          reason: decision.reason,
          error
        });
        this.stop();
        try {
          (0, import_auto_instrument.resetAutoInstrumentations)();
        } catch {
        }
        try {
          import_queue.eventQueue.clear();
        } catch {
        }
        if (import_client.client.getState() !== "stopping" && import_client.client.getState() !== "stopped") {
          try {
            import_client.client.setState("disabled");
          } catch {
          }
        }
        return;
      }
      this.scheduleNextAttempt(decision.retryAfterMs, decision.slowBackoff === true);
    } finally {
      import_client.client.clearPendingIdentity();
    }
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  BackgroundRecoveryWorker,
  DEFAULT_SLOW_BASE_DELAY_MS,
  DEFAULT_SLOW_MAX_DELAY_MS,
  getDefaultBaseDelayMs
});
