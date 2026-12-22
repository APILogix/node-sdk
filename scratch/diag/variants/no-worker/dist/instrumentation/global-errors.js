/**
 * Global error handlers. Remote features/killswitches decide whether the
 * subsystem runs; implementation mechanics come from internal constants.
 *
 * On uncaughtException: captures the error and attempts to flush pending events.
 * Does NOT call process.exit — the SDK should never force-terminate the host process.
 *
 * On unhandledRejection: captures the error and continues
 * (rejections don't crash the process by default in modern Node.js).
 */
import { captureException } from "../capture/captureException.js";
import { captureMessage } from "../capture/captureMessage.js";
import { toError } from "../core/errors.js";
import { getLogger } from "../utils/logger.js";
import { ERROR_DEFAULTS } from "../constants/internal-defaults.js";
import { emergencyFlush } from "../core/lifecycle.js";
import { isOtelInstrumentationError } from "./http-lifecycle-guard.js";
import { SecurityScrubber } from "../processors/security-scrubber.js";
import { Severity } from "../types/severity.js";
import { createContextStore, withContext, getRequestContext } from "../core/context.js";
import { client } from "../core/client.js";
import { observeAsyncResult } from "../utils/observe-async-result.js";
import { ConfigManager } from "../core/config-manager.js";
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { persistentStorage } from '../storage/persistent-storage.js';
import { TransportRouter } from '../transport/transport-router.js';
import { eventQueue } from '../transport/queue.js';
let registered = false;
let isCrashing = false;
export const CAPTURED_ERROR_MARKER = Symbol.for('lynktrace.captured_error');
/** Rejections this module rethrows to preserve Node's crash semantics (already captured). */
const rethrownRejections = new WeakSet();
/**
 * Returns whether the SDK is actively executing an emergency crash flush sequence.
 */
export function isProcessCrashing() {
    return isCrashing;
}
// Store handler references for proper cleanup
let uncaughtHandler = null;
let rejectionHandler = null;
/** Error-handler mechanics read remote config.errors when provided. */
function getErrorsConfig() {
    const remoteErrors = ConfigManager.getCurrent()?.getConfig()?.errors;
    if (remoteErrors) {
        return {
            captureUnhandledRejections: remoteErrors.captureUnhandledRejections ?? ERROR_DEFAULTS.captureUnhandledRejections,
            captureUncaughtExceptions: remoteErrors.captureUncaughtExceptions ?? ERROR_DEFAULTS.captureUncaughtExceptions,
            captureConsoleErrors: remoteErrors.captureConsoleErrors ?? ERROR_DEFAULTS.captureConsoleErrors,
            stackTraceLimit: remoteErrors.stackTraceLimit ?? ERROR_DEFAULTS.stackTraceLimit,
            attachSourceContext: remoteErrors.attachSourceContext ?? ERROR_DEFAULTS.attachSourceContext,
            grouping: remoteErrors.grouping ?? ERROR_DEFAULTS.grouping,
        };
    }
    return ERROR_DEFAULTS;
}
/**
 * Register process-level error handlers based on remote config.
 *
 * Idempotent: if already registered, this is a no-op so a second call from
 * a re-init path before reset doesn't stack listeners.
 *
 * Safe-by-default semantics:
 *   - Process listeners are tracked by reference for clean removal.
 *   - console.error wrapper preserves the prior implementation so the
 *     restore path returns the slot to whatever the host had before us.
 *   - Error.stackTraceLimit is captured before override so we can restore.
 */
