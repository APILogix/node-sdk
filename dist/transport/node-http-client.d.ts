import http from 'node:http';
import https from 'node:https';
export interface NodeHttpAgents {
    readonly http: http.Agent;
    readonly https: https.Agent;
}
export interface NodeHttpRequestInit {
    readonly method: string;
    readonly headers: Record<string, string>;
    readonly body?: Uint8Array | undefined;
    readonly signal?: AbortSignal | undefined;
    readonly keepAlive?: boolean | undefined;
}
/**
 * Sends a batch HTTP/HTTPS request over built-in `node:http` / `node:https`
 * with OTel self-tracing suppression, explicit timeout/abort teardown,
 * guaranteed response draining, and a single retry on `ECONNRESET` for stale
 * reused keep-alive sockets.
 */
export declare function sendNodeHttpRequest(url: string, init: NodeHttpRequestInit, agents: NodeHttpAgents | undefined, timeoutMs: number): Promise<Response>;
/**
 * Lightweight `fetch`-compatible adapter backed by `node:http` / `node:https`.
 * Avoids triggering Node's built-in `globalThis.fetch` (`undici` + `llhttp` WASM)
 * for one-shot control-plane and cloud metadata calls.
 */
export declare function nodeHttpFetch(input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response>;
