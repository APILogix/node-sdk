/**
 * Error capture — captures exceptions and routes them through the event pipeline.
 * Features canonical signature: captureException(error, severity?).
 */
import { toError, extractErrorCauseChain } from '../core/errors.js';
import { getLogger } from '../utils/logger.js';
import { parseStack } from '../processors/stack-parser.js';
import { generateFingerprint } from '../processors/fingerprint.js';
import { getRequestContext, getSpanId, getTraceId } from '../core/context.js';
import { captureEvent } from './captureEvent.js';
import { Severity, severityFromString } from '../types/severity.js';
import { epochMs } from '../utils/time.js';
import { KillswitchEngine } from '../core/killswitch-engine.js';
import { ERROR_DEFAULTS } from '../constants/internal-defaults.js';
import { SpanStatusCode, trace } from '@opentelemetry/api';
import { SecurityScrubber } from '../processors/security-scrubber.js';
import { classifyError } from '../core/error-classifier.js';
import { SamplingEngine } from '../core/sampling-engine.js';
import { client } from '../core/client.js';
/**
 * Capture an error/exception.
 *
 * Error capture is synchronous for minimal latency. Source map resolution
 * is deferred to the event pipeline's async processing stage.
 *
 * Remote config gates:
 *   killswitches.disableErrors → no-op
 *   sampling.errors → probabilistic drop
 *   errors.grouping.normalizePaths → strip absolute paths in fingerprint
 *
 * @param error - The error to capture (Error, string, or unknown)
 * @param severity - Optional severity level ('fatal' | 'error' | 'warning' | 'info' | 'debug') or options object with severity. Defaults to 'error'.
 */
