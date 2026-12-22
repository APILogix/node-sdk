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
var session_manager_exports = {};
__export(session_manager_exports, {
  SessionManager: () => SessionManager,
  getSessionManager: () => getSessionManager,
  peekSessionManager: () => peekSessionManager,
  resetSessionManager: () => resetSessionManager
});
module.exports = __toCommonJS(session_manager_exports);
var import_uuid = require("../utils/uuid.js");
var import_time = require("../utils/time.js");
var import_logger = require("../utils/logger.js");
const DEFAULT_IDLE_TIMEOUT_MS = 30 * 60 * 1e3;
const DEFAULT_MAX_DURATION_MS = 4 * 60 * 60 * 1e3;
class SessionManager {
  currentSession = null;
  idleTimeoutMs;
  maxDurationMs;
  logger = (0, import_logger.getLogger)();
  // Session aggregates for crash-free rate
  totalSessions = 0;
  crashedSessions = 0;
  constructor(options) {
    this.idleTimeoutMs = options?.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
    this.maxDurationMs = options?.maxDurationMs ?? DEFAULT_MAX_DURATION_MS;
  }
  /**
   * Get the current session, creating a new one if none exists or the current is expired.
   */
  getSession() {
    const now = (0, import_time.epochMs)();
    if (this.currentSession && this.isExpired(this.currentSession, now)) {
      this.endSession("expired");
    }
    if (!this.currentSession) {
      this.currentSession = this.createSession(now);
      this.totalSessions += 1;
      this.logger.debug("Session started", {
        sessionId: this.currentSession.id,
        idleTimeoutMs: this.idleTimeoutMs,
        maxDurationMs: this.maxDurationMs
      });
    }
    return this.currentSession;
  }
  /**
   * Get the current session ID, or null if no session.
   */
  getSessionId() {
    return this.currentSession?.id ?? null;
  }
  /**
   * Record that an event occurred — bumps the activity timestamp and event count.
   */
  recordActivity() {
    const session = this.getSession();
    session.lastActivityAt = (0, import_time.epochMs)();
    session.eventCount += 1;
  }
  /**
   * Record that an error occurred — marks the session as crashed.
   */
  recordError() {
    const session = this.getSession();
    session.lastActivityAt = (0, import_time.epochMs)();
    session.errorCount += 1;
    if (!session.crashed) {
      session.crashed = true;
      this.crashedSessions += 1;
      this.logger.debug("Session marked as crashed", {
        sessionId: session.id,
        errorCount: session.errorCount
      });
    }
  }
  /**
   * End the current session explicitly.
   */
  endSession(reason = "explicit") {
    if (!this.currentSession) return;
    this.currentSession.status = "ended";
    this.logger.debug("Session ended", {
      sessionId: this.currentSession.id,
      reason,
      durationMs: (0, import_time.epochMs)() - this.currentSession.startedAt,
      eventCount: this.currentSession.eventCount,
      errorCount: this.currentSession.errorCount,
      crashed: this.currentSession.crashed
    });
    this.currentSession = null;
  }
  /**
   * Get the crash-free session rate (0.0 to 1.0).
   */
  getCrashFreeRate() {
    if (this.totalSessions === 0) return 1;
    return (this.totalSessions - this.crashedSessions) / this.totalSessions;
  }
  /**
   * Get session health summary for observability dashboards.
   */
  getSessionHealth() {
    const now = (0, import_time.epochMs)();
    return {
      totalSessions: this.totalSessions,
      crashedSessions: this.crashedSessions,
      crashFreeRate: this.getCrashFreeRate(),
      currentSessionId: this.currentSession?.id ?? null,
      currentSessionAge: this.currentSession ? now - this.currentSession.startedAt : null
    };
  }
  /**
   * Reset all state — for testing.
   * @internal
   */
  reset() {
    this.currentSession = null;
    this.totalSessions = 0;
    this.crashedSessions = 0;
  }
  // ─── Internal ───────────────────────────────────────────────────────────
  createSession(now) {
    return {
      id: (0, import_uuid.generateId)(),
      startedAt: now,
      lastActivityAt: now,
      eventCount: 0,
      errorCount: 0,
      crashed: false,
      status: "active"
    };
  }
  isExpired(session, now) {
    if (now - session.lastActivityAt > this.idleTimeoutMs) return true;
    if (now - session.startedAt > this.maxDurationMs) return true;
    if (session.status === "ended") return true;
    return false;
  }
}
let sessionManager = null;
function getSessionManager(options) {
  if (!sessionManager) {
    sessionManager = new SessionManager(options);
  }
  return sessionManager;
}
function peekSessionManager() {
  return sessionManager;
}
function resetSessionManager() {
  if (sessionManager) {
    try {
      sessionManager.endSession("shutdown");
    } catch {
    }
    sessionManager = null;
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  SessionManager,
  getSessionManager,
  peekSessionManager,
  resetSessionManager
});
