import { withTracingSuppressed } from '../utils/otel-suppress.js';
import { BACKEND_BASE_URL, logMissingIngestOriginOnce, resolveApiBaseUrl } from '../constants/defaults.js';
export { BACKEND_BASE_URL };
import { SDKError, toError } from './errors.js';
import { validateApiKey } from './api-key.js';
import { hmacSha256, sha256 } from '../utils/hash.js';
import { getLogger } from '../utils/logger.js';
import { classifyError } from './retry-classifier.js';
import { getProxyDispatcher, hasProxyForTarget } from '../utils/proxy.js';
import { nodeHttpFetch } from '../transport/node-http-client.js';
import { sendWithFallback, validFallback } from '../transport/failover.js';
const NATIVE_FETCH = globalThis.fetch;
const CONTROL_PLANE_TIMEOUT_MS = 5_000;
const INIT_TIMEOUT_MS = 10_000;
const DEFAULT_INIT_RETRIES = 2;
const MAX_INIT_RETRIES = 3;
const INIT_RETRY_BASE_DELAY_MS = 150;
const INIT_RETRY_MAX_DELAY_MS = 1_000;
const CONTROL_PLANE_PATH_PREFIX = '';
/**
 * The SDK's sole control-plane network client.
 *
 * It intentionally knows only two operations. Startup has a bounded retry for
 * transient failures; refreshes neither retry nor poll.
 */
