/**
 * Scope management — request-scoped metadata via OTel context + ALS propagation.
 *
 * Architecture:
 *   Scope data (user, tags, extra, contexts) is stored on the OpenTelemetry
 *   context using `createContextKey()`. This ensures scope is automatically
 *   propagated through AsyncLocalStorage across:
 *     - Promises / async-await
 *     - Timers (setTimeout, setInterval)
 *     - HTTP/fetch requests
 *     - Express middleware chains
 *     - Fastify hooks
 *     - Worker thread boundaries (via serialized context)
 *
 * Layered resolution:
 *   1. Request-local scope (set via `withScope()` on OTel context)
 *   2. Global scope fallback (module-level singleton)
 *
 * OTel alignment:
 *   OTel owns tracing context (spans, trace IDs). The SDK scope is a
 *   SEPARATE concern — it carries user metadata, tags, and extra context
 *   that enrich all events captured within the scope.
 *
 * Public API (Sentry-compatible):
 *   - setUser() — identify the current user
 *   - setTag() / setTags() — set filtering tags
 *   - setExtra() / setExtras() — set arbitrary context
 *   - setContext() — set named structured context
 *   - getScopeData() — snapshot all scope data
 *   - clearScope() — reset scope to initial state
 *   - withScope(fn) — run fn with an isolated, ALS-propagated scope clone
 */

import { context as otelContext, createContextKey } from '@opentelemetry/api'
import { getRequestContext } from './context.js'
import { RingBuffer } from './ring-buffer.js'
import type { Breadcrumb } from '../types/breadcrumb.js'
import { getLogger } from '../utils/logger.js'
import { SecurityScrubber } from '../processors/security-scrubber.js'
import { normalizeContextRecord, normalizeContextValue } from '../processors/normalizer.js'

const MAX_SCOPE_KEYS = 200
const MAX_SCOPE_EXTRAS = 100
const MAX_SCOPE_CONTEXTS = 20
const MAX_SCOPE_VALUE_STRING_CHARS = 16 * 1024
const MAX_SCOPE_VALUE_NODES = 500
const MAX_SCOPE_TAG_LENGTH = 1_024

// ─── OTel Context Key ───────────────────────────────────────────────────────

/**
 * Context key for scope storage on the OTel context.
 * This enables ALS propagation of scope through all async operations.
 */
const LYNKTRACE_SCOPE_KEY = createContextKey('lynktrace-sdk-scope')
const PULSE_SCOPE_KEY = createContextKey('pulse-sdk-scope')

// ─── User Interface ─────────────────────────────────────────────────────────

export interface User {
  /** Unique user identifier (email, UUID, database ID, etc.). */
  id?: string | undefined
  /** User email address. */
  email?: string | undefined
  /** Username or display name. */
  username?: string | undefined
  /** User IP address. */
  ipAddress?: string | undefined
  /** Additional user attributes. */
  data?: Record<string, unknown> | undefined
}

// ─── Scope Data ─────────────────────────────────────────────────────────────

export interface ScopeData {
  user: User | null
  tags: Record<string, string>
  extra: Record<string, unknown>
  contexts: Record<string, Record<string, unknown>>
}

// ─── Scope Manager ──────────────────────────────────────────────────────────

export class ScopeManager {
  isEmpty(): boolean {
    if (this.user) return false
    for (const _key in this.tags) return false
    for (const _key in this.extra) return false
    for (const _key in this.contexts) return false
    return true
  }

  private user: User | null = null
  private tags: Record<string, string> = Object.create(null)
  private extra: Record<string, unknown> = Object.create(null)
  private contexts: Record<string, Record<string, unknown>> = Object.create(null)

  // ─── User Identification ──────────────────────────────────────────────

  /**
   * Set the current user. This user will be attached to all subsequent events.
   * Pass null to clear the user.
   */
  setUser(user: User | null): void {
    try {
      this.user = user && typeof user === 'object' ? scrubUser(user) : null
    } catch {
      this.user = null
    }
  }

