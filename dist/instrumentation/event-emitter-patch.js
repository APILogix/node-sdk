/**
 * EventEmitter context binding — ensures event listeners preserve the
 * async context (trace ID, span, request context) that was active when
 * the listener was registered.
 *
 * Without this patch, EventEmitter listeners fire in the context of the
 * emitter, not the registrar. This causes trace IDs to detach and child
 * spans to become orphaned when EventEmitter is used inside request handlers.
 *
 * Patch is idempotent (global Symbol guard) and fully reversible.
 */
import { context as otelContext, trace } from '@opentelemetry/api';
import { EventEmitter } from 'events';
import { getLogger } from '../utils/logger.js';
const PATCH_SYMBOL = Symbol.for('lynktrace.event-emitter-patch.applied');
const PATCH_SYMBOL_LEGACY = Symbol.for('pulse-sdk.event-emitter-patch.applied');
let originalOn = null;
let originalAddListener = null;
let originalOnce = null;
let originalPrependListener = null;
let originalPrependOnceListener = null;
const contextListenerCache = new WeakMap();
const spanCleanupRegistry = new WeakMap();
function registerSpanCleanup(span, slot) {
    let entry = spanCleanupRegistry.get(span);
    if (!entry) {
        entry = { hooked: false, slots: new Set() };
        spanCleanupRegistry.set(span, entry);
    }
    if (entry.slots.size > 64) {
        for (const ref of entry.slots) {
            if (!ref.deref())
                entry.slots.delete(ref);
        }
    }
    entry.slots.add(new WeakRef(slot));
    if (entry.hooked)
        return;
    const spanObj = span;
    if (typeof spanObj.end !== 'function')
        return;
    const origEnd = spanObj.end;
    try {
        entry.hooked = true;
        const currentEntry = entry;
        spanObj.end = function contextCleanupSpanEnd(...args) {
            try {
                return origEnd.apply(this, args);
            }
            finally {
                for (const ref of currentEntry.slots) {
                    const target = ref.deref();
                    if (target) {
                        target.bound = undefined;
                        target.spanRef = null;
                    }
                }
                currentEntry.slots.clear();
                spanCleanupRegistry.delete(span);
                try {
                    spanObj.end = origEnd;
                }
                catch { }
            }
        };
    }
    catch {
        // Host/frozen span object rejected property assignment; fail open.
    }
}
// OTel binds the listener itself on these instances, including once()'s
// internal on() call. Wrapping again also interferes with listener removal.
export const otelBoundEmitters = new WeakSet();
function isSpanEnded(span) {
    if (!span || typeof span !== 'object')
        return true;
    const s = span;
    if (s.ended === true || s._ended === true)
        return true;
    if (typeof s.isRecording === 'function' && !s.isRecording())
        return true;
    return false;
}
function isGlobalOrSystemEmitter(emitter) {
    if (!emitter || typeof emitter !== 'object')
        return false;
    if (typeof process !== 'undefined' && emitter === process) {
        return true;
    }
    const name = emitter?.constructor?.name;
    if (name === 'Process')
        return true;
    if (emitter?.isTTY !== undefined && typeof emitter?.fd === 'number') {
        return true;
    }
    return false;
}
/**
 * Patch EventEmitter.prototype to automatically bind listeners to the
 * current OTel context at registration time.
 *
 * Idempotent — safe to call multiple times. Uses a global Symbol guard
 * to prevent double-patching across multiple SDK imports.
 */
