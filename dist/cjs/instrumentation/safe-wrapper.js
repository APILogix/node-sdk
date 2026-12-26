"use strict";
const __lynktraceImportMetaUrl = require('node:url').pathToFileURL(__filename).href;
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
var safe_wrapper_exports = {};
__export(safe_wrapper_exports, {
  applyIdempotentPatch: () => applyIdempotentPatch,
  deferModuleInstrumentation: () => deferModuleInstrumentation,
  resolveModuleSafe: () => resolveModuleSafe,
  sanitizeQueryStatement: () => sanitizeQueryStatement,
  withSafeSpan: () => withSafeSpan
});
module.exports = __toCommonJS(safe_wrapper_exports);
var import_node_module = require("node:module");
var import_api = require("@opentelemetry/api");
var import_logger = require("../utils/logger.js");
const TEARDOWN_REGISTRY = /* @__PURE__ */ Symbol.for("pulse-sdk.auto-instrumentation.teardowns");
const esmModules = /* @__PURE__ */ new Map();
const ESM_DRIVER_MODULES = /* @__PURE__ */ new Set([
  "kafkajs",
  "amqplib",
  "dynamodb",
  "cassandra",
  "elasticsearch",
  "mssql",
  "sqlite",
  "typeorm",
  "mikroorm",
  "sequelize",
  "knex",
  "pubsub",
  "grpc",
  "sqs_sns"
]);
function deferModuleInstrumentation(name, factory, onReady) {
  if (!ESM_DRIVER_MODULES.has(name)) return () => {
  };
  const candidates = {
    pubsub: ["@google-cloud/pubsub"],
    grpc: ["@grpc/grpc-js"],
    mikroorm: ["@mikro-orm/core"],
    dynamodb: ["@aws-sdk/client-dynamodb"],
    cassandra: ["cassandra-driver"],
    elasticsearch: ["@elastic/elasticsearch", "@opensearch-project/opensearch"],
    sqlite: ["better-sqlite3", "sqlite3"],
    sqs_sns: ["@aws-sdk/client-sqs", "@aws-sdk/client-sns"]
  }[name] ?? [name];
  const requirements = [(0, import_node_module.createRequire)(process.cwd() + "/package.json"), (0, import_node_module.createRequire)(__lynktraceImportMetaUrl)];
  const moduleNames = candidates.filter((moduleName) => requirements.some((requireModule) => {
    try {
      requireModule.resolve(moduleName);
      return true;
    } catch (error) {
      return error?.code === "ERR_PACKAGE_PATH_NOT_EXPORTED";
    }
  }));
  if (moduleNames.length === 0) return () => {
  };
  const entryNames = /* @__PURE__ */ new Map();
  for (const moduleName of moduleNames) {
    for (const requirement of requirements) {
      try {
        entryNames.set(requirement.resolve(moduleName), moduleName);
      } catch {
      }
    }
  }
  const instances = [];
  const activatedModules = /* @__PURE__ */ new Set();
  let active = true;
  let stopped = false;
  let pendingConfig;
  const activate = () => {
    if (stopped || !active) return;
    const pending = moduleNames.filter((name2) => esmModules.has(name2) && !activatedModules.has(name2));
    if (!pending.length) return;
    try {
      const instance = factory();
      if (instance) {
        if (pendingConfig) instance.updateConfig?.(...pendingConfig);
        instances.push(instance);
        for (const moduleName of pending) activatedModules.add(moduleName);
        onReady(instance);
      } else (0, import_logger.getLogger)().warn(`ESM driver '${name}' loaded but could not be instrumented`);
    } catch (error) {
      (0, import_logger.getLogger)().warn(`ESM driver '${name}' instrumentation failed`, { error });
    }
  };
  try {
    const { Hook } = (0, import_node_module.createRequire)(__lynktraceImportMetaUrl)("import-in-the-middle");
    const hook = new Hook([...moduleNames, ...entryNames.keys()], (exports2, moduleName) => {
      esmModules.set(entryNames.get(moduleName) ?? moduleName, exports2);
      activate();
    });
    const stop = () => {
      stopped = true;
      hook.unhook();
      for (const instance of instances) {
        instance?.disable?.();
        instance?.teardown?.();
      }
      for (const name2 of moduleNames) esmModules.delete(name2);
    };
    stop.enable = () => {
      active = true;
      activate();
      for (const instance of instances) instance?.enable?.();
    };
    stop.disable = () => {
      active = false;
      for (const instance of instances) instance?.disable?.();
    };
    stop.isEnabled = () => active && !stopped;
    stop.updateConfig = (...args) => {
      pendingConfig = args;
      for (const instance of instances) instance.updateConfig?.(...args);
    };
    return stop;
  } catch (error) {
    (0, import_logger.getLogger)().warn(`Unable to install ESM instrumentation hook for '${name}'`, { error });
    return () => {
    };
  }
}
function resolveModuleSafe(moduleName, force = true) {
  if (esmModules.has(moduleName)) return esmModules.get(moduleName);
  try {
    const cwdRequire = (0, import_node_module.createRequire)(process.cwd() + "/package.json");
    try {
      const resolved = cwdRequire.resolve(moduleName);
      if (cwdRequire.cache && cwdRequire.cache[resolved]) {
        return cwdRequire.cache[resolved].exports;
      }
    } catch {
    }
    if (force) {
      try {
        return cwdRequire(moduleName);
      } catch {
      }
    }
  } catch {
  }
  try {
    const localRequire = (0, import_node_module.createRequire)(__lynktraceImportMetaUrl);
    try {
      const resolved = localRequire.resolve(moduleName);
      if (localRequire.cache && localRequire.cache[resolved]) {
        return localRequire.cache[resolved].exports;
      }
    } catch {
    }
    if (force) {
      try {
        return localRequire(moduleName);
      } catch {
      }
    }
  } catch {
  }
  return null;
}
function applyIdempotentPatch(guardSymbol, patchFn) {
  const g = globalThis;
  if (g[guardSymbol]) {
    return false;
  }
  try {
    const teardown = patchFn();
    g[guardSymbol] = true;
    if (typeof teardown === "function") {
      if (!g[TEARDOWN_REGISTRY]) {
        g[TEARDOWN_REGISTRY] = [];
      }
      g[TEARDOWN_REGISTRY].push(() => {
        try {
          teardown();
        } catch (err) {
          (0, import_logger.getLogger)().debug("[SafeWrapper] Teardown threw error", { error: String(err) });
        } finally {
          delete g[guardSymbol];
        }
      });
    }
    return true;
  } catch (err) {
    (0, import_logger.getLogger)().debug("[SafeWrapper] Idempotent patch failed to apply", {
      error: String(err)
    });
    return false;
  }
}
function sanitizeQueryStatement(query, maxLength = 2048) {
  if (typeof query !== "string") {
    if (query == null) return "";
    try {
      return String(query).slice(0, maxLength);
    } catch {
      return "";
    }
  }
  const bounded = query.slice(0, maxLength);
  return bounded.replace(/'(?:[^'\\]|\\.)*'/g, "'?'").replace(/\b(?:\d{16}|\d{4}[ -]\d{4}[ -]\d{4}[ -]\d{4})\b/g, "[REDACTED]");
}
function withSafeSpan(tracer, name, options, execute) {
  let span;
  try {
    span = tracer.startSpan(name, options);
  } catch {
    const noopSpan = {
      spanContext: () => ({ traceId: "", spanId: "", traceFlags: 0 }),
      setAttribute: () => noopSpan,
      setAttributes: () => noopSpan,
      addEvent: () => noopSpan,
      addLink: () => noopSpan,
      addLinks: () => noopSpan,
      setStatus: () => noopSpan,
      updateName: () => noopSpan,
      end: () => {
      },
      isRecording: () => false,
      recordException: () => {
      }
    };
    return execute(noopSpan);
  }
  try {
    const result = execute(span);
    if (result && typeof result.then === "function") {
      return result.then(
        (val) => {
          try {
            span.setStatus({ code: import_api.SpanStatusCode.OK });
            span.end();
          } catch {
          }
          return val;
        },
        (err) => {
          try {
            span.recordException(err instanceof Error ? err : new Error(String(err)));
            span.setStatus({ code: import_api.SpanStatusCode.ERROR, message: err?.message ?? String(err) });
            span.end();
          } catch {
          }
          throw err;
        }
      );
    }
    try {
      span.setStatus({ code: import_api.SpanStatusCode.OK });
      span.end();
    } catch {
    }
    return result;
  } catch (err) {
    try {
      span.recordException(err instanceof Error ? err : new Error(String(err)));
      span.setStatus({ code: import_api.SpanStatusCode.ERROR, message: err?.message ?? String(err) });
      span.end();
    } catch {
    }
    throw err;
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  applyIdempotentPatch,
  deferModuleInstrumentation,
  resolveModuleSafe,
  sanitizeQueryStatement,
  withSafeSpan
});