  /**
   * Get the current user.
   */
  getUser(): User | null {
    return this.user ? { ...this.user } : null
  }

  // ─── Tags ─────────────────────────────────────────────────────────────

  /**
   * Set a single tag key/value pair. Tags are string-only and used for filtering.
   */
  setTag(key: string, value: string): void {
    try {
      if (typeof key !== 'string' || !isSafeKey(key)) return
      if (!Object.prototype.hasOwnProperty.call(this.tags, key) && Object.keys(this.tags).length >= MAX_SCOPE_KEYS) return
      this.tags[key] = (typeof value === 'string' ? value : String(value ?? '')).slice(0, MAX_SCOPE_TAG_LENGTH)
    } catch {}
  }

  /**
   * Set multiple tags at once.
   */
  setTags(tags: Record<string, string>): void {
    try {
      if (!tags || typeof tags !== 'object') return
      const bounded = normalizeContextRecord(tags, MAX_SCOPE_KEYS, MAX_SCOPE_VALUE_STRING_CHARS, MAX_SCOPE_VALUE_NODES)
      let currentSize = Object.keys(this.tags).length
      for (const key in bounded) {
        if (!Object.prototype.hasOwnProperty.call(bounded, key)) continue
        const value = bounded[key]
        const exists = Object.prototype.hasOwnProperty.call(this.tags, key)
        if (isSafeKey(key) && typeof value === 'string' && (exists || currentSize < MAX_SCOPE_KEYS)) {
          this.tags[key] = value.slice(0, MAX_SCOPE_TAG_LENGTH)
          if (!exists) currentSize++
        }
      }
    } catch {}
  }

  /**
   * Remove a tag by key.
   */
  removeTag(key: string): void {
    delete this.tags[key]
  }

  /**
   * Get all current tags.
   */
  getTags(): Readonly<Record<string, string>> {
    return { ...this.tags }
  }

  // ─── Extra Context ────────────────────────────────────────────────────

  /**
   * Set a single extra context key/value. Extra can hold arbitrary data.
   */
  setExtra(key: string, value: unknown): void {
    try {
      if (typeof key !== 'string' || !isSafeKey(key)) return
      if (!Object.prototype.hasOwnProperty.call(this.extra, key) && Object.keys(this.extra).length >= MAX_SCOPE_EXTRAS) return
      this.extra[key] = normalizeContextValue(value, MAX_SCOPE_VALUE_STRING_CHARS, MAX_SCOPE_VALUE_NODES)
    } catch {}
  }

  /**
   * Set multiple extra context entries at once.
   */
  setExtras(extras: Record<string, unknown>): void {
    try {
      if (!extras || typeof extras !== 'object') return
      const bounded = normalizeContextRecord(extras, MAX_SCOPE_EXTRAS, MAX_SCOPE_VALUE_STRING_CHARS, MAX_SCOPE_VALUE_NODES)
      let currentSize = Object.keys(this.extra).length
      for (const key in bounded) {
        if (!Object.prototype.hasOwnProperty.call(bounded, key)) continue
        const exists = Object.prototype.hasOwnProperty.call(this.extra, key)
        if (isSafeKey(key) && (exists || currentSize < MAX_SCOPE_EXTRAS)) {
          this.extra[key] = bounded[key]
          if (!exists) currentSize++
        }
      }
    } catch {}
  }

  /**
   * Remove an extra context entry by key.
   */
  removeExtra(key: string): void {
    delete this.extra[key]
  }

  /**
   * Get all current extra context.
   */
  getExtras(): Readonly<Record<string, unknown>> {
    return { ...this.extra }
  }

  // ─── Named Contexts ───────────────────────────────────────────────────

