/**
 * Resolves the configured proxy URL for `targetUrl`, returning `undefined`
 * when no proxy is configured or the host matches `NO_PROXY`.
 */
export declare function getProxyUrl(targetUrl: string): string | undefined;
/**
 * Returns true when an environment proxy applies to `targetUrl` without
 * loading `undici`.
 */
export declare function hasProxyForTarget(targetUrl: string): boolean;
/**
 * Returns an undici ProxyAgent dispatcher or undefined if no proxy is configured
 * or the target URL matches NO_PROXY. Proxy support is a runtime dependency;
 * invalid proxy configuration throws rather than silently bypassing the proxy.
 */
export declare function getProxyDispatcher(targetUrl: string): unknown;
export declare function resetProxyDispatcher(): void;
