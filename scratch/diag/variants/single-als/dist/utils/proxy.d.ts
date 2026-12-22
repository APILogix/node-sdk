/**
 * Returns an undici ProxyAgent dispatcher or undefined if no proxy is configured
 * or the target URL matches NO_PROXY. Proxy support is a runtime dependency;
 * invalid proxy configuration throws rather than silently bypassing the proxy.
 */
export declare function getProxyDispatcher(targetUrl: string): unknown;
export declare function resetProxyDispatcher(): void;
