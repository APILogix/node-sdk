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
var scope_exports = {};
__export(scope_exports, {
  ScopeManager: () => ScopeManager,
  applyScopeToEvent: () => applyScopeToEvent,
  clearScope: () => clearScope,
  getScopeData: () => getScopeData,
  removeExtra: () => removeExtra,
  removeTag: () => removeTag,
  scopeManager: () => scopeManager,
  setContext: () => setContext,
  setExtra: () => setExtra,
  setExtras: () => setExtras,
  setTag: () => setTag,
  setTags: () => setTags,
  setUser: () => setUser,
  withScope: () => withScope
});
module.exports = __toCommonJS(scope_exports);
var import_api = require("@opentelemetry/api");
var import_context = require("./context.js");
var import_ring_buffer = require("./ring-buffer.js");
var import_logger = require("../utils/logger.js");
var import_security_scrubber = require("../processors/security-scrubber.js");
var import_normalizer = require("../processors/normalizer.js");
const MAX_SCOPE_KEYS = 200;
const MAX_SCOPE_EXTRAS = 100;
const MAX_SCOPE_CONTEXTS = 20;
const MAX_SCOPE_VALUE_STRING_CHARS = 16 * 1024;
const MAX_SCOPE_VALUE_NODES = 500;
const MAX_SCOPE_TAG_LENGTH = 1024;
const LYNKTRACE_SCOPE_KEY = (0, import_api.createContextKey)("lynktrace-sdk-scope");
const PULSE_SCOPE_KEY = (0, import_api.createContextKey)("pulse-sdk-scope");
class ScopeManager {
  isEmpty() {
    if (this.user) return false;
    for (const _key in this.tags) return false;
    for (const _key in this.extra) return false;
    for (const _key in this.contexts) return false;
    return true;
  }
  user = null;
  tags = /* @__PURE__ */ Object.create(null);
  extra = /* @__PURE__ */ Object.create(null);
  contexts = /* @__PURE__ */ Object.create(null);
  // ─── User Identification ──────────────────────────────────────────────
  /**
   * Set the current user. This user will be attached to all subsequent events.
   * Pass null to clear the user.
   */
  setUser(user) {
    try {
      this.user = user && typeof user === "object" ? scrubUser(user) : null;
    } catch {
      this.user = null;
    }
  }
  /**
   * Get the current user.
   */
  getUser() {
    return this.user ? { ...this.user } : null;
  }
  // ─── Tags ─────────────────────────────────────────────────────────────
  /**
   * Set a single tag key/value pair. Tags are string-only and used for filtering.
   */
  setTag(key, value) {
    try {
      if (typeof key !== "string" || !isSafeKey(key)) return;
      if (!Object.prototype.hasOwnProperty.call(this.tags, key) && Object.keys(this.tags).length >= MAX_SCOPE_KEYS) return;
      this.tags[key] = (typeof value === "string" ? value : String(value ?? "")).slice(0, MAX_SCOPE_TAG_LENGTH);
    } catch {
    }
  }
  /**
   * Set multiple tags at once.
   */
  setTags(tags) {
    try {
      if (!tags || typeof tags !== "object") return;
      const bounded = (0, import_normalizer.normalizeContextRecord)(tags, MAX_SCOPE_KEYS, MAX_SCOPE_VALUE_STRING_CHARS, MAX_SCOPE_VALUE_NODES);
      let currentSize = Object.keys(this.tags).length;
      for (const key in bounded) {
        if (!Object.prototype.hasOwnProperty.call(bounded, key)) continue;
        const value = bounded[key];
        const exists = Object.prototype.hasOwnProperty.call(this.tags, key);
        if (isSafeKey(key) && typeof value === "string" && (exists || currentSize < MAX_SCOPE_KEYS)) {
          this.tags[key] = value.slice(0, MAX_SCOPE_TAG_LENGTH);
          if (!exists) currentSize++;
        }
      }
    } catch {
    }
  }
  /**
   * Remove a tag by key.
   */
  removeTag(key) {
    delete this.tags[key];
  }
  /**
   * Get all current tags.
   */
  getTags() {
    return { ...this.tags };
  }
  // ─── Extra Context ────────────────────────────────────────────────────
  /**
   * Set a single extra context key/value. Extra can hold arbitrary data.
   */
  setExtra(key, value) {
    try {
      if (typeof key !== "string" || !isSafeKey(key)) return;
      if (!Object.prototype.hasOwnProperty.call(this.extra, key) && Object.keys(this.extra).length >= MAX_SCOPE_EXTRAS) return;
      this.extra[key] = (0, import_normalizer.normalizeContextValue)(value, MAX_SCOPE_VALUE_STRING_CHARS, MAX_SCOPE_VALUE_NODES);
    } catch {
    }
  }
  /**
   * Set multiple extra context entries at once.
   */
  setExtras(extras) {
    try {
      if (!extras || typeof extras !== "object") return;
      const bounded = (0, import_normalizer.normalizeContextRecord)(extras, MAX_SCOPE_EXTRAS, MAX_SCOPE_VALUE_STRING_CHARS, MAX_SCOPE_VALUE_NODES);
      let currentSize = Object.keys(this.extra).length;
      for (const key in bounded) {
        if (!Object.prototype.hasOwnProperty.call(bounded, key)) continue;
        const exists = Object.prototype.hasOwnProperty.call(this.extra, key);
        if (isSafeKey(key) && (exists || currentSize < MAX_SCOPE_EXTRAS)) {
          this.extra[key] = bounded[key];
          if (!exists) currentSize++;
        }
      }
    } catch {
    }
  }
  /**
   * Remove an extra context entry by key.
   */
  removeExtra(key) {
    delete this.extra[key];
  }
  /**
   * Get all current extra context.
   */
  getExtras() {
    return { ...this.extra };
  }
  // ─── Named Contexts ───────────────────────────────────────────────────
  /**
   * Set a named context object. Contexts are structured data sections
   * (e.g., 'device', 'os', 'app', 'culture').
   */
  setContext(name, context) {
    try {
      if (typeof name !== "string" || !isSafeKey(name)) return;
      if (context == null) {
        delete this.contexts[name];
      } else if (typeof context === "object") {
        if (!Object.prototype.hasOwnProperty.call(this.contexts, name) && Object.keys(this.contexts).length >= MAX_SCOPE_CONTEXTS) return;
        this.contexts[name] = (0, import_normalizer.normalizeContextRecord)(
          context,
          MAX_SCOPE_KEYS,
          MAX_SCOPE_VALUE_STRING_CHARS,
          MAX_SCOPE_VALUE_NODES
        );
      }
    } catch {
    }
  }
  /**
   * Get a named context, or all contexts if no name provided.
   */
  getContext(name) {
    if (name) {
      const ctx = this.contexts[name];
      return ctx ? { ...ctx } : null;
    }
    return { ...this.contexts };
  }
  // ─── Scope Snapshot ───────────────────────────────────────────────────
  /**
   * Get a complete snapshot of all scope data.
   */
  getScopeData() {
    return {
      user: this.user ? { ...this.user } : null,
      tags: { ...this.tags },
      extra: { ...this.extra },
      contexts: { ...this.contexts }
    };
  }
  // ─── Clone / Isolation ────────────────────────────────────────────────
  /**
   * Clone this scope into a new ScopeManager instance.
   */
  clone() {
    const cloned = new ScopeManager();
    cloned.user = this.user ? { ...this.user } : null;
    cloned.tags = { ...this.tags };
    cloned.extra = { ...this.extra };
    cloned.contexts = {};
    for (const [name, ctx] of Object.entries(this.contexts)) {
      cloned.contexts[name] = { ...ctx };
    }
    return cloned;
  }
  // ─── Clear ────────────────────────────────────────────────────────────
  /**
   * Reset all scope data to initial state.
   */
  clear() {
    this.user = null;
    this.tags = {};
    this.extra = {};
    this.contexts = {};
  }
}
const scopeManager = new ScopeManager();
function getActiveScope() {
  const activeCtx = import_api.context.active();
  const ctxScope = activeCtx.getValue(LYNKTRACE_SCOPE_KEY) ?? activeCtx.getValue(PULSE_SCOPE_KEY);
  return ctxScope ?? scopeManager;
}
function setUser(user) {
  getActiveScope().setUser(user);
}
function setTag(key, value) {
  getActiveScope().setTag(key, value);
}
function setTags(tags) {
  getActiveScope().setTags(tags);
}
function removeTag(key) {
  getActiveScope().removeTag(key);
}
function setExtra(key, value) {
  getActiveScope().setExtra(key, value);
}
function setExtras(extras) {
  getActiveScope().setExtras(extras);
}
function removeExtra(key) {
  getActiveScope().removeExtra(key);
}
function setContext(name, context) {
  getActiveScope().setContext(name, context);
}
function getScopeData() {
  return getActiveScope().getScopeData();
}
function clearScope() {
  getActiveScope().clear();
}
function withScope(fn) {
  const cloned = getActiveScope().clone();
  const ctx = import_api.context.active().setValue(LYNKTRACE_SCOPE_KEY, cloned).setValue(PULSE_SCOPE_KEY, cloned);
  return import_api.context.with(ctx, () => fn(cloned));
}
function applyScopeToEvent(event, owned = false) {
  const ctx = (0, import_context.getRequestContext)();
  const scope = getActiveScope();
  const scopeEmpty = scope.isEmpty();
  const enriched = owned ? event : { ...event };
  if (scopeEmpty && !ctx?.userId && !ctx?.tags && !ctx?.extra) return enriched;
  if (!enriched["user"]) {
    if (ctx?.userId) {
      enriched["user"] = { id: ctx.userId };
    } else if (!scopeEmpty) {
      const scopeUser = scope.getUser();
      if (scopeUser) {
        enriched["user"] = scopeUser;
      }
    }
  }
  let mergedTags;
  let mergedTagCount = 0;
  if (!scopeEmpty) {
    const scopeTags = scope.getTags();
    for (const key in scopeTags) {
      if (!Object.prototype.hasOwnProperty.call(scopeTags, key)) continue;
      if (mergedTags === void 0) mergedTags = {};
      mergedTags[key] = scopeTags[key];
      mergedTagCount++;
    }
  }
  const ctxTags = ctx?.tags;
  if (ctxTags) {
    let contextTagCount = 0;
    for (const key in ctxTags) {
      if (!Object.prototype.hasOwnProperty.call(ctxTags, key)) continue;
      if (contextTagCount++ >= MAX_SCOPE_KEYS) break;
      const value = ctxTags[key];
      if (typeof value === "string" && isSafeKey(key)) {
        const exists = mergedTags !== void 0 && Object.prototype.hasOwnProperty.call(mergedTags, key);
        if (exists || mergedTagCount < MAX_SCOPE_KEYS) {
          if (mergedTags === void 0) mergedTags = {};
          mergedTags[key] = value.length > MAX_SCOPE_TAG_LENGTH ? value.slice(0, MAX_SCOPE_TAG_LENGTH) : value;
          if (!exists) mergedTagCount++;
        }
      }
    }
  }
  if (mergedTags !== void 0) {
    enriched["tags"] = mergedTags;
  }
  let mergedExtra;
  if (!scopeEmpty) {
    let scopeExtraCount = 0;
    const scopeExtras = scope.getExtras();
    for (const key in scopeExtras) {
      if (!Object.prototype.hasOwnProperty.call(scopeExtras, key)) continue;
      if (scopeExtraCount++ >= MAX_SCOPE_EXTRAS) break;
      const value = scopeExtras[key];
      if (typeof value !== "function" && typeof value !== "symbol") {
        if (mergedExtra === void 0) mergedExtra = {};
        mergedExtra[key] = value;
      }
    }
  }
  const ctxExtra = ctx?.extra;
  if (ctxExtra) {
    let contextExtraCount = 0;
    for (const key in ctxExtra) {
      if (!Object.prototype.hasOwnProperty.call(ctxExtra, key)) continue;
      if (contextExtraCount++ >= MAX_SCOPE_EXTRAS) break;
      const value = ctxExtra[key];
      if (typeof value !== "function" && typeof value !== "symbol") {
        if (mergedExtra === void 0) mergedExtra = {};
        mergedExtra[key] = value;
      }
    }
  }
  if (mergedExtra !== void 0) {
    enriched["extra"] = mergedExtra;
  }
  if (!scopeEmpty) {
    const contexts = scope.getContext();
    if (contexts) {
      for (const key in contexts) {
        if (Object.prototype.hasOwnProperty.call(contexts, key)) {
          enriched["contexts"] = contexts;
          break;
        }
      }
    }
  }
  return enriched;
}
const DANGEROUS_KEYS = /* @__PURE__ */ new Set(["__proto__", "constructor", "prototype"]);
function isSafeKey(key) {
  return key !== "__proto__" && key !== "constructor" && key !== "prototype";
}
function scrubUser(user) {
  const scrubber = import_security_scrubber.SecurityScrubber.getInstance();
  const scrub = (value) => {
    if (!value) return value;
    const bounded = (0, import_normalizer.normalizeContextValue)(value, MAX_SCOPE_TAG_LENGTH, 1);
    if (!scrubber) return bounded;
    try {
      return scrubber.scrubValue(bounded);
    } catch {
      return bounded;
    }
  };
  return {
    id: scrub(user.id),
    email: scrub(user.email),
    username: scrub(user.username),
    ipAddress: scrub(user.ipAddress),
    data: user.data ? scrubObjectValues(user.data) : void 0
  };
}
function scrubObjectValues(obj) {
  const bounded = (0, import_normalizer.normalizeContextRecord)(obj, MAX_SCOPE_KEYS, MAX_SCOPE_VALUE_STRING_CHARS, MAX_SCOPE_VALUE_NODES);
  const scrubber = import_security_scrubber.SecurityScrubber.getInstance();
  if (!scrubber) return bounded;
  try {
    return scrubber.scrubValue(bounded);
  } catch {
    return bounded;
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  ScopeManager,
  applyScopeToEvent,
  clearScope,
  getScopeData,
  removeExtra,
  removeTag,
  scopeManager,
  setContext,
  setExtra,
  setExtras,
  setTag,
  setTags,
  setUser,
  withScope
});
