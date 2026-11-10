/**
 * Plugin Manager — orchestrates plugin lifecycle.
 *
 * Responsibilities:
 * - Plugin registration with uniqueness validation
 * - Ordered plugin initialization via setup() hooks
 * - Ordered plugin teardown during shutdown
 * - Error isolation — one plugin failure never blocks others
 */
import { client } from '../core/client.js';
import { getLogger } from '../utils/logger.js';
const PLUGIN_SETUP_TIMEOUT_MS = 1_000;
const PLUGIN_SETUP_BUDGET_MS = 3_000;
const MAX_SDK_PLUGINS = 64;
const MAX_PLUGIN_NAME_LENGTH = 128;
/**
 * Register and initialize all plugins from SDK options.
 * Called once during SDK initialization after config is resolved.
 */
export async function initializePlugins(plugins, config, metadata) {
    const logger = getLogger();
    if (plugins.length > MAX_SDK_PLUGINS) {
        logger.warn('Ignoring SDK plugins beyond the configured maximum', {
            configuredPlugins: plugins.length,
            maxPlugins: MAX_SDK_PLUGINS,
        });
    }
    for (const plugin of plugins.slice(0, MAX_SDK_PLUGINS)) {
        try {
            // Validate plugin interface
            if (typeof plugin.meta?.name !== 'string' || plugin.meta.name.length === 0 || plugin.meta.name.length > MAX_PLUGIN_NAME_LENGTH) {
                logger.warn('Skipping plugin without meta.name');
                continue;
            }
            // Register (checks for duplicates)
            client.registerPlugin(plugin);
            logger.debug('Plugin registered', {
                pluginName: plugin.meta.name,
                pluginVersion: plugin.meta.version,
            });
        }
        catch (error) {
            logger.warn('Plugin registration failed', {
                pluginName: plugin.meta?.name ?? '<unknown>',
                error,
            });
        }
    }
    // Initialize all registered plugins
    const context = {
        config,
        metadata: {
            projectId: metadata.projectId,
            environment: metadata.environment,
            release: metadata.release,
            sdkVersion: metadata.sdkVersion,
        },
    };
    const setupDeadline = Date.now() + PLUGIN_SETUP_BUDGET_MS;
    const registeredPlugins = [...client.plugins];
    for (let index = 0; index < registeredPlugins.length; index++) {
        const plugin = registeredPlugins[index];
        if (plugin.setup) {
            const remainingMs = setupDeadline - Date.now();
            if (remainingMs <= 0) {
                logger.warn('Skipping remaining plugin setup hooks because the startup budget was exhausted', {
                    pluginName: plugin.meta.name,
                    remainingPlugins: registeredPlugins.length - index,
                });
                for (const skipped of registeredPlugins.slice(index)) {
                    if (skipped.setup)
                        client.unregisterPlugin(skipped);
                }
                break;
            }
            let timer;
            let timedOut = false;
            const setupPromise = Promise.resolve().then(() => plugin.setup(context));
            try {
                await Promise.race([
                    setupPromise,
                    new Promise((_resolve, reject) => {
                        timer = setTimeout(() => {
                            timedOut = true;
                            reject(new Error(`Plugin setup timed out after ${Math.min(PLUGIN_SETUP_TIMEOUT_MS, remainingMs)}ms`));
                        }, Math.min(PLUGIN_SETUP_TIMEOUT_MS, remainingMs));
                        if (typeof timer?.unref === 'function')
                            timer.unref();
                    }),
                ]);
                logger.debug('Plugin initialized', {
                    pluginName: plugin.meta.name,
                });
            }
            catch (error) {
                if (timedOut) {
                    // A timed-out setup must not receive events before it is ready. Its
                    // promise cannot be cancelled, so remove the plugin now and tear it
                    // down if its setup later completes.
                    client.unregisterPlugin(plugin);
                    void setupPromise.then(() => plugin.teardown?.(), () => undefined).catch(teardownError => {
                        logger.warn('Timed-out plugin teardown failed', {
                            pluginName: plugin.meta.name,
                            error: teardownError,
                        });
                    });
                }
                // Plugin setup failures are isolated — log and continue.
                logger.warn('Plugin setup failed', {
                    pluginName: plugin.meta.name,
                    error,
                });
            }
            finally {
                if (timer)
                    clearTimeout(timer);
            }
        }
    }
    logger.debug('All plugins initialized', {
        pluginCount: client.plugins.length,
        pluginNames: client.plugins.map(p => p.meta.name),
    });
}
/**
 * Tear down all registered plugins in reverse order.
 * Called during SDK shutdown.
 */
export async function teardownPlugins() {
    const logger = getLogger();
    const plugins = [...client.plugins].reverse();
    for (const plugin of plugins) {
        if (plugin.teardown) {
            try {
                await plugin.teardown();
                logger.debug('Plugin torn down', {
                    pluginName: plugin.meta.name,
                });
            }
            catch (error) {
                logger.warn('Plugin teardown failed', {
                    pluginName: plugin.meta.name,
                    error,
                });
            }
        }
    }
}