  /**
   * Set a named context object. Contexts are structured data sections
   * (e.g., 'device', 'os', 'app', 'culture').
   */
  setContext(name: string, context: Record<string, unknown> | null): void {
    try {
      if (typeof name !== 'string' || !isSafeKey(name)) return
      if (context == null) {
        delete this.contexts[name]
      } else if (typeof context === 'object') {
        if (!Object.prototype.hasOwnProperty.call(this.contexts, name)
          && Object.keys(this.contexts).length >= MAX_SCOPE_CONTEXTS) return
        this.contexts[name] = normalizeContextRecord(
          context,
          MAX_SCOPE_KEYS,
          MAX_SCOPE_VALUE_STRING_CHARS,
          MAX_SCOPE_VALUE_NODES,
        )
      }
    } catch {}
  }

  /**
   * Get a named context, or all contexts if no name provided.
   */
  getContext(name?: string): Record<string, unknown> | Readonly<Record<string, Record<string, unknown>>> | null {
    if (name) {
      const ctx = this.contexts[name]
      return ctx ? { ...ctx } : null
    }
    return { ...this.contexts }
  }

  // ─── Scope Snapshot ───────────────────────────────────────────────────

  /**
   * Get a complete snapshot of all scope data.
   */
  getScopeData(): ScopeData {
    return {
      user: this.user ? { ...this.user } : null,
      tags: { ...this.tags },
      extra: { ...this.extra },
      contexts: { ...this.contexts },
    }
  }

  // ─── Clone / Isolation ────────────────────────────────────────────────

  /**
   * Clone this scope into a new ScopeManager instance.
   */
  clone(): ScopeManager {
    const cloned = new ScopeManager()
    cloned.user = this.user ? { ...this.user } : null
    cloned.tags = { ...this.tags }
    cloned.extra = { ...this.extra }
    cloned.contexts = {}
    for (const [name, ctx] of Object.entries(this.contexts)) {
      cloned.contexts[name] = { ...ctx }
    }
    return cloned
  }

  // ─── Clear ────────────────────────────────────────────────────────────

  /**
   * Reset all scope data to initial state.
   */
  clear(): void {
    this.user = null
    this.tags = {}
    this.extra = {}
    this.contexts = {}
  }
}

// ─── Global Scope Fallback ──────────────────────────────────────────────────

/**
 * Module-level global scope. Used as the fallback when no request-local
 * scope exists on the OTel context (i.e., outside any `withScope()` block
 * or request middleware).
 */
export const scopeManager = new ScopeManager()

// ─── Active Scope Resolution ────────────────────────────────────────────────

/**
 * Resolve the currently active scope.
 *
 * Resolution order:
 *   1. Request-local scope on the OTel context (set via `withScope()`)
 *   2. Global scope fallback (module-level singleton)
 *
 * This function is the single point of scope resolution for all public APIs.
 * It ensures that `setTag()`, `setUser()`, etc. mutate the correct scope
 * depending on whether they're called inside a `withScope()` block.
 */
function getActiveScope(): ScopeManager {
  const activeCtx = otelContext.active()
  const ctxScope = (activeCtx.getValue(LYNKTRACE_SCOPE_KEY) ?? activeCtx.getValue(PULSE_SCOPE_KEY)) as ScopeManager | undefined
  return ctxScope ?? scopeManager
}

// ─── Public API ─────────────────────────────────────────────────────────────

/**
 * Set the current user for all subsequent events in the active scope.
 *
 * When called inside `withScope()`, only affects the isolated scope.
 * When called outside, affects the global scope.
 *
 * @example
 * ```ts
 * setUser({ id: 'user_123', email: 'user@example.com', username: 'john' })
 * ```
 */
export function setUser(user: User | null): void {
  getActiveScope().setUser(user)
}

/**
 * Set a single tag key/value pair in the active scope.
 * @example
 * ```ts
 * setTag('environment', 'production')
 * ```
 */
export function setTag(key: string, value: string): void {
  getActiveScope().setTag(key, value)
}

/**
 * Set multiple tags at once in the active scope.
 */
export function setTags(tags: Record<string, string>): void {
  getActiveScope().setTags(tags)
}

/**
 * Remove a tag by key from the active scope.
 */
export function removeTag(key: string): void {
  getActiveScope().removeTag(key)
}

