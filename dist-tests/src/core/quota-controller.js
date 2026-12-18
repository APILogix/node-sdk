/**
 * QuotaController — Transport Rate-Limit & Backpressure Controller.
 *
 * Architectural Separation:
 * 1. The LynkTrace backend is the single source of truth for customer usage,
 *    monthly quotas, billing entitlement, subscription plans, and quota resets.
 * 2. The SDK does NOT maintain customer billing state or calculate usage.
 * 3. This controller is strictly a transport-level mechanism to protect the
 *    host application and backend during temporary HTTP 429 rate-limiting.
 * 4. Automatic recovery resumes normal transmission when Retry-After expires
 *    or when successful 2xx responses arrive, with zero application restarts.
 * 5. P0 fatal/crash telemetry is NEVER dropped, even under rate-limit backoff.
 */
import { EventEmitter } from 'node:events';
import { getLogger } from '../utils/logger.js';
export class QuotaController extends EventEmitter {
    static instance = null;
    state = 'QUOTA_OK';
    retryAfterMs = null;
    backoffUntilMs = null;
    routeBuckets = new Map();
    droppedEventsCount = 0;
    droppedByPriority = {
        p0_critical: 0,
        p1_error: 0,
        p2_request: 0,
        p3_low: 0,
    };
    recoveryTimer = null;
    defaultResetWindowMs;
    destroyed = false;
    constructor(options = {}) {
        super();
        this.defaultResetWindowMs = options.defaultResetWindowMs ?? 60_000;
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
    getState(route) {
        this.checkAutoRecovery(route);
        if (route) {
            if (route === 'errors')
                return 'QUOTA_OK';
            return this.routeBuckets.get(route)?.state ?? 'QUOTA_OK';
        }
        if (this.state === 'QUOTA_EXHAUSTED' || Array.from(this.routeBuckets.values()).some(b => b.state === 'QUOTA_EXHAUSTED')) {
            return 'QUOTA_EXHAUSTED';
        }
        return this.state;
    }
    isExhausted(route) {
        this.checkAutoRecovery(route);
        if (route) {
            if (route === 'errors')
                return false;
            const bucket = this.routeBuckets.get(route);
            return bucket?.state === 'QUOTA_EXHAUSTED';
        }
        return this.state === 'QUOTA_EXHAUSTED' || Array.from(this.routeBuckets.values()).some(b => b.state === 'QUOTA_EXHAUSTED');
    }
    /**
     * Determine whether an event of the given priority should be admitted
     * under current transport rate-limit conditions.
     *
     * - QUOTA_OK: admits all priorities.
     * - QUOTA_EXHAUSTED (Rate-Limited): admits P0 (fatal/crash) to guarantee delivery;
     *   sheds non-critical telemetry to protect host application memory while backend throttles.
     */
    shouldAdmit(priority, route) {
        this.checkAutoRecovery(route);
        // Never drop P0 fatal/crash telemetry even during rate-limit backoff
        if (priority === 'p0_critical') {
            return true;
        }
        const exhausted = route ? this.isExhausted(route) : this.state === 'QUOTA_EXHAUSTED';
        if (!exhausted) {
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
    inspectResponse(status, headers, route) {
        if (this.destroyed)
            return;
        const headerGetter = (name) => {
            if (!headers)
                return null;
            if (typeof headers.get === 'function') {
                return headers.get(name);
            }
            const record = headers;
            const lower = name.toLowerCase();
            for (const [key, value] of Object.entries(record)) {
                if (key.toLowerCase() === lower) {
                    if (Array.isArray(value))
                        return value[0] ?? null;
                    return typeof value === 'string' ? value : null;
                }
            }
            return null;
        };
        const retryAfterHeader = headerGetter('retry-after');
        let parsedRetryAfter = null;
        // Parse standard HTTP Retry-After if present
        if (retryAfterHeader) {
            parsedRetryAfter = parseRetryAfter(retryAfterHeader);
        }
        // Handle 429 (Too Many Requests / Ingestion Rate Limited)
        if (status === 429) {
            this.setQuotaExhausted('http_429_rate_limited', route, parsedRetryAfter);
            return;
        }
        // Handle 2xx Success: telemetry accepted by backend -> restores normal ingestion
        if (status >= 200 && status < 300) {
            this.setQuotaOk('successful_telemetry_ack', route);
        }
    }
    /**
     * Transition to rate-limited backoff state (labeled QUOTA_EXHAUSTED for backwards compatibility).
     */
    setQuotaExhausted(reason = 'rate_limited', route, retryAfter) {
        if (this.destroyed)
            return;
        const delayMs = retryAfter ?? this.defaultResetWindowMs;
        const backoffUntil = Date.now() + delayMs;
        if (route) {
            if (route === 'errors')
                return;
            let bucket = this.routeBuckets.get(route);
            if (!bucket) {
                bucket = {
                    state: 'QUOTA_OK',
                    retryAfterMs: null,
                    backoffUntilMs: null,
                    recoveryTimer: null,
                };
                this.routeBuckets.set(route, bucket);
            }
            bucket.state = 'QUOTA_EXHAUSTED';
            bucket.retryAfterMs = retryAfter ?? null;
            bucket.backoffUntilMs = backoffUntil;
            this.scheduleRouteAutoRecovery(route, bucket);
            getLogger().warn(`[QuotaController] Route '${route}' throttled (HTTP 429) — non-critical telemetry paused`, {
                route,
                reason,
                backoffUntil: new Date(backoffUntil).toISOString(),
            });
            this.emit('quota_exhausted', { route, ...this.getSnapshot() });
            return;
        }
        const previousState = this.state;
        this.state = 'QUOTA_EXHAUSTED';
        this.retryAfterMs = retryAfter ?? null;
        this.backoffUntilMs = backoffUntil;
        this.scheduleAutoRecovery();
        if (previousState !== 'QUOTA_EXHAUSTED') {
            getLogger().warn('[QuotaController] Ingestion throttled (HTTP 429) — non-critical telemetry paused for rate-limit protection', {
                reason,
                backoffUntil: new Date(this.backoffUntilMs).toISOString(),
                retryAfterMs: this.retryAfterMs,
            });
            this.emit('quota_exhausted', this.getSnapshot());
        }
    }
    /**
     * @deprecated Billing warnings are owned by the backend. Kept as no-op for backwards compatibility.
     */
    setQuotaNearLimit() {
        // No-op: SDK does not maintain customer billing warning state
    }
    /**
     * Transition to QUOTA_OK state when rate-limiting clears.
     */
    setQuotaOk(reason = 'rate_limit_restored', route) {
        if (this.destroyed)
            return;
        if (route === 'errors')
            return;
        if (route) {
            const bucket = this.routeBuckets.get(route);
            if (bucket) {
                if (bucket.recoveryTimer) {
                    clearTimeout(bucket.recoveryTimer);
                    bucket.recoveryTimer = null;
                }
                const wasExhausted = bucket.state === 'QUOTA_EXHAUSTED';
                bucket.state = 'QUOTA_OK';
                bucket.retryAfterMs = null;
                bucket.backoffUntilMs = null;
                if (wasExhausted) {
                    getLogger().info(`[QuotaController] Rate-limit backoff cleared for route '${route}'`, { route, reason });
                    this.emit('quota_reset', { route, ...this.getSnapshot() });
                }
            }
            return;
        }
        const previousState = this.state;
        this.state = 'QUOTA_OK';
        this.retryAfterMs = null;
        this.backoffUntilMs = null;
        this.clearRecoveryTimer();
        // An untagged ACK only restores the untagged bucket. Independent route
        // backoffs remain in force until their own ACK or Retry-After deadline.
        if (previousState === 'QUOTA_EXHAUSTED') {
            getLogger().info('[QuotaController] Rate-limit backoff cleared — telemetry transmission resumed automatically', {
                reason,
                droppedDuringExhaustion: this.droppedEventsCount,
            });
            this.emit('quota_reset', this.getSnapshot());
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
            isExhausted: this.state === 'QUOTA_EXHAUSTED',
        };
    }
    reset() {
        this.clearRecoveryTimer();
        for (const bucket of this.routeBuckets.values()) {
            if (bucket.recoveryTimer)
                clearTimeout(bucket.recoveryTimer);
        }
        this.routeBuckets.clear();
        this.removeAllListeners();
        this.state = 'QUOTA_OK';
        this.retryAfterMs = null;
        this.backoffUntilMs = null;
        this.droppedEventsCount = 0;
        this.droppedByPriority = {
            p0_critical: 0,
            p1_error: 0,
            p2_request: 0,
            p3_low: 0,
        };
        this.destroyed = false;
    }
    destroy() {
        this.reset();
    }
    checkAutoRecovery(route) {
        if (route) {
            const bucket = this.routeBuckets.get(route);
            if (bucket?.state === 'QUOTA_EXHAUSTED' && bucket.backoffUntilMs && Date.now() >= bucket.backoffUntilMs) {
                this.setQuotaOk('rate_limit_window_elapsed', route);
            }
            return;
        }
        if (this.state === 'QUOTA_EXHAUSTED') {
            if (this.backoffUntilMs && Date.now() >= this.backoffUntilMs) {
                this.setQuotaOk('rate_limit_window_elapsed');
            }
        }
        for (const [r, b] of this.routeBuckets.entries()) {
            if (b.state === 'QUOTA_EXHAUSTED' && b.backoffUntilMs && Date.now() >= b.backoffUntilMs) {
                this.setQuotaOk('rate_limit_window_elapsed', r);
            }
        }
    }
    scheduleRouteAutoRecovery(route, bucket) {
        if (bucket.recoveryTimer) {
            clearTimeout(bucket.recoveryTimer);
            bucket.recoveryTimer = null;
        }
        if (!bucket.backoffUntilMs)
            return;
        const delayMs = Math.max(50, bucket.backoffUntilMs - Date.now());
        bucket.recoveryTimer = setTimeout(() => {
            bucket.recoveryTimer = null;
            this.checkAutoRecovery(route);
        }, delayMs);
        bucket.recoveryTimer.unref?.();
    }
    scheduleAutoRecovery() {
        this.clearRecoveryTimer();
        if (!this.backoffUntilMs)
            return;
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
export const quotaController = QuotaController.getInstance();
// ─── Header Parsing Helpers ──────────────────────────────────────────────────
function parseRetryAfter(headerValue) {
    const trimmed = headerValue.trim();
    if (!trimmed)
        return null;
    // Format 1: Delta-seconds (e.g., "120")
    const seconds = Number(trimmed);
    if (!Number.isNaN(seconds) && seconds >= 0) {
        return Math.min(3_600_000, Math.floor(seconds * 1000));
    }
    // Format 2: HTTP date (e.g., "Wed, 21 Oct 2026 07:28:00 GMT")
    const dateMs = Date.parse(trimmed);
    if (!Number.isNaN(dateMs)) {
        const diff = dateMs - Date.now();
        return Math.max(0, Math.min(3_600_000, diff));
    }
    return null;
}
