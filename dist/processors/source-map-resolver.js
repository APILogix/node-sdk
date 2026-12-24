/**
 * Source map support — de-obfuscates minified stack frames.
 *
 * Loads source maps from:
 * - Inline source maps (data URIs in sourceMappingURL)
 * - File-based source maps (relative/absolute paths)
 * - Remote source maps (HTTP URLs)
 *
 * Uses the `source-map-js` library for VLQ decoding and mapping lookup —
 * battle-tested, standards-compliant, used by PostCSS, Vite, and the
 * entire CSS toolchain ecosystem. This replaces the previous custom VLQ
 * decoder to eliminate maintainability and correctness risk.
 *
 * Enterprise features:
 * - Source map cache with LRU eviction + TTL-based expiry
 * - Concurrent loading with deduplication (one inflight load per map)
 * - Configurable source map discovery paths
 * - Original source content embedding
 * - Bounded cache growth
 * - Async-safe symbolication (no event-loop blocking)
 */
import { open as fsOpen } from 'node:fs/promises';
import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { createRequire } from 'node:module';
import { resolve, dirname, join, relative, isAbsolute, sep } from 'path';
import { getLogger } from '../utils/logger.js';
import { runtimeModules } from '../core/runtime-modules.js';
import { isTrustedSourceContextFile } from './source-context.js';
const DEFAULT_MAX_CACHE_SIZE = 500;
const DEFAULT_CACHE_TTL_MS = 300_000; // 5 minutes
const SOURCE_MAP_URL_REGEX = /\/[/*][#@]\s*sourceMappingURL\s*=\s*([^\s*]+)/g;
const MAX_SOURCE_MAP_SIZE_BYTES = 16 * 1024 * 1024; // 16 MiB
const SOURCE_MAP_DISCOVERY_TAIL_BYTES = 64 * 1024;
/** Permit public unicast destinations, including correctly classified IPv4-mapped IPv6. */
export function isPublicSourceMapAddress(address) {
    const normalized = address.replace(/^\[|\]$/g, '').toLowerCase();
    const family = isIP(normalized);
    if (family === 4) {
        const [a = 0, b = 0, c = 0] = normalized.split('.').map(Number);
        return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
            (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
            (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99))) ||
            (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) || (a === 203 && b === 0 && c === 113));
    }
    if (family !== 6 || normalized.includes('%'))
        return false;
    let text = normalized;
    if (text.includes('.')) {
        const at = text.lastIndexOf(':');
        const bytes = text.slice(at + 1).split('.').map(Number);
        text = text.slice(0, at + 1) + ((bytes[0] << 8) | bytes[1]).toString(16) + ':' + ((bytes[2] << 8) | bytes[3]).toString(16);
    }
    const [left = '', right] = text.split('::');
    const leading = left ? left.split(':').map(value => parseInt(value, 16)) : [];
    const trailing = right ? right.split(':').map(value => parseInt(value, 16)) : [];
    const words = right === undefined ? leading : [...leading, ...Array(8 - leading.length - trailing.length).fill(0), ...trailing];
    if (words.slice(0, 5).every(value => value === 0) && words[5] === 0xffff) {
        const high = words[6], low = words[7];
        return isPublicSourceMapAddress(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`);
    }
    // Only global unicast; exclude translation/tunnelling and documentation ranges.
    const first = words[0], second = words[1];
    return first >= 0x2000 && first <= 0x3fff && first !== 0x2002 && first !== 0x3fff &&
        !(first === 0x2001 && (second === 0 || second === 2 || second === 0xdb8 || (second >= 0x10 && second <= 0x2f)));
}
/** The socket connects only to the validated answers, never a second DNS lookup. */
export function createSourceMapLookup(hostname, addresses) {
    const pinned = addresses.map(value => ({ ...value }));
    return (requestedHostname, options, callback) => {
        if (requestedHostname.toLowerCase().replace(/\.$/, '') !== hostname.toLowerCase().replace(/\.$/, '') || pinned.length === 0) {
            callback(new Error('Source map hostname changed after validation'), '', 0);
            return;
        }
        const family = typeof options === 'number' ? options : options.family;
        const selected = family ? pinned.filter(value => value.family === family) : pinned;
        if (!selected.length) {
            callback(new Error('No validated source map address for requested family'), '', 0);
            return;
        }
        if (typeof options === 'object' && options.all)
            callback(null, selected);
        else
            callback(null, selected[0].address, selected[0].family);
    };
}
class SourceMapResolver {
    network;
    cache = new Map();
    loadingPromises = new Map();
    sourceMapUrls = new Map();
    discoveryPromises = new Map();
    discoveryReads = 0;
    generation = 0;
    sourceMapPaths = [];
    allowRemoteSourceMaps = false;
    maxCacheSize = DEFAULT_MAX_CACHE_SIZE;
    cacheTtlMs = DEFAULT_CACHE_TTL_MS;
    embedSourceContent = false;
    initialized = false;
    hits = 0;
    misses = 0;
    errors = 0;
    remoteTimeoutMs = 5000;
    constructor(network = {}) {
        this.network = network;
    }
    configure(options = {}) {
        this.clearCache();
        this.sourceMapPaths = options.sourceMapPaths ?? [];
        this.allowRemoteSourceMaps = options.allowRemoteSourceMaps ?? false;
        this.maxCacheSize = options.maxCacheSize ?? DEFAULT_MAX_CACHE_SIZE;
        this.cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
        this.embedSourceContent = options.embedSourceContent ?? false;
        this.remoteTimeoutMs = Number.isFinite(options.remoteTimeoutMs) ? Math.max(1, Math.min(5000, options.remoteTimeoutMs)) : 5000;
        this.initialized = true;
    }
    /**
     * Resolve source maps for all stack frames in an error.
     * Returns the original (de-obfuscated) frames.
     */
    async resolveStackFrames(frames) {
        if (!this.initialized || frames.length === 0)
            return frames;
        const resolved = [];
        for (const frame of frames) {
            const resolvedFrame = await this.resolveFrame(frame);
            resolved.push(resolvedFrame);
        }
        return resolved;
    }
    /**
     * Get source map resolver statistics.
     */
    getStats() {
        const total = this.hits + this.misses;
        return {
            initialized: this.initialized,
            cacheSize: this.cache.size,
            hits: this.hits,
            misses: this.misses,
            errors: this.errors,
            hitRate: total > 0 ? Math.round((this.hits / total) * 100) / 100 : 0,
            discoveryReads: this.discoveryReads,
            discoveryCacheSize: this.sourceMapUrls.size,
        };
    }
    /**
     * Clear the source map cache.
     */
    clearCache() {
        this.cache.clear();
        this.loadingPromises.clear();
        this.sourceMapUrls.clear();
        this.discoveryPromises.clear();
        this.generation++;
    }
    /**
     * Reset all state — for testing and SDK lifecycle shutdown.
     */
    reset() {
        this.clearCache();
        this.sourceMapPaths = [];
        this.allowRemoteSourceMaps = false;
        this.maxCacheSize = DEFAULT_MAX_CACHE_SIZE;
        this.cacheTtlMs = DEFAULT_CACHE_TTL_MS;
        this.embedSourceContent = false;
        this.initialized = false;
        this.hits = 0;
        this.misses = 0;
        this.errors = 0;
        this.discoveryReads = 0;
        this.remoteTimeoutMs = 5000;
    }
    // ─── Internal ─────────────────────────────────────────────────────────
    async resolveFrame(frame) {
        // Stack text is caller-controlled. Only inspect source files derived from
        // an actual loaded application frame; this also protects source-map URL
        // discovery from fabricated paths such as /dev/zero or database.js.
        if (!frame.lineno || !frame.colno || !isTrustedSourceContextFile(frame.filename))
            return frame;
        const sourceMapUrl = await this.findSourceMapUrl(frame.filename);
        if (!sourceMapUrl) {
            this.misses++;
            return frame;
        }
        const entry = await this.loadSourceMap(sourceMapUrl, frame.filename);
        if (!entry) {
            this.misses++;
            return frame;
        }
        const mapped = this.lookupMapping(entry, frame.filename, frame.lineno, frame.colno - 1);
        if (!mapped) {
            this.misses++;
            return frame;
        }
        this.hits++;
        const resolvedFrame = {
            ...frame,
            filename: this.resolveSourcePath(entry.rawMap, mapped.source),
            lineno: mapped.line,
            colno: mapped.column + 1,
            function: mapped.name || frame.function,
        };
        if (this.embedSourceContent && entry.rawMap.sourcesContent) {
            const sourceIndex = entry.rawMap.sources.indexOf(mapped.source);
            if (sourceIndex >= 0 && entry.rawMap.sourcesContent[sourceIndex]) {
                const frameObj = resolvedFrame;
                frameObj['sourceContent'] = entry.rawMap.sourcesContent[sourceIndex];
            }
        }
        return resolvedFrame;
    }
    async findSourceMapUrl(filename) {
        const cached = this.sourceMapUrls.get(filename);
        if (cached && Date.now() - cached.loadedAt <= this.cacheTtlMs)
            return cached.url;
        const inFlight = this.discoveryPromises.get(filename);
        if (inFlight)
            return inFlight;
        const generation = this.generation;
        const loading = this.discoverSourceMapUrl(filename);
        this.discoveryPromises.set(filename, loading);
        try {
            const url = await loading;
            if (generation === this.generation) {
                this.sourceMapUrls.delete(filename);
                this.sourceMapUrls.set(filename, { url, loadedAt: Date.now() });
                while (this.sourceMapUrls.size > Math.max(1, this.maxCacheSize))
                    this.sourceMapUrls.delete(this.sourceMapUrls.keys().next().value);
            }
            return url;
        }
        finally {
            if (this.discoveryPromises.get(filename) === loading)
                this.discoveryPromises.delete(filename);
        }
    }
    async discoverSourceMapUrl(filename) {
        try {
            const file = await fsOpen(filename, 'r');
            let content;
            try {
                const stat = await file.stat();
                if (!stat.isFile())
                    return null;
                let length = Math.min(stat.size, SOURCE_MAP_DISCOVERY_TAIL_BYTES);
                const buffer = Buffer.alloc(length);
                const { bytesRead } = await file.read(buffer, 0, length, Math.max(0, stat.size - length));
                content = buffer.subarray(0, bytesRead).toString('utf8');
                // Inline maps may occupy a very long final line. Read earlier tail
                // chunks only while the suffix is a plausible encoded data URI, up to
                // the encoded map limit, rather than scanning an entire normal bundle.
                const maxTail = Math.min(stat.size, Math.ceil(MAX_SOURCE_MAP_SIZE_BYTES * 4 / 3) + 1024);
                while (length < maxTail && (/^[A-Za-z0-9+/_=%.,!~'()*:;-]+[\r\n\t ]*$/.test(content) || /^[^\r\n]{0,128}sourceMappingURL\s*=/.test(content))) {
                    const nextLength = Math.min(maxTail, length * 2);
                    const prefix = Buffer.alloc(nextLength - length);
                    const read = await file.read(prefix, 0, prefix.length, Math.max(0, stat.size - nextLength));
                    content = prefix.subarray(0, read.bytesRead).toString('utf8') + content;
                    length = nextLength;
                }
                this.discoveryReads++;
            }
            finally {
                await file.close();
            }
            // Source maps are trailing directives. If a bundle has multiple directives,
            // the final one wins, just as it does in Node/browser tooling.
            SOURCE_MAP_URL_REGEX.lastIndex = 0;
            const matches = [...content.matchAll(SOURCE_MAP_URL_REGEX)];
            const match = matches[matches.length - 1];
            if (!match)
                return null;
            const url = match[1];
            if (!url)
                return null;
            if (url.startsWith('data:'))
                return url;
            if (url.startsWith('http://') || url.startsWith('https://')) {
                return this.allowRemoteSourceMaps && this.isRemoteSourceMapUrlAllowed(url) ? url : null;
            }
            // Path traversal guard: a compromised dependency could ship
            // `sourceMappingURL=../../../../etc/passwd`. Only resolve map files
            // inside the application root.
            const resolvedPath = resolve(dirname(filename), url);
            if (!this.isPathWithinAppRoot(resolvedPath))
                return null;
            return resolvedPath;
        }
        catch {
            return null;
        }
    }
    async loadSourceMap(sourceMapUrl, filename) {
        const cacheKey = sourceMapUrl.startsWith('data:')
            ? this.hashString(sourceMapUrl)
            : sourceMapUrl;
        const cached = this.cache.get(cacheKey);
        if (cached) {
            // TTL check — evict stale entries
            if (Date.now() - cached.loadedAt > this.cacheTtlMs) {
                this.cache.delete(cacheKey);
            }
            else {
                cached.hitCount++;
                cached.lastAccessedAt = Date.now();
                return cached;
            }
        }
        let loadPromise = this.loadingPromises.get(cacheKey);
        if (loadPromise)
            return loadPromise;
        loadPromise = this.doLoadSourceMap(sourceMapUrl, filename);
        const generation = this.generation;
        this.loadingPromises.set(cacheKey, loadPromise);
        try {
            const entry = await loadPromise;
            if (entry && generation === this.generation) {
                this.cache.set(cacheKey, entry);
                this.evictCache();
            }
            return entry;
        }
        finally {
            if (this.loadingPromises.get(cacheKey) === loadPromise)
                this.loadingPromises.delete(cacheKey);
        }
    }
    async doLoadSourceMap(sourceMapUrl, _filename) {
        const logger = getLogger();
        try {
            let rawJson = null;
            if (sourceMapUrl.startsWith('data:')) {
                // Bound encoded data before allocating its decoded representation.
                if (sourceMapUrl.length > MAX_SOURCE_MAP_SIZE_BYTES * 4 / 3 + 1024)
                    return null;
                const base64Match = sourceMapUrl.match(/^data:application\/json;[^,]*;base64,(.+)/);
                if (base64Match && base64Match[1]) {
                    rawJson = Buffer.from(base64Match[1], 'base64').toString('utf8');
                }
                else {
                    const jsonPart = sourceMapUrl.split(',')[1];
                    if (jsonPart) {
                        rawJson = decodeURIComponent(jsonPart);
                    }
                }
            }
            else if (sourceMapUrl.startsWith('http://') || sourceMapUrl.startsWith('https://')) {
                // Defense in depth: re-validate before any network egress, even
                // though findSourceMapUrl already gated this URL.
                if (!this.isRemoteSourceMapUrlAllowed(sourceMapUrl))
                    return null;
                rawJson = await this.readRemoteSourceMap(sourceMapUrl);
            }
            else if (this.isPathWithinAppRoot(sourceMapUrl)) {
                try {
                    rawJson = await this.readBoundedMapFile(sourceMapUrl);
                }
                catch {
                    // File not found or unreadable, fall through to additional search paths
                }
            }
            if (!rawJson && !sourceMapUrl.startsWith('http://') && !sourceMapUrl.startsWith('https://')) {
                // Search additional source map paths
                for (const searchPath of this.sourceMapPaths) {
                    const fullPath = join(searchPath, sourceMapUrl.replace(/^.*[\\/]/, ''));
                    try {
                        rawJson = await this.readBoundedMapFile(fullPath);
                        break;
                    }
                    catch {
                        // Not in this search path, try next
                    }
                }
            }
            if (!rawJson || Buffer.byteLength(rawJson, 'utf8') > MAX_SOURCE_MAP_SIZE_BYTES)
                return null;
            const rawMap = JSON.parse(rawJson);
            const { SourceMapConsumer } = createRequire(import.meta.url)('source-map-js');
            const consumer = new SourceMapConsumer(rawMap);
            return {
                consumer,
                rawMap,
                loadedAt: Date.now(),
                lastAccessedAt: Date.now(),
                hitCount: 1,
            };
        }
        catch (error) {
            this.errors++;
            logger.debug('Source map load failed', { sourceMapUrl, error });
        }
        return null;
    }
    async readBoundedMapFile(filename) {
        const file = await fsOpen(filename, 'r');
        try {
            const stat = await file.stat();
            if (!stat.isFile() || stat.size > MAX_SOURCE_MAP_SIZE_BYTES)
                return null;
            // Read at most the configured cap even if the file grows after stat().
            const buffer = Buffer.alloc(Math.min(stat.size + 1, MAX_SOURCE_MAP_SIZE_BYTES + 1));
            let offset = 0;
            while (offset < buffer.length) {
                const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, offset);
                if (bytesRead === 0)
                    break;
                offset += bytesRead;
            }
            return offset > MAX_SOURCE_MAP_SIZE_BYTES ? null : buffer.subarray(0, offset).toString('utf8');
        }
        finally {
            await file.close();
        }
    }
    async readRemoteSourceMap(rawUrl) {
        const controller = new AbortController();
        let timer;
        let dispatcher;
        const request = async () => {
            const url = new URL(rawUrl);
            const hostname = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
            const literalFamily = isIP(hostname);
            const addresses = literalFamily
                ? [{ address: hostname, family: literalFamily }]
                : await (this.network.lookup ?? (host => dnsLookup(host, { all: true, verbatim: true })))(hostname);
            // Refuse mixed public/private answers instead of allowing an address-family
            // fallback to connect to a private host. Revalidate immediately before I/O.
            if (controller.signal.aborted || addresses.length === 0 || addresses.some(address => isIP(address.address) !== address.family || !isPublicSourceMapAddress(address.address)))
                return null;
            const { Agent } = createRequire(import.meta.url)('undici');
            dispatcher = new Agent({ connect: { lookup: createSourceMapLookup(hostname, addresses) } });
            const fetchImpl = this.network.fetchImpl ?? fetch;
            const response = await fetchImpl(rawUrl, { signal: controller.signal, redirect: 'manual', dispatcher });
            if (!response.ok || (response.status >= 300 && response.status < 400)) {
                void response.body?.cancel().catch(() => { });
                return null;
            }
            const length = response.headers.get('content-length');
            if (length && Number(length) > MAX_SOURCE_MAP_SIZE_BYTES) {
                void response.body?.cancel().catch(() => { });
                return null;
            }
            const reader = response.body?.getReader();
            if (!reader)
                return null;
            let body = '', size = 0;
            const decoder = new TextDecoder();
            try {
                while (!controller.signal.aborted) {
                    const { done, value } = await reader.read();
                    if (done)
                        return body + decoder.decode();
                    size += value.byteLength;
                    if (size > MAX_SOURCE_MAP_SIZE_BYTES)
                        return null;
                    body += decoder.decode(value, { stream: true });
                }
            }
            finally {
                void reader.cancel().catch(() => { });
            }
            return null;
        };
        try {
            return await Promise.race([request(), new Promise(resolve => {
                    timer = setTimeout(() => { controller.abort(); resolve(null); }, this.remoteTimeoutMs);
                })]);
        }
        finally {
            if (timer)
                clearTimeout(timer);
            controller.abort();
            if (dispatcher)
                await dispatcher.destroy().catch(() => { });
        }
    }
    /**
     * Look up the original location for a generated position using
     * source-map-js's SourceMapConsumer — handles all VLQ decoding,
     * binary search over segments, and source resolution internally.
     */
    lookupMapping(entry, _generatedFile, generatedLine, generatedColumn) {
        try {
            const position = entry.consumer.originalPositionFor({
                line: generatedLine,
                column: generatedColumn,
            });
            // source-map-js returns { source: null, ... } for unmapped positions
            if (!position.source)
                return null;
            return {
                source: position.source,
                line: position.line ?? generatedLine,
                column: position.column ?? generatedColumn,
                name: position.name ?? null,
            };
        }
        catch {
            return null;
        }
    }
    resolveSourcePath(rawMap, source) {
        if (rawMap.sourceRoot) {
            return rawMap.sourceRoot.replace(/\/$/, '') + '/' + source;
        }
        return source;
    }
    evictCache() {
        // Evict one least-recently-accessed entry per call via linear scan —
        // O(n) worst case, amortized O(1) at steady state since inserts add a
        // single entry at a time. Avoids the previous O(n log n) full sort on
        // every insert past capacity.
        while (this.cache.size > this.maxCacheSize) {
            let oldestKey = null;
            let oldestAccess = Infinity;
            for (const [key, entry] of this.cache) {
                if (entry.lastAccessedAt < oldestAccess) {
                    oldestAccess = entry.lastAccessedAt;
                    oldestKey = key;
                }
            }
            if (oldestKey === null)
                return;
            this.cache.delete(oldestKey);
        }
    }
    /**
     * SSRF guard for remote source maps. Only plain http(s) URLs to public
     * hosts are fetchable — loopback, RFC-1918, link-local (cloud metadata
     * endpoints live at 169.254.169.254), multicast, and internal-suffix
     * hostnames are refused. This runs even when allowRemoteSourceMaps is on.
     */
    isRemoteSourceMapUrlAllowed(rawUrl) {
        let parsed;
        try {
            parsed = new URL(rawUrl);
        }
        catch {
            return false;
        }
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
            return false;
        if (parsed.username || parsed.password)
            return false;
        const hostname = parsed.hostname.toLowerCase().replace(/\.$/, '');
        if (!hostname)
            return false;
        const blockedHostnames = new Set([
            'localhost',
            'metadata',
            'metadata.google.internal',
            'instance-data',
        ]);
        if (blockedHostnames.has(hostname) || /^(localhost|.*\.(local|internal|lan|home|corp|arpa))$/.test(hostname))
            return false;
        const address = hostname.replace(/^\[|\]$/g, '');
        return isIP(address) ? isPublicSourceMapAddress(address) : true;
    }
    /**
     * Path traversal guard — absolute paths must stay inside the app root
     * (process.cwd). Refuses `..` escapes and cross-drive absolute paths.
     */
    isPathWithinAppRoot(absolutePath) {
        const appRoot = process.cwd();
        const rel = relative(appRoot, absolutePath);
        if (rel === '')
            return false;
        if (rel.startsWith('..') || isAbsolute(rel))
            return false;
        // Windows: reject paths resolved onto a different drive/share root.
        return !rel.split(sep).includes('..');
    }
    hashString(str) {
        let hash = 0;
        for (let i = 0; i < str.length; i++) {
            const char = str.charCodeAt(i);
            hash = ((hash << 5) - hash) + char;
            hash = hash & hash;
        }
        return hash.toString(36);
    }
}
export const sourceMapResolver = new SourceMapResolver();
runtimeModules.sourceMap = {
    isInitialized: () => sourceMapResolver.getStats().initialized,
    resolveStackFrames: frames => sourceMapResolver.resolveStackFrames(frames),
    reset: () => sourceMapResolver.reset(),
};
export { SourceMapResolver };