/**
 * Set a single extra context key/value in the active scope.
 */
export function setExtra(key: string, value: unknown): void {
  getActiveScope().setExtra(key, value)
}

/**
 * Set multiple extra context entries at once in the active scope.
 */
export function setExtras(extras: Record<string, unknown>): void {
  getActiveScope().setExtras(extras)
}

/**
 * Remove an extra context entry by key from the active scope.
 */
export function removeExtra(key: string): void {
  getActiveScope().removeExtra(key)
}

/**
 * Set a named context object in the active scope.
 * @example
 * ```ts
 * setContext('device', { model: 'iPhone 15', os: 'iOS 17' })
 * ```
 */
export function setContext(name: string, context: Record<string, unknown> | null): void {
  getActiveScope().setContext(name, context)
}

/**
 * Get scope data snapshot from the active scope.
 */
export function getScopeData(): ScopeData {
  return getActiveScope().getScopeData()
}

/**
 * Clear all scope data in the active scope.
 */
export function clearScope(): void {
  getActiveScope().clear()
}

/**
 * Run a function with an isolated scope clone, propagated through AsyncLocalStorage.
 *
 * The cloned scope is set on the OTel context, which means:
 *   - All async operations inside `fn` see the cloned scope
 *   - `setTag()`, `setUser()`, etc. inside `fn` mutate the clone, not the parent
 *   - `captureError()`, `captureRequest()`, etc. inside `fn` are enriched from the clone
 *   - The parent scope is NOT affected by mutations inside `fn`
 *
 * This works correctly across:
 *   - Promises / async-await
 *   - setTimeout / setInterval
 *   - HTTP requests (fetch/undici)
 *   - Express middleware chains
 *   - Fastify hooks
 *
 * @example
 * ```ts
 * withScope((scope) => {
 *   scope.setTag('operation', 'payment')
 *   captureError(error) // includes the 'operation' tag
 * })
 * // 'operation' tag is NOT visible here
 * ```
 */
export function withScope<T>(fn: (scope: ScopeManager) => T): T {
  const cloned = getActiveScope().clone()
  const ctx = otelContext.active()
    .setValue(LYNKTRACE_SCOPE_KEY, cloned)
    .setValue(PULSE_SCOPE_KEY, cloned)
  return otelContext.with(ctx, () => fn(cloned))
}

/**
 * Apply scope data to an event. Merges user, tags, extra, and contexts
 * from the active scope (request-local or global) + request context.
 *
 * Merge precedence (highest wins):
 *   1. Request context (ContextStore — per-request metadata)
 *   2. Active scope (withScope clone or global fallback)
 *   3. Event's own values (never overwritten)
 */