export function patchEventEmitter() {
    const g = globalThis;
    if (g[PATCH_SYMBOL] || g[PATCH_SYMBOL_LEGACY])
        return;
    g[PATCH_SYMBOL] = true;
    g[PATCH_SYMBOL_LEGACY] = true;
    originalOn = EventEmitter.prototype.on;
    originalAddListener = EventEmitter.prototype.addListener;
    originalOnce = EventEmitter.prototype.once;
    originalPrependListener = EventEmitter.prototype.prependListener;
    originalPrependOnceListener = EventEmitter.prototype.prependOnceListener;
    const bind = (emitter, listener) => {
        if (typeof listener !== 'function' || otelBoundEmitters.has(emitter)) {
            return listener;
        }
        const activeCtx = otelContext.active();
        const activeSpan = trace.getSpan(activeCtx);
        if (!activeSpan || isSpanEnded(activeSpan) || isGlobalOrSystemEmitter(emitter)) {
            return listener;
        }
        let perContextCache = contextListenerCache.get(activeCtx);
        if (perContextCache) {
            const cached = perContextCache.get(listener);
            if (cached)
                return cached;
        }
        else {
            perContextCache = new WeakMap();
            contextListenerCache.set(activeCtx, perContextCache);
        }
        const slot = { bound: activeCtx, spanRef: activeSpan };
        registerSpanCleanup(activeSpan, slot);
        const wrapper = function contextBoundListener(...args) {
            if (!slot.bound || isSpanEnded(slot.spanRef)) {
                slot.bound = undefined;
                slot.spanRef = null;
                return listener.apply(this, args);
            }
            else {
                const ctx = slot.bound;
                return ctx === otelContext.active() ? listener.apply(this, args) : otelContext.with(ctx, listener, this, ...args);
            }
        };
        Object.defineProperty(wrapper, 'listener', { value: listener, configurable: true });
        perContextCache.set(listener, wrapper);
        return wrapper;
    };
    const bindOnce = (emitter, event, listener, prepend) => {
        if (typeof listener !== 'function' || otelBoundEmitters.has(emitter)) {
            return (prepend ? originalPrependOnceListener : originalOnce).call(emitter, event, listener);
        }
        const activeCtx = otelContext.active();
        const activeSpan = trace.getSpan(activeCtx);
        if (!activeSpan || isSpanEnded(activeSpan) || isGlobalOrSystemEmitter(emitter)) {
            return (prepend ? originalPrependOnceListener : originalOnce).call(emitter, event, listener);
        }
        const slot = { bound: activeCtx, spanRef: activeSpan };
        registerSpanCleanup(activeSpan, slot);
        const wrapper = function contextBoundOnceListener(...args) {
            this.removeListener(event, wrapper);
            const ctx = slot.bound && !isSpanEnded(slot.spanRef) ? slot.bound : undefined;
            slot.bound = undefined;
            slot.spanRef = null;
            return ctx && ctx !== otelContext.active() ? otelContext.with(ctx, listener, this, ...args) : listener.apply(this, args);
        };
        Object.defineProperty(wrapper, 'listener', { value: listener, configurable: true });
        return (prepend ? originalPrependListener : originalOn).call(emitter, event, wrapper);
    };
    const patchedOn = function patchedOn(event, listener) {
        return originalOn.call(this, event, bind(this, listener));
    };
    const patchedOnce = function patchedOnce(event, listener) {
        return bindOnce(this, event, listener, false);
    };
    const patchedPrepend = function patchedPrepend(event, listener) {
        return originalPrependListener.call(this, event, bind(this, listener));
    };
    const patchedPrependOnce = function patchedPrependOnce(event, listener) {
        return bindOnce(this, event, listener, true);
    };
    EventEmitter.prototype.on = patchedOn;
    EventEmitter.prototype.addListener = patchedOn;
    EventEmitter.prototype.once = patchedOnce;
    EventEmitter.prototype.prependListener = patchedPrepend;
    EventEmitter.prototype.prependOnceListener = patchedPrependOnce;
    getLogger().debug('EventEmitter context binding patch applied');
}
/**
 * Remove the EventEmitter context binding patch.
 * Restores original prototype methods.
 *
 * Idempotent — safe to call before patchEventEmitter or multiple times.
 */
export function unpatchEventEmitter() {
    const g = globalThis;
    if (!g[PATCH_SYMBOL] && !g[PATCH_SYMBOL_LEGACY])
        return;
    if (originalOn)
        EventEmitter.prototype.on = originalOn;
    if (originalAddListener)
        EventEmitter.prototype.addListener = originalAddListener;
    if (originalOnce)
        EventEmitter.prototype.once = originalOnce;
    if (originalPrependListener)
        EventEmitter.prototype.prependListener = originalPrependListener;
    if (originalPrependOnceListener)
        EventEmitter.prototype.prependOnceListener = originalPrependOnceListener;
    originalOn = null;
    originalAddListener = null;
    originalOnce = null;
    originalPrependListener = null;
    originalPrependOnceListener = null;
    delete g[PATCH_SYMBOL];
    delete g[PATCH_SYMBOL_LEGACY];
    getLogger().debug('EventEmitter context binding patch removed');
}
