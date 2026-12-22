export declare function validFallback(primary: string, secondary: string): boolean;
/** A single retry under the original abort signal. Never replay quota or auth errors. */
export declare function sendWithFallback(send: typeof fetch, primary: string, secondary: string, init: RequestInit, signal: AbortSignal, budgetMs: number, expected?: number): Promise<Response>;