export class RemoteConfigClient {
    apiKey;
    baseUrl;
    secondary;
    timeoutMs;
    initTimeoutMs;
    initRetries;
    hasCustomFetch;
    fetchImpl;
    constructor(options) {
        validateApiKey(options.apiKey);
        this.apiKey = options.apiKey;
        const rawBaseUrl = options.baseUrl ?? resolveApiBaseUrl();
        if (typeof rawBaseUrl === 'string' && rawBaseUrl.trim().length === 0) {
            this.baseUrl = '';
            logMissingIngestOriginOnce(msg => getLogger().error(msg));
        }
        else {
            this.baseUrl = normalizeBaseUrl(rawBaseUrl);
        }
        const alternate = process.env.LYNKTRACE_FALLBACK_ENDPOINT?.trim().replace(/\/+$/, '');
        if (alternate && validFallback(this.baseUrl, alternate))
            this.secondary = alternate;
        this.timeoutMs = options.timeoutMs ?? CONTROL_PLANE_TIMEOUT_MS;
        this.initTimeoutMs = options.initTimeoutMs ?? options.timeoutMs ?? INIT_TIMEOUT_MS;
        this.initRetries = Math.floor(Math.min(MAX_INIT_RETRIES, Math.max(0, options.initRetries ?? DEFAULT_INIT_RETRIES)));
        this.hasCustomFetch = options.fetchImpl !== undefined;
        this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    }
    /** Perform the one and only startup request. */
    async initialize(signal) {
        const payload = await this.postInitWithRetry(signal);
        const normalized = normalizeInitResponse(payload);
        if (!normalized) {
            throw new SDKError('Init response is missing project, environment, release, or complete configuration', 'INVALID_INIT_RESPONSE');
        }
        const sdk = normalized.config.sdk;
        if (!isRecord(sdk)) {
            throw new SDKError('Init response is missing config.sdk', 'INVALID_INIT_RESPONSE');
        }
        if (isRecord(payload)) {
            if (payload['projectId'] !== undefined && payload['projectId'] !== sdk['projectId']) {
                throw new SDKError('Init response identity does not match config.sdk', 'INVALID_INIT_RESPONSE');
            }
            if (payload['environment'] !== undefined && payload['environment'] !== sdk['environment']) {
                throw new SDKError('Init response identity does not match config.sdk', 'INVALID_INIT_RESPONSE');
            }
            if (payload['release'] !== undefined && payload['release'] !== sdk['release']) {
                throw new SDKError('Init response identity does not match config.sdk', 'INVALID_INIT_RESPONSE');
            }
        }
        getLogger().debug('[RemoteConfigClient] Init response accepted', {
            endpoint: '/v1/init',
            success: normalized.success,
            projectId: normalized.projectId,
            organizationId: normalized.organizationId,
            environmentId: normalized.environmentId,
            environment: normalized.environment,
            release: normalized.release,
            configRevision: normalized.configRevision,
            configHash: normalized.configHash,
        });
        return normalized;
    }
    /** Download a complete replacement snapshot after a telemetry change signal or TTL expiry. */
    async fetchLatest(currentRevision, currentHash) {
        const extraHeaders = {};
        if (currentHash) {
            extraHeaders['If-None-Match'] = currentHash;
            extraHeaders['X-Config-Hash'] = currentHash;
        }
        if (typeof currentRevision === 'number' && Number.isFinite(currentRevision)) {
            extraHeaders['X-Config-Revision'] = String(currentRevision);
        }
        const payload = await this.post('/v1/sdk-config', undefined, extraHeaders);
        if (isRecord(payload) && payload['same'] === true)
            return payload;
        // Accept either a direct config document or a small { config } envelope.
        // No partial/patch form is supported.
        if (isRecord(payload) && 'config' in payload)
            return payload['config'];
        return payload;
    }
    /**
     * Retries only transient startup failures. The configured init timeout is a
     * deadline for the entire sequence, not a timeout per attempt, so enabling
     * reliability never turns a 1.5s startup budget into a multi-second stall.
     */
    async postInitWithRetry(signal) {
        const startedAt = Date.now();
        let lastError;
        for (let attempt = 0; attempt <= this.initRetries; attempt++) {
            if (signal?.aborted)
                break;
            const elapsedMs = Date.now() - startedAt;
            const remainingMs = this.initTimeoutMs - elapsedMs;
            if (remainingMs <= 0)
                break;
            // Allocate 60% of the remaining budget to the primary attempt so cold-start
            // TLS/handshakes don't starve on attempt 1, while reserving remaining budget for retries.
            const attemptsRemaining = this.initRetries - attempt + 1;
            const attemptTimeoutMs = attemptsRemaining === 1
                ? remainingMs
                : Math.min(remainingMs, Math.max(50, Math.floor(remainingMs * 0.6)));
            try {
                return await this.post('/v1/init', attemptTimeoutMs, undefined, signal);
            }
            catch (error) {
                lastError = error;
                const decision = classifyError(error);
                if (signal?.aborted || attempt === this.initRetries || !decision.retryable || decision.slowBackoff)
                    throw error;
                const afterAttemptMs = this.initTimeoutMs - (Date.now() - startedAt);
                if (afterAttemptMs <= 1)
                    break;
                const retryAfterMs = retryAfterFrom(error);
                // Respect a server-directed retry delay when it still fits in the
                // caller's deadline. Waiting longer would make the SDK miss startup
                // readiness without providing another useful attempt.
                if (retryAfterMs !== undefined && retryAfterMs >= afterAttemptMs)
                    throw error;
                const baseExponential = Math.min(INIT_RETRY_MAX_DELAY_MS, INIT_RETRY_BASE_DELAY_MS * (2 ** attempt));
                const jitterMultiplier = 0.5 + Math.random();
                const jitteredDelay = Math.round(baseExponential * jitterMultiplier);
                const delayMs = retryAfterMs ?? Math.min(jitteredDelay, Math.max(1, Math.floor(afterAttemptMs / 2)));
                getLogger().debug('[RemoteConfigClient] Retrying transient init failure', {
                    endpoint: '/v1/init',
                    attempt: attempt + 1,
                    retryInMs: delayMs,
                    remainingMs: afterAttemptMs,
                    errorCode: error instanceof SDKError ? error.code : undefined,
                });
                await delay(delayMs, signal);
            }
        }
        if (lastError)
            throw lastError;
        throw new SDKError('Control-plane request timed out', 'NETWORK_ERROR', {
            reason: 'timeout',
            timeoutMs: this.initTimeoutMs,
        });
    }
    async post(path, timeoutOverrideMs, extraHeaders, signal) {
        const controller = new AbortController();
        const timeoutMs = timeoutOverrideMs ?? (path === '/v1/init' ? this.initTimeoutMs : this.timeoutMs);
        if (!this.baseUrl) {
            logMissingIngestOriginOnce(msg => getLogger().error(msg));
            throw new SDKError('no ingest origin configured; transport disabled', 'INVALID_URL', {
                reason: 'missing_ingest_origin',
            });
        }
        // Compute URL and signature before arming the deadline timer so any
        // synchronous URL/crypto error cannot leak the timer or reject unhandled.
        const url = `${this.baseUrl}${CONTROL_PLANE_PATH_PREFIX}${path}`;
        const requestBody = JSON.stringify({});
        const timestamp = String(Date.now());
        const requestPath = new URL(url).pathname;
        const bodyHash = sha256(requestBody);
        const signature = hmacSha256(this.apiKey, `${timestamp}:POST:${requestPath}:${bodyHash}`);
        let timer;
        let onAbort;
        const deadline = new Promise((_resolve, reject) => {
            const rejectTimeout = () => {
                reject(new SDKError('Control-plane request timed out', 'NETWORK_ERROR', { reason: 'timeout', timeoutMs }));
                controller.abort();
            };
            if (signal?.aborted) {
                rejectTimeout();
                return;
            }
            if (signal) {
                onAbort = () => {
                    if (timer)
                        clearTimeout(timer);
                    rejectTimeout();
                };
                signal.addEventListener('abort', onAbort, { once: true });
            }
            timer = setTimeout(rejectTimeout, timeoutMs);
        });
        try {
            const startedAt = Date.now();
            getLogger().debug('[RemoteConfigClient] Control-plane request started', {
                endpoint: `${CONTROL_PLANE_PATH_PREFIX}${path}`,
                url,
                method: 'POST',
            });
            // Application metadata, capabilities, versions, and local overrides are
            // not configuration inputs; the backend resolves all policy from the API key.
            const currentGlobalFetch = globalThis.fetch;
            const useNodeHttp = !this.hasCustomFetch && currentGlobalFetch === NATIVE_FETCH;
            const sendImpl = useNodeHttp
                ? (input, reqInit) => {
                    const target = String(input);
                    if (hasProxyForTarget(target)) {
                        const dispatcher = getProxyDispatcher(target);
                        return currentGlobalFetch(input, { ...reqInit, ...(dispatcher ? { dispatcher } : {}) });
                    }
                    return nodeHttpFetch(target, reqInit);
                }
                : (this.hasCustomFetch ? this.fetchImpl : currentGlobalFetch);
            const dispatcher = !useNodeHttp ? getProxyDispatcher(url) : undefined;
            const response = await Promise.race([deadline, withTracingSuppressed(() => {
                    const request = {
                        method: 'POST',
                        headers: {
                            'Content-Type': 'application/json',
                            ...(useNodeHttp ? {} : { 'Connection': 'keep-alive' }),
                            'x-lynktrace-internal': '1',
                            'x-pulse-internal': '1',
                            'X-API-Key': this.apiKey,
                            'x-pulse-timestamp': timestamp,
                            'x-pulse-signature': signature,
                            ...(extraHeaders ?? {}),
                        },
                        body: requestBody,
                        signal: controller.signal,
                        redirect: 'manual',
                        ...(dispatcher ? { dispatcher } : {}),
                    };
                    return this.secondary
                        ? sendWithFallback(sendImpl, url, this.secondary + CONTROL_PLANE_PATH_PREFIX + path, request, controller.signal, timeoutMs)
                        : sendImpl(url, request);
                })]);
            if (response.status === 304) {
                return { same: true };
            }
            const text = await Promise.race([deadline, response.text()]);
            const latencyMs = Date.now() - startedAt;
            getLogger().debug('[RemoteConfigClient] Control-plane response received', {
                endpoint: `${CONTROL_PLANE_PATH_PREFIX}${path}`,
                statusCode: response.status,
                ok: response.ok,
                latencyMs,
                responseBytes: Buffer.byteLength(text),
                contentType: response.headers.get('content-type') ?? undefined,
            });
            if (!response.ok) {
                const retryAfter = retryAfterMs(response.headers.get('retry-after'));
                throw new SDKError('Control-plane request failed', 'HTTP_ERROR', {
                    statusCode: response.status,
                    status: response.status,
                    bodySnippet: text.slice(0, 200),
                    ...(retryAfter !== undefined
                        ? { retryAfterMs: retryAfter }
                        : {}),
                });
            }
            let payload = null;
            if (text) {
                try {
                    payload = JSON.parse(text);
                }
                catch (error) {
                    throw new SDKError('Control-plane response was not valid JSON', 'INVALID_JSON', {
                        statusCode: response.status,
                    }, error);
                }
            }
            if (path === '/v1/init') {
                getLogger().debug('[RemoteConfigClient] Init route response served', summarizeInitRoutePayload(payload));
            }
            return payload;
        }
        catch (error) {
            if (error instanceof SDKError)
                throw error;
            const normalized = toError(error);
            throw new SDKError('Control-plane request failed', 'NETWORK_ERROR', {
                reason: normalized.name === 'AbortError' ? 'timeout' : normalized.message,
            }, normalized);
        }
        finally {
            if (timer)
                clearTimeout(timer);
            if (signal && onAbort)
                signal.removeEventListener('abort', onAbort);
        }
    }
}
function summarizeInitRoutePayload(payload) {
    const summary = {
        endpoint: '/v1/init',
        responseType: payload === null ? 'null' : Array.isArray(payload) ? 'array' : typeof payload,
    };
    if (!isRecord(payload))
        return summary;
    const config = isRecord(payload['config']) ? payload['config'] : undefined;
    const sdk = config && isRecord(config['sdk']) ? config['sdk'] : undefined;
    const meta = config && isRecord(config['meta']) ? config['meta'] : undefined;
    return {
        ...summary,
        success: payload['success'],
        projectId: payload['projectId'] ?? sdk?.['projectId'],
        organizationId: payload['organizationId'],
        environmentId: payload['environmentId'],
        environment: payload['environment'] ?? sdk?.['environment'],
        release: payload['release'] ?? sdk?.['release'],
        configRevision: payload['configRevision'],
        configHash: payload['configHash'] ?? meta?.['configHash'],
        configSections: config ? Object.keys(config).filter(k => k !== 'profiling').sort() : undefined,
    };
}
function normalizeBaseUrl(value) {
    try {
        const url = new URL(value);
        if (url.protocol !== 'https:' && url.protocol !== 'http:') {
            throw new Error('unsupported protocol');
        }
        if (url.username || url.password || url.search || url.hash) {
            throw new Error('base URL cannot contain credentials, search, or hash');
        }
        const cleanPath = url.pathname.replace(/\/+$/, '');
        return `${url.origin}${cleanPath}`;
    }
    catch (error) {
        throw new SDKError('baseUrl must be a valid HTTP(S) URL', 'INVALID_URL', { baseUrl: value }, error);
    }
}
function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function retryAfterFrom(error) {
    if (!(error instanceof SDKError))
        return undefined;
    const value = error.context['retryAfterMs'];
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}
function retryAfterMs(value) {
    if (!value)
        return undefined;
    const seconds = Number(value);
    if (Number.isFinite(seconds) && seconds >= 0)
        return Math.ceil(seconds * 1_000);
    const timestamp = Date.parse(value);
    if (!Number.isNaN(timestamp))
        return Math.max(0, timestamp - Date.now());
    return undefined;
}
function delay(ms, signal) {
    if (signal?.aborted)
        return Promise.resolve();
    return new Promise(resolve => {
        const onAbort = () => {
            clearTimeout(timer);
            resolve();
        };
        const timer = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort);
            resolve();
        }, ms);
        signal?.addEventListener('abort', onAbort, { once: true });
    });
}
function normalizeInitResponse(payload) {
    if (!isRecord(payload))
        return null;
    const config = extractInitConfig(payload);
    if (!isRecord(config) || !isRecord(config['sdk']))
        return null;
    const sdk = config['sdk'];
    const meta = isRecord(config['meta']) ? config['meta'] : null;
    // Check if root envelope has identity fields
    const hasAnyRootIdentity = payload['projectId'] !== undefined ||
        payload['environment'] !== undefined ||
        payload['release'] !== undefined;
    let projectId;
    let environment;
    let release;
    if (hasAnyRootIdentity) {
        // If root envelope contains identity fields, all 3 must be non-empty strings
        projectId = isNonEmptyString(payload['projectId']) ? payload['projectId'] : null;
        environment = isNonEmptyString(payload['environment']) ? payload['environment'] : null;
        release = isNonEmptyString(payload['release']) ? payload['release'] : null;
    }
    else {
        // If root envelope omitted identity (e.g. simplified payload), extract from config.sdk
        projectId = isNonEmptyString(sdk['projectId']) ? sdk['projectId'] : null;
        environment = isNonEmptyString(sdk['environment']) ? sdk['environment'] : null;
        release = isNonEmptyString(sdk['release']) ? sdk['release'] : null;
    }
    if (!projectId || !environment || !release)
        return null;
    const organizationId = firstNonEmptyString(payload['organizationId'], sdk['organizationId']);
    const environmentId = firstNonEmptyString(payload['environmentId'], sdk['environmentId']);
    const rawRevision = payload['configRevision'] ??
        sdk['configRevision'] ??
        sdk['configversion'] ??
        sdk['configVersion'] ??
        (meta ? meta['configRevision'] : undefined);
    const configRevision = (typeof rawRevision === 'number' && Number.isFinite(rawRevision)) || rawRevision === null
        ? rawRevision
        : (typeof rawRevision === 'string' && !isNaN(Number(rawRevision)) ? Number(rawRevision) : undefined);
    const configHash = firstNonEmptyString(payload['configHash'], meta?.['configHash']);
    return {
        success: payload['success'] === undefined ? true : payload['success'] === true,
        projectId,
        ...(organizationId ? { organizationId } : {}),
        ...(environmentId ? { environmentId } : {}),
        environment,
        release,
        ...(isRecord(payload['project']) ? { project: payload['project'] } : {}),
        ...(configRevision !== undefined ? { configRevision } : {}),
        ...(configHash ? { configHash } : {}),
        config: config,
    };
}
function extractInitConfig(payload) {
    if (isRecord(payload['config']))
        return payload['config'];
    if (isRecord(payload['body']))
        return payload['body'];
    if (isRecord(payload['data']))
        return payload['data'];
    if (isRecord(payload['sdk']))
        return payload;
    return null;
}
function firstNonEmptyString(...values) {
    for (const value of values) {
        if (isNonEmptyString(value))
            return value;
    }
    return null;
}
function isNonEmptyString(value) {
    return typeof value === 'string' && value.trim().length > 0;
}
