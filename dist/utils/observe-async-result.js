import { getLogger } from './logger.js';
const MAX_PENDING_EXTENSION_HOOKS = 4;
const pendingHookCalls = new Map();
const warnedHookIds = new Set();
/** Keep a plugin from accumulating an unbounded number of never-settling hook promises. */
export function canInvokeAsyncHook(hookId) {
    const pending = pendingHookCalls.get(hookId) ?? 0;
    if (pending < MAX_PENDING_EXTENSION_HOOKS)
        return true;
    if (!warnedHookIds.has(hookId)) {
        warnedHookIds.add(hookId);
        getLogger().warn('Skipping async extension hook because its pending-call limit was reached', {
            hookId,
            maxPending: MAX_PENDING_EXTENSION_HOOKS,
        });
    }
    return false;
}
/** Observe promise-like results from fire-and-forget extension hooks. */
export function observeAsyncResult(result, label, context = {}, hookId) {
    if (result === null || (typeof result !== 'object' && typeof result !== 'function'))
        return;
    let counted = false;
    try {
        const then = result.then;
        if (typeof then !== 'function')
            return;
        if (hookId) {
            pendingHookCalls.set(hookId, (pendingHookCalls.get(hookId) ?? 0) + 1);
            counted = true;
        }
        const release = () => {
            if (!counted || !hookId)
                return;
            counted = false;
            const pending = pendingHookCalls.get(hookId) ?? 0;
            if (pending <= 1) {
                pendingHookCalls.delete(hookId);
                warnedHookIds.delete(hookId);
            }
            else {
                pendingHookCalls.set(hookId, pending - 1);
            }
        };
        void Promise.resolve(result).then(() => release(), error => {
            try {
                getLogger().warn(`${label} rejected`, { ...context, error });
            }
            finally {
                release();
            }
        }).catch(() => undefined);
    }
    catch (error) {
        if (counted && hookId) {
            const pending = pendingHookCalls.get(hookId) ?? 0;
            if (pending <= 1) {
                pendingHookCalls.delete(hookId);
                warnedHookIds.delete(hookId);
            }
            else {
                pendingHookCalls.set(hookId, pending - 1);
            }
        }
        // A hostile or broken thenable must not escape the hook isolation boundary.
        try {
            getLogger().warn(`${label} result could not be observed`, { ...context, error });
        }
        catch {
            // Logging failures are also isolated from the host application.
        }
    }
}
