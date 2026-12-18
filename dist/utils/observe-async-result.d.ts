/**
 * Run extension callbacks in a bounded per-hook queue. Ordinary bursts wait for
 * earlier promises instead of silently losing every callback after the fourth.
 * A permanently stuck plugin retains at most four active and 1024 queued calls;
 * saturation is reported explicitly and counted for diagnostics.
 */
export declare function invokeAsyncHook(hookId: string, invoke: () => unknown, label: string, context?: Record<string, unknown>): void;
export declare function getAsyncHookStats(): {
    pending: number;
    queued: number;
    completed: number;
    overflow: number;
};
/** Drop deferred references on shutdown; settled old calls cannot start new work. */
export declare function resetAsyncHooks(): void;
/** Observe independently invoked fire-and-forget hooks, including fatal hooks. */
export declare function observeAsyncResult(result: unknown, label: string, context?: Record<string, unknown>): void;
