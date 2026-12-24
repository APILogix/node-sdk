import { createRequire } from 'node:module';
let cachedDispatcher = null;
let cachedProxyUrl = null;
/**
 * Resolves the configured proxy URL for `targetUrl`, returning `undefined`
 * when no proxy is configured or the host matches `NO_PROXY`.
 */
export function getProxyUrl(targetUrl) {
    const url = new URL(targetUrl);
    const noProxy = process.env.NO_PROXY || process.env.no_proxy;
    if (noProxy) {
        const parts = noProxy.split(',').map((p) => p.trim().toLowerCase());
        const host = url.hostname.toLowerCase();
        const port = url.port || (url.protocol === 'https:' ? '443' : '80');
        if (parts.some((part) => {
            if (part === '*')
                return true;
            const match = part.match(/^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/);
            if (!match || (match[2] && match[2] !== port))
                return false;
            const domain = match[1].replace(/^\*?\./, '');
            return host === domain || host.endsWith('.' + domain);
        })) {
            return undefined;
        }
    }
    const isHttps = url.protocol === 'https:';
    return isHttps
        ? process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy
        : process.env.HTTP_PROXY || process.env.http_proxy;
}
/**
 * Returns true when an environment proxy applies to `targetUrl` without
 * loading `undici`.
 */
export function hasProxyForTarget(targetUrl) {
    if (process.env.NODE_USE_ENV_PROXY === '1')
        return true;
    try {
        return Boolean(getProxyUrl(targetUrl));
    }
    catch {
        return false;
    }
}
/**
 * Returns an undici ProxyAgent dispatcher or undefined if no proxy is configured
 * or the target URL matches NO_PROXY. Proxy support is a runtime dependency;
 * invalid proxy configuration throws rather than silently bypassing the proxy.
 */
export function getProxyDispatcher(targetUrl) {
    const proxyUrl = getProxyUrl(targetUrl);
    if (!proxyUrl)
        return undefined;
    if (cachedDispatcher && cachedProxyUrl === proxyUrl) {
        return cachedDispatcher;
    }
    const { ProxyAgent } = createRequire(import.meta.url)('undici');
    const dispatcher = new ProxyAgent(proxyUrl);
    const previous = cachedDispatcher;
    cachedDispatcher = dispatcher;
    cachedProxyUrl = proxyUrl;
    if (previous)
        void previous.close().catch(() => { });
    return dispatcher;
}
export function resetProxyDispatcher() {
    const previous = cachedDispatcher;
    cachedDispatcher = null;
    cachedProxyUrl = null;
    if (previous)
        void previous.close().catch(() => { });
}
