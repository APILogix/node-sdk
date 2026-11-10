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
var quota_controller_exports = {};
__export(quota_controller_exports, {
  QuotaController: () => QuotaController,
  quotaController: () => quotaController
});
module.exports = __toCommonJS(quota_controller_exports);
var import_node_events = require("node:events");
var import_logger = require("../utils/logger.js");
class QuotaController extends import_node_events.EventEmitter {
  static instance = null;
  state = "QUOTA_OK";
  retryAfterMs = null;
  backoffUntilMs = null;
  droppedEventsCount = 0;
  droppedByPriority = {
    p0_critical: 0,
    p1_error: 0,
    p2_request: 0,
    p3_low: 0
  };
  recoveryTimer = null;
  defaultResetWindowMs;
  destroyed = false;
  constructor(options = {}) {
    super();
    this.defaultResetWindowMs = options.defaultResetWindowMs ?? 6e4;
  }
  static getInstance() {
    if (!QuotaController.instance) {
      QuotaController.instance = new QuotaController();
    }
    return QuotaController.instance;
  }
  static reset() {
    if (QuotaController.instance) {
      QuotaController.instance.reset();
    }
  }
  getState() {
    this.checkAutoRecovery();
    return this.state;
  }
  isExhausted() {
    this.checkAutoRecovery();
    return this.state === "QUOTA_EXHAUSTED";
  }
  /**
   * Determine whether an event of the given priority should be admitted
   * under current transport rate-limit conditions.
   *
   * - QUOTA_OK: admits all priorities.
   * - QUOTA_EXHAUSTED (Rate-Limited): admits P0 (fatal/crash) to guarantee delivery;
   *   sheds non-critical telemetry to protect host application memory while backend throttles.
   */
  shouldAdmit(priority) {
    this.checkAutoRecovery();
    if (this.state !== "QUOTA_EXHAUSTED") {
      return true;
    }
    if (priority === "p0_critical") {
      return true;
    }
    this.droppedEventsCount++;
    this.droppedByPriority[priority] = (this.droppedByPriority[priority] ?? 0) + 1;
    return false;
  }
  /**
   * Inspect HTTP response status and headers for transport rate-limiting signals.
   * Billing/usage headers (x-lynktrace-quota-*, x-pulse-quota-*) are intentionally ignored as billing
   * is owned entirely by the LynkTrace backend.
   */
  inspectResponse(status, headers) {
    if (this.destroyed) return;
    const headerGetter = (name) => {
      if (!headers) return null;
      if (typeof headers.get === "function") {
        return headers.get(name);
      }
      const record = headers;
      const lower = name.toLowerCase();
      for (const [key, value] of Object.entries(record)) {
        if (key.toLowerCase() === lower) {
          if (Array.isArray(value)) return value[0] ?? null;
          return typeof value === "string" ? value : null;
        }
      }
      return null;
    };
    const retryAfterHeader = headerGetter("retry-after");
    if (retryAfterHeader) {
      const parsed = parseRetryAfter(retryAfterHeader);
      if (parsed !== null) {
        this.retryAfterMs = parsed;
        this.backoffUntilMs = Date.now() + parsed;
      }
    }
    if (status === 429) {
      this.setQuotaExhausted("http_429_rate_limited");
      return;
    }
    if (status >= 200 && status < 300) {
      this.setQuotaOk("successful_telemetry_ack");
    }
  }
  /**
   * Transition to rate-limited backoff state (labeled QUOTA_EXHAUSTED for backwards compatibility).
   */
  setQuotaExhausted(reason = "rate_limited") {
    if (this.destroyed) return;
    const previousState = this.state;
    this.state = "QUOTA_EXHAUSTED";
    if (!this.backoffUntilMs || this.backoffUntilMs <= Date.now()) {
      const backoffDuration = this.retryAfterMs ?? this.defaultResetWindowMs;
      this.backoffUntilMs = Date.now() + backoffDuration;
    }
    this.scheduleAutoRecovery();
    if (previousState !== "QUOTA_EXHAUSTED") {
      (0, import_logger.getLogger)().warn("[QuotaController] Ingestion throttled (HTTP 429) \u2014 non-critical telemetry paused for rate-limit protection", {
        reason,
        backoffUntil: new Date(this.backoffUntilMs).toISOString(),
        retryAfterMs: this.retryAfterMs
      });
      this.emit("quota_exhausted", this.getSnapshot());
    }
  }
  /**
   * @deprecated Billing warnings are owned by the backend. Kept as no-op for backwards compatibility.
   */
  setQuotaNearLimit() {
  }
  /**
   * Transition to QUOTA_OK state when rate-limiting clears.
   */
  setQuotaOk(reason = "rate_limit_restored") {
    if (this.destroyed) return;
    const previousState = this.state;
    this.state = "QUOTA_OK";
    this.retryAfterMs = null;
    this.backoffUntilMs = null;
    this.clearRecoveryTimer();
    if (previousState === "QUOTA_EXHAUSTED") {
      (0, import_logger.getLogger)().info("[QuotaController] Rate-limit backoff cleared \u2014 telemetry transmission resumed automatically", {
        reason,
        droppedDuringExhaustion: this.droppedEventsCount
      });
      this.emit("quota_reset", this.getSnapshot());
    }
  }
  getSnapshot() {
    return {
      state: this.state,
      quotaLimit: null,
      quotaUsed: null,
      quotaRemaining: null,
      quotaResetAt: null,
      retryAfterMs: this.retryAfterMs,
      droppedEventsCount: this.droppedEventsCount,
      droppedByPriority: { ...this.droppedByPriority },
      isExhausted: this.state === "QUOTA_EXHAUSTED"
    };
  }
  reset() {
    this.clearRecoveryTimer();
    this.removeAllListeners();
    this.state = "QUOTA_OK";
    this.retryAfterMs = null;
    this.backoffUntilMs = null;
    this.droppedEventsCount = 0;
    this.droppedByPriority = {
      p0_critical: 0,
      p1_error: 0,
      p2_request: 0,
      p3_low: 0
    };
    this.destroyed = false;
  }
  destroy() {
    this.reset();
  }
  checkAutoRecovery() {
    if (this.state === "QUOTA_EXHAUSTED") {
      if (this.backoffUntilMs && Date.now() >= this.backoffUntilMs) {
        this.setQuotaOk("rate_limit_window_elapsed");
      }
    }
  }
  scheduleAutoRecovery() {
    this.clearRecoveryTimer();
    if (!this.backoffUntilMs) return;
    const delayMs = Math.max(50, this.backoffUntilMs - Date.now());
    this.recoveryTimer = setTimeout(() => {
      this.recoveryTimer = null;
      this.checkAutoRecovery();
    }, delayMs);
    this.recoveryTimer.unref?.();
  }
  clearRecoveryTimer() {
    if (this.recoveryTimer) {
      clearTimeout(this.recoveryTimer);
      this.recoveryTimer = null;
    }
  }
}
const quotaController = QuotaController.getInstance();
function parseRetryAfter(headerValue) {
  const trimmed = headerValue.trim();
  if (!trimmed) return null;
  const seconds = Number(trimmed);
  if (!Number.isNaN(seconds) && seconds >= 0) {
    return Math.min(36e5, Math.floor(seconds * 1e3));
  }
  const dateMs = Date.parse(trimmed);
  if (!Number.isNaN(dateMs)) {
    const diff = dateMs - Date.now();
    return Math.max(0, Math.min(36e5, diff));
  }
  return null;
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  QuotaController,
  quotaController
});