export function captureException(error, severity) {
    const logger = getLogger();
    try {
        // ─── Killswitch Gate ──────────────────────────────────────────────
        const killswitch = KillswitchEngine.getInstance();
        if (killswitch?.isKilled('disableErrors')) {
            return; // Silently no-op when errors are killed
        }
        const normalized = toError(error);
        let severityInput = severity;
        let mechanismOverride = undefined;
        let handledOverride = undefined;
        if (typeof severity === 'object' && severity !== null) {
            if ('severity' in severity) {
                severityInput = severity.severity;
            }
            if ('mechanism' in severity && typeof severity.mechanism === 'string') {
                mechanismOverride = severity.mechanism;
            }
            if ('handled' in severity && typeof severity.handled === 'boolean') {
                handledOverride = severity.handled;
            }
        }
        const resolvedSeverity = severityInput ? severityFromString(severityInput, Severity.Error) : Severity.Error;
        let statusCode = undefined;
        let method = undefined;
        let route = undefined;
        let url = undefined;
        let mechanism = mechanismOverride ?? 'manual';
        let handled = handledOverride ?? true;
        const ctx = getRequestContext();
        // Prefer explicit statusCode/status attached to the thrown error over Express's
        // default res.statusCode (which is still 200 inside handlers before res.status() runs).
        const errRecord = normalized;
        if (typeof errRecord['statusCode'] === 'number' && Number.isFinite(errRecord['statusCode'])) {
            statusCode = errRecord['statusCode'];
        }
        else if (typeof errRecord['status'] === 'number' && Number.isFinite(errRecord['status'])) {
            statusCode = errRecord['status'];
        }
        // Automatically enrich HTTP information and mechanism/handled metadata from the active request context store if present.
        if (ctx?.extra) {
            if (statusCode === undefined) {
                if (typeof ctx.extra.getStatusCode === 'function') {
                    try {
                        const resStatus = ctx.extra.getStatusCode();
                        if (typeof resStatus === 'number' && resStatus >= 400) {
                            statusCode = resStatus;
                        }
                    }
                    catch { }
                }
                else if (typeof ctx.extra['statusCode'] === 'number') {
                    statusCode = ctx.extra['statusCode'];
                }
            }
            if (typeof ctx.extra.getMethod === 'function') {
                try {
                    method = ctx.extra.getMethod();
                }
                catch { }
            }
            if (typeof ctx.extra.getRoute === 'function') {
                try {
                    route = ctx.extra.getRoute();
                }
                catch { }
            }
            if (typeof ctx.extra.getUrl === 'function') {
                try {
                    url = ctx.extra.getUrl();
                }
                catch { }
            }
            // Explicit per-call overrides win over request-store defaults.
            if (mechanismOverride === undefined && typeof ctx.extra.mechanism === 'string' && ctx.extra.mechanism) {
                mechanism = ctx.extra.mechanism;
            }
            if (handledOverride === undefined && typeof ctx.extra.handled === 'boolean') {
                handled = ctx.extra.handled;
            }
        }
        const activeSpan = trace.getActiveSpan();
        if (activeSpan) {
            try {
                activeSpan.recordException(normalized);
                // OTel semantics: only mark span as ERROR if the exception was unhandled
                if (handled === false) {
                    activeSpan.setStatus({ code: SpanStatusCode.ERROR, message: normalized.message });
                }
            }
            catch {
                // Error capture must remain best-effort and never alter host control flow.
            }
        }
        // Centralized classification derived deterministically from source facts
        const classification = classifyError(handled, mechanism, resolvedSeverity);
        // Zero error sampling guarantees that the pipeline will reject this event.
        // Avoid materializing lazy stacks, grouping and scrubbing work on the host
        // request in that case. Keep span annotations and fatal crash bypasses.
        if (client.initialized && resolvedSeverity !== Severity.Fatal && mechanism !== 'uncaughtException' &&
            SamplingEngine.getInstance()?.shouldSampleError('').rate === 0)
            return;
        // Parse stack frames synchronously — uses V8 CallSite API when available,
        // falls back to regex for pre-serialized stacks
        // Let parseStack install its scoped V8 CallSite hook before touching the
        // lazy .stack accessor. Reading .stack first serializes message text and
        // makes injected fake frame lines indistinguishable from real frames.
        const stackFrames = parseStack(undefined, normalized);
        // ─── Path Normalization for Grouping ──────────────────────────────
        let normalizedFrames = stackFrames;
        try {
            if (ERROR_DEFAULTS.grouping.enabled && ERROR_DEFAULTS.grouping.normalizePaths) {
                normalizedFrames = stackFrames.map(frame => {
                    if (frame.filename) {
                        // Strip absolute paths to relative: /home/user/app/src/index.js → src/index.js
                        const normalized = frame.filename.replace(/^.*?[/\\](src|lib|dist|app)[/\\]/, '$1/');
                        return { ...frame, filename: normalized };
                    }
                    return frame;
                });
            }
        }
        catch {
            // Defensive — should never throw
        }
        // Generate fingerprint from normalized frames
        const fingerprint = generateFingerprint(normalized, normalizedFrames);
        // Scrub free-form error message before it leaves the process
        const scrubber = SecurityScrubber.getInstance();
        const safeMessage = scrubber ? scrubber.scrubValue(normalized.message) : normalized.message;
        const rawBreadcrumbs = ctx?.breadcrumbs.toArray() ?? [];
        const breadcrumbs = rawBreadcrumbs.length > 0
            ? (scrubber ? rawBreadcrumbs.map(b => scrubBreadcrumb(b, scrubber)) : rawBreadcrumbs)
            : undefined;
        const event = {
            type: 'error',
            message: safeMessage,
            name: normalized.name,
            stack: stackFrames, // Keep original stack for display
            fingerprint,
            severity: resolvedSeverity,
            timestamp: epochMs(),
            context: normalized.cause ? { causeChain: extractErrorCauseChain(normalized) } : {},
            mechanism,
            handled,
            classification,
            breadcrumbs,
            requestId: ctx?.requestId,
            traceId: getTraceId(),
            spanId: getSpanId(),
            ...(statusCode !== undefined ? { statusCode } : {}),
            ...(method !== undefined ? { method } : {}),
            ...(route !== undefined ? { route } : {}),
            ...(url !== undefined ? { url } : {}),
        };
        captureEvent(event);
    }
    catch (err) {
        logger.error('captureException failed', { error: err });
    }
}
function scrubBreadcrumb(breadcrumb, scrubber) {
    const safeMessage = breadcrumb.message !== undefined
        ? scrubber.scrubValue(breadcrumb.message)
        : undefined;
    const safeData = breadcrumb.data !== undefined
        ? scrubber.scrubValue(breadcrumb.data)
        : undefined;
    return {
        ...breadcrumb,
        message: safeMessage,
        data: safeData,
    };
}
