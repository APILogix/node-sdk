/** Keep a plugin from accumulating an unbounded number of never-settling hook promises. */
export declare function canInvokeAsyncHook(hookId: string): boolean;
/** Observe promise-like results from fire-and-forget extension hooks. */
export declare function observeAsyncResult(result: unknown, label: string, context?: Record<string, unknown>, hookId?: string): void;
