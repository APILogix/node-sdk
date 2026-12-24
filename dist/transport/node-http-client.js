import http from 'node:http';
import https from 'node:https';
import { withTracingSuppressed } from '../utils/otel-suppress.js';
const MAX_RESPONSE_BODY_BYTES = 256 * 1024;
const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);
function toAbortError(reason) {
    if (reason instanceof Error)
        return reason;
    const err = new Error(typeof reason === 'string' ? reason : 'The operation was aborted');
    err.name = 'AbortError';
    return err;
}
function createTimeoutError(timeoutMs) {
    const err = new Error(`Transport request timed out after ${timeoutMs}ms`);
    err.name = 'AbortError';
    return err;
}
function toHeaders(raw) {
    const headers = new Headers();
    for (const [key, value] of Object.entries(raw)) {
        if (value === undefined)
            continue;
        if (Array.isArray(value)) {
            for (const item of value)
                headers.append(key, item);
        }
        else {
            headers.append(key, value);
        }
    }
    return headers;
}
function executeOnce(parsed, init, agents, timeoutMs) {
    return new Promise((resolve, reject) => {
        const signal = init.signal;
        if (signal?.aborted) {
            reject(toAbortError(signal.reason));
            return;
        }
        const isHttps = parsed.protocol === 'https:';
        const requester = isHttps ? https.request : http.request;
        const agent = init.keepAlive === false
            ? false
            : (isHttps ? agents?.https : agents?.http) ?? false;
        const method = (init.method || 'GET').toUpperCase();
        const hasBody = init.body !== undefined && init.body.byteLength > 0;
        const headers = { ...init.headers };
        const hasContentLength = Object.keys(headers).some(k => k.toLowerCase() === 'content-length');
        if (hasBody) {
            if (!hasContentLength)
                headers['Content-Length'] = String(init.body.byteLength);
        }
        else if (method !== 'GET' && method !== 'HEAD') {
            if (!hasContentLength)
                headers['Content-Length'] = '0';
        }
        let settled = false;
        let timedOut = false;
        const reqRef = {};
        const cleanup = () => {
            if (signal)
                signal.removeEventListener('abort', onAbort);
            reqRef.current?.setTimeout(0);
        };
        const fail = (err) => {
            if (settled)
                return;
            settled = true;
            cleanup();
            reject(err);
        };
        const onAbort = () => {
            const err = toAbortError(signal?.reason);
            reqRef.current?.destroy(err);
            fail(err);
        };
        const req = requester({
            protocol: parsed.protocol,
            hostname: parsed.hostname,
            port: parsed.port || undefined,
            path: `${parsed.pathname}${parsed.search}`,
            method,
            headers,
            agent,
        }, (res) => {
            const status = res.statusCode ?? 500;
            const chunks = [];
            let totalBytes = 0;
            let overflowed = false;
            res.on('data', (chunk) => {
                if (overflowed)
                    return;
                totalBytes += chunk.byteLength;
                if (totalBytes > MAX_RESPONSE_BODY_BYTES) {
                    overflowed = true;
                    chunks.length = 0;
                    // Drain remaining bytes so the keep-alive socket returns cleanly.
                    res.resume();
                    return;
                }
                chunks.push(chunk);
            });
            res.on('error', (err) => {
                res.resume();
                if (settled)
                    return;
                if (timedOut) {
                    fail(createTimeoutError(timeoutMs));
                }
                else {
                    fail(err);
                }
            });
            res.on('end', () => {
                if (settled)
                    return;
                settled = true;
                cleanup();
                const merged = overflowed || NULL_BODY_STATUSES.has(status)
                    ? null
                    : Buffer.concat(chunks, totalBytes);
                const body = merged
                    ? new Uint8Array(merged.buffer, merged.byteOffset, merged.byteLength)
                    : null;
                resolve({
                    response: new Response(body, {
                        status,
                        statusText: res.statusMessage ?? '',
                        headers: toHeaders(res.headers),
                    }),
                    reusedSocket: Boolean(req?.reusedSocket),
                });
            });
        });
        reqRef.current = req;
        if (signal)
            signal.addEventListener('abort', onAbort, { once: true });
        if (timeoutMs > 0 && Number.isFinite(timeoutMs)) {
            req.setTimeout(timeoutMs, () => {
                timedOut = true;
                const err = createTimeoutError(timeoutMs);
                req?.destroy(err);
                fail(err);
            });
        }
        req.on('error', (err) => {
            if (timedOut) {
                fail(createTimeoutError(timeoutMs));
                return;
            }
            const wrapped = err;
            if (req?.reusedSocket)
                wrapped.__reusedSocket = true;
            fail(wrapped);
        });
        if (hasBody) {
            req.end(init.body);
        }
        else {
            req.end();
        }
    });
}
/**
 * Sends a batch HTTP/HTTPS request over built-in `node:http` / `node:https`
 * with OTel self-tracing suppression, explicit timeout/abort teardown,
 * guaranteed response draining, and a single retry on `ECONNRESET` for stale
 * reused keep-alive sockets.
 */
export function sendNodeHttpRequest(url, init, agents, timeoutMs) {
    const parsed = new URL(url);
    return withTracingSuppressed(async () => {
        for (let attempt = 0; attempt < 2; attempt++) {
            try {
                const { response } = await executeOnce(parsed, init, agents, timeoutMs);
                return response;
            }
            catch (err) {
                const nodeErr = err;
                const canRetryStaleSocket = attempt === 0 &&
                    !init.signal?.aborted &&
                    nodeErr?.code === 'ECONNRESET' &&
                    Boolean(nodeErr.__reusedSocket);
                if (!canRetryStaleSocket)
                    throw err;
            }
        }
        throw new Error('Unreachable transport retry state');
    });
}
function toHeaderRecord(input) {
    const out = {};
    if (!input)
        return out;
    if (input instanceof Headers) {
        input.forEach((value, key) => { out[key] = value; });
        return out;
    }
    if (Array.isArray(input)) {
        for (const pair of input) {
            const [key, value] = pair;
            if (key !== undefined && value !== undefined)
                out[String(key)] = String(value);
        }
        return out;
    }
    for (const [key, value] of Object.entries(input)) {
        if (value !== undefined)
            out[key] = String(value);
    }
    return out;
}
function toBodyBytes(body) {
    if (body === undefined || body === null)
        return undefined;
    if (typeof body === 'string')
        return Buffer.from(body, 'utf8');
    if (body instanceof Uint8Array)
        return body;
    if (ArrayBuffer.isView(body))
        return new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
    if (body instanceof ArrayBuffer)
        return new Uint8Array(body);
    throw new TypeError('Unsupported request body type for node:http fetch adapter');
}
/**
 * Lightweight `fetch`-compatible adapter backed by `node:http` / `node:https`.
 * Avoids triggering Node's built-in `globalThis.fetch` (`undici` + `llhttp` WASM)
 * for one-shot control-plane and cloud metadata calls.
 */
export async function nodeHttpFetch(input, init) {
    const url = typeof input === 'string'
        ? input
        : input instanceof URL
            ? input.href
            : input.url;
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    const headers = toHeaderRecord(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    const body = toBodyBytes(init?.body);
    const signal = init?.signal ?? undefined;
    const response = await sendNodeHttpRequest(url, {
        method,
        headers,
        body,
        signal,
        keepAlive: false,
    }, undefined, 0);
    if (init?.redirect === 'error' && response.status >= 300 && response.status < 400) {
        void response.body?.cancel().catch(() => { });
        throw new TypeError(`Unexpected redirect response (${response.status})`);
    }
    return response;
}
