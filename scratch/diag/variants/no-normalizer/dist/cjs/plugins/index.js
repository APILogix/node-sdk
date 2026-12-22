"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);
var plugins_exports = {};
__export(plugins_exports, {
  initializePlugins: () => initializePlugins,
  teardownPlugins: () => teardownPlugins
});
module.exports = __toCommonJS(plugins_exports);
var import_client = require("../core/client.js");
var import_logger = require("../utils/logger.js");
const PLUGIN_SETUP_TIMEOUT_MS = 1e3;
const PLUGIN_SETUP_BUDGET_MS = 3e3;
const MAX_SDK_PLUGINS = 64;
const MAX_PLUGIN_NAME_LENGTH = 128;
async function initializePlugins(plugins, config, metadata) {
  const logger = (0, import_logger.getLogger)();
  if (plugins.length > MAX_SDK_PLUGINS) {
    logger.warn("Ignoring SDK plugins beyond the configured maximum", {
      configuredPlugins: plugins.length,
      maxPlugins: MAX_SDK_PLUGINS
    });
  }
  for (const plugin of plugins.slice(0, MAX_SDK_PLUGINS)) {
    try {
      if (typeof plugin.meta?.name !== "string" || plugin.meta.name.length === 0 || plugin.meta.name.length > MAX_PLUGIN_NAME_LENGTH) {
        logger.warn("Skipping plugin without meta.name");
        continue;
      }
      import_client.client.registerPlugin(plugin);
      logger.debug("Plugin registered", {
        pluginName: plugin.meta.name,
        pluginVersion: plugin.meta.version
      });
    } catch (error) {
      logger.warn("Plugin registration failed", {
        pluginName: plugin.meta?.name ?? "<unknown>",
        error
      });
    }
  }
  const context = {
    config,
    metadata: {
      projectId: metadata.projectId,
      environment: metadata.environment,
      release: metadata.release,
      sdkVersion: metadata.sdkVersion
    }
  };
  const setupDeadline = Date.now() + PLUGIN_SETUP_BUDGET_MS;
  const registeredPlugins = [...import_client.client.plugins];
  for (let index = 0; index < registeredPlugins.length; index++) {
    const plugin = registeredPlugins[index];
    if (plugin.setup) {
      const remainingMs = setupDeadline - Date.now();
      if (remainingMs <= 0) {
        logger.warn("Skipping remaining plugin setup hooks because the startup budget was exhausted", {
          pluginName: plugin.meta.name,
          remainingPlugins: registeredPlugins.length - index
        });
        for (const skipped of registeredPlugins.slice(index)) {
          if (skipped.setup) import_client.client.unregisterPlugin(skipped);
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
            if (typeof timer?.unref === "function") timer.unref();
          })
        ]);
        logger.debug("Plugin initialized", {
          pluginName: plugin.meta.name
        });
      } catch (error) {
        if (timedOut) {
          import_client.client.unregisterPlugin(plugin);
          void setupPromise.then(
            () => plugin.teardown?.(),
            () => void 0
          ).catch((teardownError) => {
            logger.warn("Timed-out plugin teardown failed", {
              pluginName: plugin.meta.name,
              error: teardownError
            });
          });
        }
        logger.warn("Plugin setup failed", {
          pluginName: plugin.meta.name,
          error
        });
      } finally {
        if (timer) clearTimeout(timer);
      }
    }
  }
  logger.debug("All plugins initialized", {
    pluginCount: import_client.client.plugins.length,
    pluginNames: import_client.client.plugins.map((p) => p.meta.name)
  });
}
async function teardownPlugins() {
  const logger = (0, import_logger.getLogger)();
  const plugins = [...import_client.client.plugins].reverse();
  for (const plugin of plugins) {
    if (plugin.teardown) {
      try {
        await plugin.teardown();
        logger.debug("Plugin torn down", {
          pluginName: plugin.meta.name
        });
      } catch (error) {
        logger.warn("Plugin teardown failed", {
          pluginName: plugin.meta.name,
          error
        });
      }
    }
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  initializePlugins,
  teardownPlugins
});
