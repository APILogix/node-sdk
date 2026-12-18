import { getLogger } from './logger.js'
import { AsyncResource } from 'node:async_hooks'

const MAX_PENDING_EXTENSION_HOOKS = 4
const MAX_QUEUED_EXTENSION_HOOKS = 1024
const MAX_TOTAL_QUEUED_EXTENSION_HOOKS = 4096

interface HookJob {
  invoke: () => unknown
  label: string
  context: Record<string, unknown>
}

interface HookState {
  pending: number
  queue: HookJob[]
  active: boolean
  warned: boolean
}

const hookStates = new Map<string, HookState>()
let overflowCount = 0
let completedCount = 0
let queuedCount = 0

/**
 * Run extension callbacks in a bounded per-hook queue. Ordinary bursts wait for
 * earlier promises instead of silently losing every callback after the fourth.
 * A permanently stuck plugin retains at most four active and 1024 queued calls;
 * saturation is reported explicitly and counted for diagnostics.
 */
export function invokeAsyncHook(
  hookId: string,
  invoke: () => unknown,
  label: string,
  context: Record<string, unknown> = {},
): void {
  let state = hookStates.get(hookId)
  if (!state) {
    state = { pending: 0, queue: [], active: true, warned: false }
    hookStates.set(hookId, state)
  }
  const job = { invoke: AsyncResource.bind(invoke), label, context }
  if (state.pending >= MAX_PENDING_EXTENSION_HOOKS) {
    if (state.queue.length < MAX_QUEUED_EXTENSION_HOOKS && queuedCount < MAX_TOTAL_QUEUED_EXTENSION_HOOKS) {
      state.queue.push(job)
      queuedCount++
    } else {
      overflowCount++
      if (!state.warned) {
        state.warned = true
        warn('Async extension hook queue is full; callback dropped', {
          hookId, maxPending: MAX_PENDING_EXTENSION_HOOKS,
          maxQueued: MAX_QUEUED_EXTENSION_HOOKS, overflowCount,
          maxTotalQueued: MAX_TOTAL_QUEUED_EXTENSION_HOOKS,
        })
      }
    }
    return
  }
  startHook(hookId, state, job)
}

function startHook(hookId: string, state: HookState, job: HookJob): void {
  state.pending++
  const release = () => {
    state.pending--
    if (!state.active) return
    completedCount++
    const next = state.queue.shift()
    if (next) {
      queuedCount--
      startHook(hookId, state, next)
    }
    else if (state.pending === 0) hookStates.delete(hookId)
    if (state.queue.length < MAX_QUEUED_EXTENSION_HOOKS) state.warned = false
  }
  try {
    const result = job.invoke()
    const then = result != null && (typeof result === 'object' || typeof result === 'function')
      ? (result as { then?: unknown }).then : undefined
    if (typeof then !== 'function') {
      release()
      return
    }
    void Promise.resolve(result).then(
      () => release(),
      error => {
        warn(`${job.label} rejected`, { ...job.context, error })
        release()
      },
    ).catch(() => undefined)
  } catch (error) {
    warn(`${job.label} failed`, { ...job.context, error })
    release()
  }
}

export function getAsyncHookStats(): { pending: number; queued: number; completed: number; overflow: number } {
  let pending = 0
  let queued = 0
  for (const state of hookStates.values()) {
    pending += state.pending
    queued += state.queue.length
  }
  return { pending, queued, completed: completedCount, overflow: overflowCount }
}

/** Drop deferred references on shutdown; settled old calls cannot start new work. */
export function resetAsyncHooks(): void {
  for (const state of hookStates.values()) {
    state.active = false
    state.queue.length = 0
  }
  hookStates.clear()
  overflowCount = 0
  completedCount = 0
  queuedCount = 0
}

/** Observe independently invoked fire-and-forget hooks, including fatal hooks. */
export function observeAsyncResult(
  result: unknown,
  label: string,
  context: Record<string, unknown> = {},
): void {
  if (result === null || (typeof result !== 'object' && typeof result !== 'function')) return
  try {
    if (typeof (result as { then?: unknown }).then !== 'function') return
    void Promise.resolve(result).catch(error => warn(`${label} rejected`, { ...context, error }))
  } catch (error) {
    warn(`${label} result could not be observed`, { ...context, error })
  }
}

function warn(message: string, context: Record<string, unknown>): void {
  try { getLogger().warn(message, context) } catch { /* Extension isolation includes logging failures. */ }
}
