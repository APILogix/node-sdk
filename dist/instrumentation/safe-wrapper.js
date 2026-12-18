/**
 * safe-wrapper — defensive foundation for auto-instrumentation modules.
 *
 * Provides:
 * - Fail-open module resolution (zero crashes when optional dependencies are missing)
 * - Process-wide idempotent patching guards
 * - Centralized teardown registration
 * - Non-event-blocking bounded string sanitization (< 50µs)
 * - Safe span execution boundaries
 */
import { createRequire } from 'node:module';
import { SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';
import { getLogger } from '../utils/logger.js';
const TEARDOWN_REGISTRY = Symbol.for('pulse-sdk.auto-instrumentation.teardowns');
const esmModules = new Map();
const ESM_DRIVER_MODULES = new Set(['kafkajs', 'amqplib', 'dynamodb', 'cassandra', 'elasticsearch', 'mssql',
    'sqlite', 'typeorm', 'mikroorm', 'sequelize', 'knex', 'pubsub', 'grpc', 'sqs_sns']);
/** Retry custom driver patches against the real ESM namespace as it loads. */
export function deferModuleInstrumentation(name, factory, onReady) {
    // Disabled factories (e.g. bootstrap DNS) and non-driver factories must not
    // install interception hooks merely because they intentionally return null.
    if (!ESM_DRIVER_MODULES.has(name))
        return () => { };
    const candidates = { pubsub: ['@google-cloud/pubsub'], grpc: ['@grpc/grpc-js'],
        mikroorm: ['@mikro-orm/core'], dynamodb: ['@aws-sdk/client-dynamodb'],
        cassandra: ['cassandra-driver'], elasticsearch: ['@elastic/elasticsearch', '@opensearch-project/opensearch'],
        sqlite: ['better-sqlite3', 'sqlite3'],
        sqs_sns: ['@aws-sdk/client-sqs', '@aws-sdk/client-sns'],
    }[name] ?? [name];
    const requirements = [createRequire(process.cwd() + '/package.json'), createRequire(import.meta.url)];
    const moduleNames = candidates.filter(moduleName => requirements.some(requireModule => {
        try {
            requireModule.resolve(moduleName);
            return true;
        }
        catch (error) {
            // Packages with import-only exports still need native ESM interception.
            return error?.code === 'ERR_PACKAGE_PATH_NOT_EXPORTED';
        }
    }));
    if (moduleNames.length === 0)
        return () => { };
    // Absolute entrypoints also avoid IITM's package-name separator comparison
    // for scoped packages on Windows ("@aws-sdk/client-sqs" versus "\\").
    const entryNames = new Map();
    for (const moduleName of moduleNames) {
        for (const requirement of requirements) {
            try {
                entryNames.set(requirement.resolve(moduleName), moduleName);
            }
            catch { }
        }
    }
    const instances = [];
    const activatedModules = new Set();
    let active = true;
    let stopped = false;
    let pendingConfig;
    const activate = () => {
        if (stopped || !active)
            return;
        const pending = moduleNames.filter(name => esmModules.has(name) && !activatedModules.has(name));
        if (!pending.length)
            return;
        try {
            const instance = factory();
            if (instance) {
                if (pendingConfig)
                    instance.updateConfig?.(...pendingConfig);
                instances.push(instance);
                for (const moduleName of pending)
                    activatedModules.add(moduleName);
                onReady(instance);
            }
            else
                getLogger().warn(`ESM driver '${name}' loaded but could not be instrumented`);
        }
        catch (error) {
            getLogger().warn(`ESM driver '${name}' instrumentation failed`, { error });
        }
    };
    try {
        const { Hook } = createRequire(import.meta.url)('import-in-the-middle');
        const hook = new Hook([...moduleNames, ...entryNames.keys()], (exports, moduleName) => {
            esmModules.set(entryNames.get(moduleName) ?? moduleName, exports);
            activate();
        });
        const stop = () => {
            stopped = true;
            hook.unhook();
            for (const instance of instances) {
                instance?.disable?.();
                instance?.teardown?.();
            }
            for (const name of moduleNames)
                esmModules.delete(name);
        };
        stop.enable = () => { active = true; activate(); for (const instance of instances)
            instance?.enable?.(); };
        stop.disable = () => { active = false; for (const instance of instances)
            instance?.disable?.(); };
        stop.isEnabled = () => active && !stopped;
        stop.updateConfig = (...args) => {
            pendingConfig = args;
            for (const instance of instances)
                instance.updateConfig?.(...args);
        };
        return stop;
    }
    catch (error) {
        getLogger().warn(`Unable to install ESM instrumentation hook for '${name}'`, { error });
        return () => { };
    }
}
/**
 * Safely resolves an optional dependency from the host application's working
 * directory or local module resolution without throwing MODULE_NOT_FOUND.
 */
export function resolveModuleSafe(moduleName, force = true) {
    if (esmModules.has(moduleName))
        return esmModules.get(moduleName);
    try {
        const cwdRequire = createRequire(process.cwd() + '/package.json');
        try {
            const resolved = cwdRequire.resolve(moduleName);
            if (cwdRequire.cache && cwdRequire.cache[resolved]) {
                return cwdRequire.cache[resolved].exports;
            }
        }
        catch { }
        if (force) {
            try {
                return cwdRequire(moduleName);
            }
            catch { }
        }
    }
    catch { }
    try {
        const localRequire = createRequire(import.meta.url);
        try {
            const resolved = localRequire.resolve(moduleName);
            if (localRequire.cache && localRequire.cache[resolved]) {
                return localRequire.cache[resolved].exports;
            }
        }
        catch { }
        if (force) {
            try {
                return localRequire(moduleName);
            }
            catch { }
        }
    }
    catch { }
    return null;
}
/**
 * Applies an idempotent patch guarded by a unique global Symbol.
 * Ensures the patch is applied at most once per process and registers
 * its teardown function in the SDK's central teardown registry.
 */
export function applyIdempotentPatch(guardSymbol, patchFn) {
    const g = globalThis;
    if (g[guardSymbol]) {
        return false;
    }
    try {
        const teardown = patchFn();
        g[guardSymbol] = true;
        if (typeof teardown === 'function') {
            if (!g[TEARDOWN_REGISTRY]) {
                g[TEARDOWN_REGISTRY] = [];
            }
            g[TEARDOWN_REGISTRY].push(() => {
                try {
                    teardown();
                }
                catch (err) {
                    getLogger().debug('[SafeWrapper] Teardown threw error', { error: String(err) });
                }
                finally {
                    delete g[guardSymbol];
                }
            });
        }
        return true;
    }
    catch (err) {
        getLogger().debug('[SafeWrapper] Idempotent patch failed to apply', {
            error: String(err),
        });
        return false;
    }
}
/**
 * Redacts query strings, parameters, or payloads with guaranteed memory bounds.
 * Never executes slow multi-pass regexes on large inputs.
 */
export function sanitizeQueryStatement(query, maxLength = 2048) {
    if (typeof query !== 'string') {
        if (query == null)
            return '';
        try {
            return String(query).slice(0, maxLength);
        }
        catch {
            return '';
        }
    }
    const bounded = query.slice(0, maxLength);
    // Fast sanitization for SQL string literals and hex payloads
    return bounded
        .replace(/'(?:[^'\\]|\\.)*'/g, "'?'")
        .replace(/\b(?:\d{16}|\d{4}[ -]\d{4}[ -]\d{4}[ -]\d{4})\b/g, '[REDACTED]');
}
/**
 * Wraps a synchronous or asynchronous driver operation in a safe OpenTelemetry span.
 * Guarantees that any instrumentation failure never affects host application execution.
 */