export function setupGlobalErrorHandlers() {
    if (registered)
        return;
    registered = true;
    const errorsConfig = getErrorsConfig();
    const logger = getLogger();
    // Note: Error.stackTraceLimit is intentionally NOT mutated globally to preserve
    // host application performance and behavior (SEC-11). Stack capture uses
    // localized V8 prepareStackTrace or caller-scoped depth limits.
    // ─── Uncaught Exception Handler ─────────────────────────────────────
    if (errorsConfig.captureUncaughtExceptions !== false) {
        uncaughtHandler = (err) => {
            // ─── Crash Storm / Re-entrancy Guard ─────────────────────────
            if (isCrashing) {
                try {
                    process.stderr.write(`[Telemetry] Secondary uncaught exception during crash flush: ${err?.stack || err?.message || err}\n`);
                }
                catch { }
                return;
            }
            isCrashing = true;
            // ─── OTel Instrumentation Lifecycle Error Filter ──────────────
            if (isOtelInstrumentationError(err)) {
                isCrashing = false;
                logger.debug('OTel instrumentation lifecycle error (non-fatal, suppressed)', {
                    error: err.message,
                    hint: 'Socket destroyed before HTTP response — known OTel race condition',
                });
                return;
            }
            // Rejections we rethrow on purpose were already captured by the rejection
            // handler. Anything else — including errors a framework captured as
            // "handled" earlier — is a real crash and must be reported as fatal.
            if (!(err && typeof err === 'object' && rethrownRejections.has(err))) {
                try {
                    const store = createContextStore('uncaught', 10, {
                        extra: { mechanism: 'uncaughtException', handled: false },
                    });
                    withContext(store, () => {
                        captureException(err, 'fatal');
                    });
                }
                catch (captureErr) {
                    try {
                        process.stderr.write(`[Telemetry] Failed to capture uncaught exception: ${captureErr}\n`);
                    }
                    catch { }
                }
            }
            // Synchronous crash durability: write crash dump and sync flush spool before async network flush
            try {
                writeCrashDumpSync(err);
            }
            catch { }
            logger.error("Uncaught exception detected — flushing telemetry before process termination", {
                error: err instanceof Error ? err.message : String(err),
                stack: err instanceof Error ? err.stack : undefined,
            });
            const clientOptions = client.options;
            // By default, terminate the process after crash flush completes.
            // If the host application registered its own uncaughtException handler,
            // allow the host to control process lifecycle (do not force exit).
            const hasHostHandler = process.listenerCount('uncaughtException') > 1;
            const shouldExit = clientOptions?.exitOnUncaughtException === true ||
                (clientOptions?.exitOnUncaughtException !== false && !hasHostHandler);
            // A host-owned uncaughtException listener retains its own exit policy.
            // Do not leak the SDK's fatal exit code into an application that elected
            // to recover and continue serving.
            if (shouldExit && (!process.exitCode || process.exitCode === 0)) {
                process.exitCode = 1;
            }
            const crashTimeoutMs = clientOptions?.crashTimeoutMs ?? 2_000;
            const onFatalError = clientOptions?.onFatalError;
            const targetExitCode = process.exitCode || 1;
            // Hard fallback timer — guarantees process exits even if emergencyFlush hangs or deadlocks
            let fallbackTimer;
            if (shouldExit) {
                fallbackTimer = setTimeout(() => {
                    try {
                        process.stderr.write('[Telemetry] Crash flush timeout reached — forcing process termination\n');
                    }
                    catch { }
                    if (typeof onFatalError === 'function') {
                        try {
                            observeAsyncResult(onFatalError(err), 'onFatalError hook failed');
                        }
                        catch { }
                    }
                    process.exit(targetExitCode);
                }, crashTimeoutMs + 500);
                fallbackTimer.unref?.();
            }
            // Execute bounded crash flush before terminating
            void (async () => {
                try {
                    await emergencyFlush(crashTimeoutMs);
                }
                catch (flushErr) {
                    try {
                        process.stderr.write(`[Telemetry] Error during crash flush: ${flushErr}\n`);
                    }
                    catch { }
                }
                finally {
                    if (fallbackTimer) {
                        clearTimeout(fallbackTimer);
                        fallbackTimer = undefined;
                    }
                    if (typeof onFatalError === 'function') {
                        try {
                            observeAsyncResult(onFatalError(err), 'onFatalError hook failed');
                        }
                        catch { }
                    }
                    if (shouldExit) {
                        // Allow libuv to process pending handle close callbacks (uv_process_endgames) on Windows
                        await new Promise(r => setTimeout(r, 200));
                        process.exit(targetExitCode);
                    }
                    else {
                        isCrashing = false;
                    }
                }
            })();
        };
        process.on("uncaughtException", uncaughtHandler);
        logger.debug('Registered uncaughtException handler');
    }
    // ─── Unhandled Rejection Handler ────────────────────────────────────
    if (errorsConfig.captureUnhandledRejections !== false) {
        rejectionHandler = (reason) => {
            const err = toError(reason);
            try {
                const store = createContextStore('unhandled', 10, {
                    extra: { mechanism: 'unhandledRejection', handled: false },
                });
                withContext(store, () => {
                    captureException(err, 'error');
                });
            }
            catch {
                // Isolated — never crash the host
            }
            // Adding an unhandledRejection listener changes Node's default behavior.
            // Reproduce the selected runtime policy only when the SDK is the sole
            // listener; explicit operator modes such as `warn` must remain intact.
            if (process.listenerCount('unhandledRejection') <= 1) {
                const mode = getUnhandledRejectionMode();
                if (mode === 'throw' || mode === 'strict') {
                    rethrownRejections.add(err);
                    setImmediate(() => { throw err; });
                }
                else if (mode === 'warn-with-error-code') {
                    process.exitCode = 1;
                }
            }
        };
        process.on("unhandledRejection", rejectionHandler);
        logger.debug('Registered unhandledRejection handler');
    }
    // ─── Console Error Wrapping ─────────────────────────────────────────
    if (errorsConfig.captureConsoleErrors) {
        wrapConsoleError();
        logger.debug('console.error wrapped for error capture');
    }
}
/**
 * Wrap console.error to generate error events for every call.
 * Marks the wrapper so we can detect it on restore and skip restoring if
 * something else wrapped on top of us.
 */
