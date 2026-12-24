import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { assertRemoteConfig } from '../core/config-validator.js';
import { getLogger } from '../utils/logger.js';
function getCacheDir() {
    const lynkDir = join(process.cwd(), '.lynktrace');
    const pulseDir = join(process.cwd(), '.pulse');
    try {
        if (existsSync(lynkDir))
            return lynkDir;
        if (existsSync(pulseDir))
            return pulseDir;
    }
    catch { }
    return lynkDir;
}
function getCacheFilePath(apiKey) {
    const hash = createHash('sha256').update(apiKey).digest('hex');
    return join(getCacheDir(), `config-cache-${hash}.json`);
}
function getLegacyCacheFilePath(apiKey) {
    const hash = createHash('sha256').update(apiKey).digest('hex');
    return join(join(process.cwd(), '.pulse'), `config-cache-${hash}.json`);
}
/**
 * @deprecated Disk-based configuration caching has been intentionally removed
 * from the SDK initialization and recovery lifecycle in favor of in-memory
 * configuration + asynchronous background recovery. This ensures 100% portability
 * across serverless, read-only, containerized, and permission-restricted environments.
 *
 * Save a validated RemoteConfigResponse to disk for cold-start LKG recovery.
 * Never writes raw API keys, Authorization headers, tokens, or credentials.
 * Asynchronous and fire-and-forget: errors are logged at debug level and swallowed.
 */
export async function saveConfigCache(apiKey, response) {
    if (!apiKey || !response.config)
        return;
    try {
        const dir = getCacheDir();
        // The parent is the current working directory. Avoid recursive retries
        // when a virtual filesystem refuses a new child with ENOENT.
        try {
            await mkdir(dir, { mode: 0o700 });
        }
        catch (error) {
            if (error.code !== 'EEXIST')
                throw error;
        }
        const payload = {
            version: 1,
            cachedAt: new Date().toISOString(),
            projectId: response.projectId,
            environment: response.environment,
            release: response.release,
            ...(response.configRevision !== undefined ? { configRevision: response.configRevision } : {}),
            config: response.config,
        };
        const filePath = getCacheFilePath(apiKey);
        await writeFile(filePath, JSON.stringify(payload, null, 2), 'utf8');
        getLogger().debug('Saved Last-Known-Good configuration cache to disk');
    }
    catch (error) {
        getLogger().debug('Failed to write configuration cache to disk', { error });
    }
}
/**
 * Load and validate a cached Last-Known-Good configuration from disk.
 * Returns null if the cache does not exist, cannot be read, or fails schema validation.
 */
export async function loadConfigCache(apiKey) {
    if (!apiKey)
        return null;
    try {
        let filePath = getCacheFilePath(apiKey);
        let raw = null;
        try {
            raw = await readFile(filePath, 'utf8');
        }
        catch {
            filePath = getLegacyCacheFilePath(apiKey);
            raw = await readFile(filePath, 'utf8');
        }
        const parsed = JSON.parse(raw);
        if (!parsed || parsed.version !== 1 || !parsed.config) {
            return null;
        }
        // Validate the cached config using the authoritative schema validator
        assertRemoteConfig(parsed.config);
        const response = {
            success: true,
            projectId: parsed.projectId || parsed.config.sdk.projectId,
            environment: parsed.environment || parsed.config.sdk.environment,
            release: parsed.release || parsed.config.sdk.release,
            organizationId: '',
            config: parsed.config,
            ...(parsed.configRevision !== undefined ? { configRevision: parsed.configRevision } : {}),
        };
        getLogger().info('Loaded validated Last-Known-Good configuration from cache');
        return response;
    }
    catch (error) {
        getLogger().debug('Could not load configuration cache', { error });
        return null;
    }
}
/**
 * Remove cached configuration from disk (used during tests or key revocation).
 */
export async function clearConfigCache(apiKey) {
    if (!apiKey)
        return;
    try {
        await unlink(getCacheFilePath(apiKey));
    }
    catch { }
    try {
        await unlink(getLegacyCacheFilePath(apiKey));
    }
    catch { }
}