export function withSafeSpan(tracer, name, options, execute) {
    let span;
    try {
        span = tracer.startSpan(name, options);
    }
    catch {
        // Fail-open: if span creation throws, run the user operation uninstrumented.
        const noopSpan = {
            spanContext: () => ({ traceId: '', spanId: '', traceFlags: 0 }),
            setAttribute: () => noopSpan,
            setAttributes: () => noopSpan,
            addEvent: () => noopSpan,
            addLink: () => noopSpan,
            addLinks: () => noopSpan,
            setStatus: () => noopSpan,
            updateName: () => noopSpan,
            end: () => { },
            isRecording: () => false,
            recordException: () => { },
        };
        return execute(noopSpan);
    }
    try {
        const result = execute(span);
        if (result && typeof result.then === 'function') {
            return result.then((val) => {
                try {
                    span.setStatus({ code: SpanStatusCode.OK });
                    span.end();
                }
                catch { }
                return val;
            }, (err) => {
                try {
                    span.recordException(err instanceof Error ? err : new Error(String(err)));
                    span.setStatus({ code: SpanStatusCode.ERROR, message: err?.message ?? String(err) });
                    span.end();
                }
                catch { }
                throw err;
            });
        }
        try {
            span.setStatus({ code: SpanStatusCode.OK });
            span.end();
        }
        catch { }
        return result;
    }
    catch (err) {
        try {
            span.recordException(err instanceof Error ? err : new Error(String(err)));
            span.setStatus({ code: SpanStatusCode.ERROR, message: err?.message ?? String(err) });
            span.end();
        }
        catch { }
        throw err;
    }
}