export function applyScopeToEvent(event: Record<string, unknown>, owned = false): Record<string, unknown> {
  const ctx = getRequestContext()
  const scope = getActiveScope()
  const scopeEmpty = scope.isEmpty()

  const enriched: Record<string, unknown> = owned ? event : { ...event }
  if (scopeEmpty && !ctx?.userId && !ctx?.tags && !ctx?.extra) return enriched

  // User: context userId takes precedence, then active scope user
  if (!enriched['user']) {
    if (ctx?.userId) {
      enriched['user'] = { id: ctx.userId }
    } else if (!scopeEmpty) {
      const scopeUser = scope.getUser()
      if (scopeUser) {
        enriched['user'] = scopeUser
      }
    }
  }

  // Tags: merge active scope tags with context tags (context wins)
  let mergedTags: Record<string, string> | undefined
  let mergedTagCount = 0
  if (!scopeEmpty) {
    const scopeTags = scope.getTags()
    for (const key in scopeTags) {
      if (!Object.prototype.hasOwnProperty.call(scopeTags, key)) continue
      if (mergedTags === undefined) mergedTags = {}
      mergedTags[key] = scopeTags[key]!
      mergedTagCount++
    }
  }
  const ctxTags = ctx?.tags
  if (ctxTags) {
    let contextTagCount = 0
    for (const key in ctxTags) {
      if (!Object.prototype.hasOwnProperty.call(ctxTags, key)) continue
      if (contextTagCount++ >= MAX_SCOPE_KEYS) break
      const value = ctxTags[key]
      if (typeof value === 'string' && isSafeKey(key)) {
        const exists = mergedTags !== undefined && Object.prototype.hasOwnProperty.call(mergedTags, key)
        if (exists || mergedTagCount < MAX_SCOPE_KEYS) {
          if (mergedTags === undefined) mergedTags = {}
          mergedTags[key] = value.length > MAX_SCOPE_TAG_LENGTH ? value.slice(0, MAX_SCOPE_TAG_LENGTH) : value
          if (!exists) mergedTagCount++
        }
      }
    }
  }
  if (mergedTags !== undefined) {
    enriched['tags'] = mergedTags
  }

  // Extra: merge active scope extra with context extra (context wins)
  // Enterprise guard: Functions and non-cloneable objects must NEVER leak into
  // event payloads (prevents DataCloneError during Worker serialization).
  let mergedExtra: Record<string, unknown> | undefined
  if (!scopeEmpty) {
    let scopeExtraCount = 0
    const scopeExtras = scope.getExtras()
    for (const key in scopeExtras) {
      if (!Object.prototype.hasOwnProperty.call(scopeExtras, key)) continue
      if (scopeExtraCount++ >= MAX_SCOPE_EXTRAS) break
      const value = scopeExtras[key]
      if (typeof value !== 'function' && typeof value !== 'symbol') {
        if (mergedExtra === undefined) mergedExtra = {}
        mergedExtra[key] = value
      }
    }
  }
  const ctxExtra = ctx?.extra
  if (ctxExtra) {
    let contextExtraCount = 0
    for (const key in ctxExtra) {
      if (!Object.prototype.hasOwnProperty.call(ctxExtra, key)) continue
      if (contextExtraCount++ >= MAX_SCOPE_EXTRAS) break
      const value = ctxExtra[key]
      if (typeof value !== 'function' && typeof value !== 'symbol') {
        if (mergedExtra === undefined) mergedExtra = {}
        mergedExtra[key] = value
      }
    }
  }
  if (mergedExtra !== undefined) {
    enriched['extra'] = mergedExtra
  }

  // Contexts: from active scope
  if (!scopeEmpty) {
    const contexts = scope.getContext() as Readonly<Record<string, Record<string, unknown>>>
    if (contexts) {
      for (const key in contexts) {
        if (Object.prototype.hasOwnProperty.call(contexts, key)) {
          enriched['contexts'] = contexts
          break
        }
      }
    }
  }

  return enriched
}

// ─── Security Helpers ───────────────────────────────────────────────────────

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

function isSafeKey(key: string): boolean {
  return key !== '__proto__' && key !== 'constructor' && key !== 'prototype'
}

function scrubUser(user: User): User {
  const scrubber = SecurityScrubber.getInstance()
  const scrub = (value: string | undefined): string | undefined => {
    if (!value) return value
    const bounded = normalizeContextValue(value, MAX_SCOPE_TAG_LENGTH, 1) as string
    if (!scrubber) return bounded
    try {
      return scrubber.scrubValue(bounded) as string
    } catch {
      return bounded
    }
  }

  return {
    id: scrub(user.id),
    email: scrub(user.email),
    username: scrub(user.username),
    ipAddress: scrub(user.ipAddress),
    data: user.data ? scrubObjectValues(user.data) : undefined,
  }
}

function scrubObjectValues(obj: Record<string, unknown>): Record<string, unknown> {
  const bounded = normalizeContextRecord(obj, MAX_SCOPE_KEYS, MAX_SCOPE_VALUE_STRING_CHARS, MAX_SCOPE_VALUE_NODES)
  const scrubber = SecurityScrubber.getInstance()
  if (!scrubber) return bounded
  try {
    return scrubber.scrubValue(bounded) as Record<string, unknown>
  } catch {
    return bounded
  }
}
