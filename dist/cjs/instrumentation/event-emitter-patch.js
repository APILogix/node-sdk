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
var event_emitter_patch_exports = {};
__export(event_emitter_patch_exports, {
  otelBoundEmitters: () => otelBoundEmitters,
  patchEventEmitter: () => patchEventEmitter,
  unpatchEventEmitter: () => unpatchEventEmitter
});
module.exports = __toCommonJS(event_emitter_patch_exports);
var import_api = require("@opentelemetry/api");
var import_events = require("events");
var import_logger = require("../utils/logger.js");
const PATCH_SYMBOL = /* @__PURE__ */ Symbol.for("lynktrace.event-emitter-patch.applied");
const PATCH_SYMBOL_LEGACY = /* @__PURE__ */ Symbol.for("pulse-sdk.event-emitter-patch.applied");
let originalOn = null;
let originalAddListener = null;
let originalOnce = null;
let originalPrependListener = null;
let originalPrependOnceListener = null;
const contextListenerCache = /* @__PURE__ */ new WeakMap();
const spanCleanupRegistry = /* @__PURE__ */ new WeakMap();
function registerSpanCleanup(span, slot) {
  let entry = spanCleanupRegistry.get(span);
  if (!entry) {
    entry = { hooked: false, slots: /* @__PURE__ */ new Set() };
    spanCleanupRegistry.set(span, entry);
  }
  if (entry.slots.size > 64) {
    for (const ref of entry.slots) {
      if (!ref.deref()) entry.slots.delete(ref);
    }
  }
  entry.slots.add(new WeakRef(slot));
  if (entry.hooked) return;
  const spanObj = span;
  if (typeof spanObj.end !== "function") return;
  const origEnd = spanObj.end;
  try {
    entry.hooked = true;
    const currentEntry = entry;
    spanObj.end = function contextCleanupSpanEnd(...args) {
      try {
        return origEnd.apply(this, args);
      } finally {
        for (const ref of currentEntry.slots) {
          const target = ref.deref();
          if (target) {
            target.bound = void 0;
            target.spanRef = null;
          }
        }
        currentEntry.slots.clear();
        spanCleanupRegistry.delete(span);
        try {
          spanObj.end = origEnd;
        } catch {
        }
      }
    };
  } catch {
  }
}
const otelBoundEmitters = /* @__PURE__ */ new WeakSet();
function isSpanEnded(span) {
  if (!span || typeof span !== "object") return true;
  const s = span;
  if (s.ended === true || s._ended === true) return true;
  if (typeof s.isRecording === "function" && !s.isRecording()) return true;
  return false;
}
function isGlobalOrSystemEmitter(emitter) {
  if (!emitter || typeof emitter !== "object") return false;
  if (typeof process !== "undefined" && emitter === process) {
    return true;
  }
  const name = emitter?.constructor?.name;
  if (name === "Process") return true;
  if (emitter?.isTTY !== void 0 && typeof emitter?.fd === "number") {
    return true;
  }
  return false;
}
function patchEventEmitter() {
  const g = globalThis;
  if (g[PATCH_SYMBOL] || g[PATCH_SYMBOL_LEGACY]) return;
  g[PATCH_SYMBOL] = true;
  g[PATCH_SYMBOL_LEGACY] = true;
  originalOn = import_events.EventEmitter.prototype.on;
  originalAddListener = import_events.EventEmitter.prototype.addListener;
  originalOnce = import_events.EventEmitter.prototype.once;
  originalPrependListener = import_events.EventEmitter.prototype.prependListener;
  originalPrependOnceListener = import_events.EventEmitter.prototype.prependOnceListener;
  const bind = (emitter, listener) => {
    if (typeof listener !== "function" || otelBoundEmitters.has(emitter)) {
      return listener;
    }
    const activeCtx = import_api.context.active();
    const activeSpan = import_api.trace.getSpan(activeCtx);
    if (!activeSpan || isSpanEnded(activeSpan) || isGlobalOrSystemEmitter(emitter)) {
      return listener;
    }
    let perContextCache = contextListenerCache.get(activeCtx);
    if (perContextCache) {
      const cached = perContextCache.get(listener);
      if (cached) return cached;
    } else {
      perContextCache = /* @__PURE__ */ new WeakMap();
      contextListenerCache.set(activeCtx, perContextCache);
    }
    const slot = { bound: activeCtx, spanRef: activeSpan };
    registerSpanCleanup(activeSpan, slot);
    const wrapper = function contextBoundListener(...args) {
      if (!slot.bound || isSpanEnded(slot.spanRef)) {
        slot.bound = void 0;
        slot.spanRef = null;
        return listener.apply(this, args);
      } else {
        const ctx = slot.bound;
        return ctx === import_api.context.active() ? listener.apply(this, args) : import_api.context.with(ctx, listener, this, ...args);
      }
    };
    Object.defineProperty(wrapper, "listener", { value: listener, configurable: true });
    perContextCache.set(listener, wrapper);
    return wrapper;
  };
  const bindOnce = (emitter, event, listener, prepend) => {
    if (typeof listener !== "function" || otelBoundEmitters.has(emitter)) {
      return (prepend ? originalPrependOnceListener : originalOnce).call(emitter, event, listener);
    }
    const activeCtx = import_api.context.active();
    const activeSpan = import_api.trace.getSpan(activeCtx);
    if (!activeSpan || isSpanEnded(activeSpan) || isGlobalOrSystemEmitter(emitter)) {
      return (prepend ? originalPrependOnceListener : originalOnce).call(emitter, event, listener);
    }
    const slot = { bound: activeCtx, spanRef: activeSpan };
    registerSpanCleanup(activeSpan, slot);
    const wrapper = function contextBoundOnceListener(...args) {
      this.removeListener(event, wrapper);
      const ctx = slot.bound && !isSpanEnded(slot.spanRef) ? slot.bound : void 0;
      slot.bound = void 0;
      slot.spanRef = null;
      return ctx && ctx !== import_api.context.active() ? import_api.context.with(ctx, listener, this, ...args) : listener.apply(this, args);
    };
    Object.defineProperty(wrapper, "listener", { value: listener, configurable: true });
    return (prepend ? originalPrependListener : originalOn).call(emitter, event, wrapper);
  };
  const patchedOn = function patchedOn2(event, listener) {
    return originalOn.call(this, event, bind(this, listener));
  };
  const patchedOnce = function patchedOnce2(event, listener) {
    return bindOnce(this, event, listener, false);
  };
  const patchedPrepend = function patchedPrepend2(event, listener) {
    return originalPrependListener.call(this, event, bind(this, listener));
  };
  const patchedPrependOnce = function patchedPrependOnce2(event, listener) {
    return bindOnce(this, event, listener, true);
  };
  import_events.EventEmitter.prototype.on = patchedOn;
  import_events.EventEmitter.prototype.addListener = patchedOn;
  import_events.EventEmitter.prototype.once = patchedOnce;
  import_events.EventEmitter.prototype.prependListener = patchedPrepend;
  import_events.EventEmitter.prototype.prependOnceListener = patchedPrependOnce;
  (0, import_logger.getLogger)().debug("EventEmitter context binding patch applied");
}
function unpatchEventEmitter() {
  const g = globalThis;
  if (!g[PATCH_SYMBOL] && !g[PATCH_SYMBOL_LEGACY]) return;
  if (originalOn) import_events.EventEmitter.prototype.on = originalOn;
  if (originalAddListener) import_events.EventEmitter.prototype.addListener = originalAddListener;
  if (originalOnce) import_events.EventEmitter.prototype.once = originalOnce;
  if (originalPrependListener) import_events.EventEmitter.prototype.prependListener = originalPrependListener;
  if (originalPrependOnceListener) import_events.EventEmitter.prototype.prependOnceListener = originalPrependOnceListener;
  originalOn = null;
  originalAddListener = null;
  originalOnce = null;
  originalPrependListener = null;
  originalPrependOnceListener = null;
  delete g[PATCH_SYMBOL];
  delete g[PATCH_SYMBOL_LEGACY];
  (0, import_logger.getLogger)().debug("EventEmitter context binding patch removed");
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  otelBoundEmitters,
  patchEventEmitter,
  unpatchEventEmitter
});