const CONSOLE_ERROR_MARKER = Symbol.for('lynktrace.global-errors.console-error-wrapper');
const CONSOLE_ERROR_MARKER_LEGACY = Symbol.for('pulse-sdk.global-errors.console-error-wrapper');
const PROCESS_WARNING_PATTERN = /^(?:\(node:\d+\)\s+)?(?:\[[A-Z0-9_-]+\]\s+)?(?:SECURITY\s+)?(?:Warning|DeprecationWarning|ExperimentalWarning):/i;
function isProcessWarning(error, message) {
    if (error && (error.name === 'Warning' || error.name === 'DeprecationWarning' || error.name === 'ExperimentalWarning')) {
        return true;
    }
    if (message && PROCESS_WARNING_PATTERN.test(message.trim())) {
        return true;
    }
    return false;
}
function getUnhandledRejectionMode() {
    const parse = (args) => {
        let selected;
        for (let i = 0; i < args.length; i++) {
            const arg = args[i] ?? '';
            const value = arg.startsWith('--unhandled-rejections=')
                ? arg.slice('--unhandled-rejections='.length)
                : arg === '--unhandled-rejections' ? args[i + 1] : undefined;
            if (value === 'strict' || value === 'throw' || value === 'warn' || value === 'warn-with-error-code' || value === 'none') {
                selected = value;
            }
        }
        return selected;
    };
    // An explicit CLI option takes precedence over NODE_OPTIONS.
    const cliMode = parse(process.execArgv);
    if (cliMode)
        return cliMode;
    const nodeOptions = process.env['NODE_OPTIONS'] ?? '';
    const envArgs = nodeOptions.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g)?.map(value => value.replace(/^['"]|['"]$/g, '')) ?? [];
    return parse(envArgs) ?? 'throw';
}
/**
 * Every console.error wrapper this module ever installed (including ones from
 * earlier init cycles that could not be unwound because something wrapped on
 * top of them). Keyed by wrapper function so re-init can recognise and reuse
 * them instead of stacking a new layer.
 */
const consoleErrorWrappers = new WeakMap();
let activeConsoleErrorWrapper = null;
function wrapConsoleError() {
    if (activeConsoleErrorWrapper)
        return;
    const current = console.error;
    const existing = consoleErrorWrappers.get(current);
    if (existing) {
        // Our own wrapper from a previous cycle is still on top: re-activate it.
        existing.active = true;
        activeConsoleErrorWrapper = current;
        return;
    }
    const state = {
        target: current,
        active: true,
    };
    const wrapped = function (...args) {
        if (!state.active || consoleErrorReentry) {
            return state.target.apply(this ?? console, args);
        }
        consoleErrorReentry = true;
        let result;
        try {
            // Always run the host's console.error first and preserve its behaviour
            // (return value, thrown errors) exactly.
            result = state.target.apply(this ?? console, args);
            // Create an error event from the console.error call
            const store = getRequestContext();
            // Scrub args before stringifying — `console.error('creds', { password })`
            // must never exfiltrate secrets into the error message. Error instances
            // pass through untouched (scrubValue would strip their non-enumerable
            // message/stack); their message/stack go through transport scrubbing.
            const scrubber = SecurityScrubber.getInstance();
            const scrubbedArgs = scrubber
                ? args.map(a => (a instanceof Error ? a : scrubber.scrubValue(a)))
                : args.map(a => (a instanceof Error ? a : '[Redacted]'));
            const error = scrubbedArgs.find(a => a instanceof Error);
            // Already captured by a framework handler (Express) — don't report twice.
            if (error && error[CAPTURED_ERROR_MARKER]) {
                return result;
            }
            // Express's final handler logs `console.error(err.stack)` — a string,
            // not the Error — for an error the error middleware already captured.
            const captured = store?.extra && store.extra.expressCapturedStack;
            if (!error && typeof captured === 'string' && args.length === 1 && args[0] === captured) {
                return result;
            }
            const message = scrubbedArgs.map(a => {
                if (a instanceof Error)
                    return a.message;
                if (typeof a === 'string')
                    return a;
                try {
                    return JSON.stringify(a);
                }
                catch {
                    return String(a);
                }
            }).join(' ');
            // Route runtime/library process warnings to captureMessage (Severity.Warning)
            // instead of logging an APM application error that taints healthy HTTP 200 requests.
            if (isProcessWarning(error, message)) {
                captureMessage(message, Severity.Warning, {
                    mechanism: 'console.error.warning',
                    warning: true,
                });
                return result;
            }
            // Label this capture without mutating the shared request store, so
            // later captures in the same request keep their own mechanism.
            captureException(error ?? new Error(message), { severity: 'error', mechanism: 'console.error', handled: true });
        }
        catch {
            // Never crash the host from console.error wrapping
        }
        finally {
            consoleErrorReentry = false;
        }
        return result;
    };
    wrapped[CONSOLE_ERROR_MARKER] = true;
    wrapped[CONSOLE_ERROR_MARKER_LEGACY] = true;
    consoleErrorWrappers.set(wrapped, state);
    activeConsoleErrorWrapper = wrapped;
    console.error = wrapped;
}
/**
 * Detach our console.error wrapper. If it is still on top, restore exactly the
 * function it wrapped. If something wrapped on top of it, it can't be removed
 * safely — turn it into a pure pass-through instead (it keeps calling its own
 * captured target, so output is never lost and nothing recurses).
 */
function unwrapConsoleError() {
    const wrapper = activeConsoleErrorWrapper;
    if (!wrapper)
        return;
    activeConsoleErrorWrapper = null;
    const state = consoleErrorWrappers.get(wrapper);
    if (!state)
        return;
    state.active = false;
    if (console.error === wrapper) {
        console.error = state.target;
        consoleErrorWrappers.delete(wrapper);
    }
}
/**
 * Re-entry guard for the console.error wrapper. Set to true while we're
 * inside `captureException` for a console.error call, prevents the SDK
 * accidentally recursing if any code inside the capture path calls
 * console.error itself.
 */
let consoleErrorReentry = false;
/**
 * Remove all SDK global error handlers and reset state.
 * Called during SDK shutdown to prevent listener leaks across reinit cycles.
 *
 * Idempotent: safe to call multiple times. Safe to call before
 * setupGlobalErrorHandlers (no-op).
 */
export function resetGlobalErrorHandlers() {
    isCrashing = false;
    if (uncaughtHandler) {
        process.removeListener("uncaughtException", uncaughtHandler);
        uncaughtHandler = null;
    }
    if (rejectionHandler) {
        process.removeListener("unhandledRejection", rejectionHandler);
        rejectionHandler = null;
    }
    unwrapConsoleError();
    registered = false;
}
/**
 * Synchronous crash dump writer for fatal paths (uncaughtException).
 * Writes crash dump file and flushes spool synchronously before async emergencyFlush.
 */
export function writeCrashDumpSync(err) {
    try {
        const rawErrorObj = err instanceof Error ? {
            name: err.name,
            message: err.message,
            stack: err.stack,
        } : (err && typeof err === 'object' ? { ...err } : { message: String(err) });
        const scrubber = SecurityScrubber.getInstance();
        const errorObj = scrubber ? scrubber.scrubValue(rawErrorObj) : rawErrorObj;
        const crashData = {
            timestamp: new Date().toISOString(),
            pid: process.pid,
            type: 'uncaughtException',
            error: errorObj,
        };
        // 1. Synchronously flush disk spool if persistent storage is initialized
        if (persistentStorage.isInitialized) {
            try {
                const router = TransportRouter.getInstance();
                const residual = router ? router.drainAllForExit() : [];
                const legacy = eventQueue.drainAll();
                persistentStorage.flushSync([...residual, ...legacy]);
            }
            catch { }
        }
        // 2. Synchronously write crash dump file (suffixed with PID to prevent collisions)
        const targetDir = persistentStorage.isInitialized && persistentStorage.directory
            ? persistentStorage.directory
            : os.tmpdir();
        const crashFileName = `lynktrace-crash-${process.pid}.json`;
        const crashFilePath = path.join(targetDir, crashFileName);
        try {
            fs.writeFileSync(crashFilePath, JSON.stringify(crashData, null, 2), { encoding: 'utf8', mode: 0o600 });
        }
        catch {
            // Fall back to os.tmpdir() if targetDir fails
            const fallbackPath = path.join(os.tmpdir(), crashFileName);
            fs.writeFileSync(fallbackPath, JSON.stringify(crashData, null, 2), { encoding: 'utf8', mode: 0o600 });
            return fallbackPath;
        }
        try {
            process.stderr.write(`[Telemetry] Synchronous crash dump written to ${crashFilePath}\n`);
        }
        catch { }
        return crashFilePath;
    }
    catch {
        return null;
    }
}
