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
var circuit_breaker_exports = {};
__export(circuit_breaker_exports, {
  CircuitBreaker: () => CircuitBreaker
});
module.exports = __toCommonJS(circuit_breaker_exports);
var import_logger = require("../utils/logger.js");
class CircuitBreaker {
  state = "CLOSED";
  consecutiveFailures = 0;
  lastFailureTime = 0;
  halfOpenProbeCount = 0;
  failureThreshold;
  resetTimeoutMs;
  halfOpenMaxProbes;
  constructor(options = {}) {
    this.failureThreshold = options.failureThreshold ?? 5;
    this.resetTimeoutMs = options.resetTimeoutMs ?? 3e4;
    this.halfOpenMaxProbes = options.halfOpenMaxProbes ?? 1;
    this.failureThreshold = Number.isFinite(options?.failureThreshold) ? Math.max(1, Math.floor(options.failureThreshold)) : 5;
    this.resetTimeoutMs = Number.isFinite(options?.resetTimeoutMs) ? Math.max(10, Math.floor(options.resetTimeoutMs)) : 3e4;
    this.halfOpenMaxProbes = Number.isFinite(options?.halfOpenMaxProbes) ? Math.max(1, Math.floor(options.halfOpenMaxProbes)) : 1;
  }
  /**
   * Check if a request should be allowed through.
   * Returns true if the circuit allows the request.
   */
  canExecute() {
    const logger = (0, import_logger.getLogger)();
    switch (this.state) {
      case "CLOSED":
        return true;
      case "OPEN": {
        if (Date.now() - this.lastFailureTime >= this.resetTimeoutMs) {
          this.transitionTo("HALF_OPEN");
          this.halfOpenProbeCount = 1;
          logger.info("Circuit breaker transitioning to HALF_OPEN for probe");
          return true;
        }
        return false;
      }
      case "HALF_OPEN":
        if (this.halfOpenProbeCount < this.halfOpenMaxProbes) {
          this.halfOpenProbeCount += 1;
          return true;
        }
        return false;
    }
  }
  /**
   * Record a successful request.
   * Resets failure count and transitions HALF_OPEN → CLOSED.
   */
  recordSuccess() {
    const logger = (0, import_logger.getLogger)();
    const previousState = this.state;
    this.consecutiveFailures = 0;
    if (this.state === "HALF_OPEN") {
      this.transitionTo("CLOSED");
      logger.info("Circuit breaker CLOSED \u2014 endpoint recovered", {
        previousState
      });
    }
  }
  /**
   * Record a failed request.
   * Increments failure count and potentially opens the circuit.
   */
  recordFailure() {
    const logger = (0, import_logger.getLogger)();
    this.consecutiveFailures += 1;
    this.lastFailureTime = Date.now();
    if (this.state === "HALF_OPEN") {
      this.transitionTo("OPEN");
      logger.warn("Circuit breaker OPEN \u2014 probe failed, endpoint still down", {
        consecutiveFailures: this.consecutiveFailures,
        resetTimeoutMs: this.resetTimeoutMs
      });
      return;
    }
    if (this.state === "CLOSED" && this.consecutiveFailures >= this.failureThreshold) {
      this.transitionTo("OPEN");
      logger.warn("Circuit breaker OPEN \u2014 failure threshold exceeded", {
        consecutiveFailures: this.consecutiveFailures,
        failureThreshold: this.failureThreshold,
        resetTimeoutMs: this.resetTimeoutMs
      });
    }
  }
  /** Get the current circuit state. */
  getState() {
    if (this.state === "OPEN" && Date.now() - this.lastFailureTime >= this.resetTimeoutMs) {
      this.transitionTo("HALF_OPEN");
      this.halfOpenProbeCount = 0;
    }
    return this.state;
  }
  /** Get current failure count. */
  getFailureCount() {
    return this.consecutiveFailures;
  }
  /** Force-reset the circuit to CLOSED state. */
  reset() {
    this.state = "CLOSED";
    this.consecutiveFailures = 0;
    this.lastFailureTime = 0;
    this.halfOpenProbeCount = 0;
  }
  transitionTo(newState) {
    this.state = newState;
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  CircuitBreaker
});
