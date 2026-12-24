import { createHash } from 'node:crypto';
import { withTracingSuppressed } from '../utils/otel-suppress.js';
import { runtimeModules } from './runtime-modules.js';
import { sdkInitOptionsSchema } from '../types/config.js';
import { client } from './client.js';
import { SDKError } from './errors.js';
import { BACKEND_BASE_URL, DEFAULT_REMOTE_CONFIG, logMissingIngestOriginOnce, resolveApiBaseUrl } from '../constants/defaults.js';
import { waitForShutdownCompletion, registerSignalHandlers, resetSignalHandlers, registerExitPersistenceHandler, registerBeforeExitFlushHandler, resetBeforeExitFlushHandler, isSDKShuttingDown } from './lifecycle.js';
import { getLogger, setDebugMode, setLogLevel } from '../utils/logger.js';
import { RemoteConfigClient } from './remote-config-client.js';
import { validateApiKey } from './api-key.js';
import { assertRemoteConfig } from './config-validator.js';
import { classifyError, isPermanentError } from './retry-classifier.js';
import { BackgroundRecoveryWorker } from './recovery-worker.js';
import { ConfigManager } from './config-manager.js';
import { ConfigApplier } from './config-applier.js';
import { KillswitchEngine } from './killswitch-engine.js';
import { EntitlementGate } from './entitlement-gate.js';
import { SamplingEngine } from './sampling-engine.js';
import { FeatureController } from './feature-controller.js';
import { LimitsEngine } from './limits-engine.js';
import { SecurityScrubber } from '../processors/security-scrubber.js';
import { TransportRouter } from '../transport/transport-router.js';
import { closePipelineWorker } from '../processors/pipeline-dispatch.js';
import { SerializationPool } from '../transport/serialization-pool.js';
import { tenantGovernor } from './tenant-isolation.js';
import { adaptivePressure } from '../utils/adaptive-pressure.js';
import { quotaController } from './quota-controller.js';
import { costGovernor } from '../utils/cost-governor.js';
import { cardinalityGovernor } from '../utils/cardinality-governor.js';
import { TRACING_DEFAULTS } from '../constants/internal-defaults.js';
import { setupGlobalErrorHandlers, resetGlobalErrorHandlers } from '../instrumentation/global-errors.js';
import { metricsRegistry } from '../metrics/registry.js';
import { LoggingSubsystem } from '../subsystems/logging-subsystem.js';
import { RuntimeMetricsSubsystem } from '../subsystems/runtime-metrics-subsystem.js';
import { getSessionManager, resetSessionManager } from '../session/session-manager.js';
import { processEvent } from './event-pipeline.js';
import { eventQueue } from '../transport/queue.js';
import { persistentStorage } from '../storage/persistent-storage.js';
import { persistenceGovernor } from '../storage/persistence-governor.js';
import { initializePlugins } from '../plugins/index.js';
import { slowRequestDetector } from '../processors/slow-request-detector.js';
import { errorDeduplicator } from '../processors/deduplicator.js';
import { detectResourcesAsync } from '../utils/resource-detector.js';
import { sanitizeResourceAttributes } from '../utils/resource-context.js';
import { resolveMaxMemoryMb } from '../utils/memory-detector.js';
const MAX_EVENT_PROCESSORS = 64;
export const DEFAULT_ACTIVATE_TIMEOUT_MS = 30_000;
export const MIN_ACTIVATE_TIMEOUT_MS = 5_000;
export const MAX_ACTIVATE_TIMEOUT_MS = 120_000;
/** Resolve and clamp the local activateSDK() deadline (never reuses initTimeoutMs). */
export function resolveActivateTimeoutMs(value) {
    if (typeof value !== 'number' || !Number.isFinite(value))
        return DEFAULT_ACTIVATE_TIMEOUT_MS;
    return Math.min(MAX_ACTIVATE_TIMEOUT_MS, Math.max(MIN_ACTIVATE_TIMEOUT_MS, Math.floor(value)));
}
const ACTIVATE_TIMEOUT_SENTINEL = Symbol('lynktrace.activateTimeout');
let loadedFullModules = null;
let fullModulesPromise = null;
function loadFullModules() {
    if (loadedFullModules)
        return Promise.resolve(loadedFullModules);
    if (!fullModulesPromise) {
        fullModulesPromise = Promise.all([
            import('../tracing/tracer.js'),
            import('../instrumentation/auto-instrument.js'),
            import('../metrics/otel-adapter.js'),
        ]).then(([tracer, autoInstrument, otelMetricsMod]) => {
            loadedFullModules = { tracer, autoInstrument, otelMetricsMod };
            return loadedFullModules;
        }).catch(err => {
            fullModulesPromise = null;
            throw err;
        });
    }
    return fullModulesPromise;
}
function disableTelemetryAfterActivationTimeout(expectedManager, expectedOptions) {
    // Never clobber a newer init() that replaced singletons after this activation timed out.
    if (expectedOptions !== undefined && client.options !== expectedOptions)
        return;
    if (expectedManager !== undefined) {
        const currentManager = ConfigManager.getCurrent();
        if (currentManager !== expectedManager && currentManager !== null)
            return;
    }
    try {
        BackgroundRecoveryWorker.stop();
    }
    catch { }
    try {
        closePipelineWorker();
    }
    catch { }
    try {
        tenantGovernor.shutdown();
    }
    catch { }
    try {
        costGovernor.shutdown();
    }
    catch { }
    try {
        cardinalityGovernor.shutdown();
    }
    catch { }
    try {
        errorDeduplicator.stop();
    }
    catch { }
    try {
        metricsRegistry.stop();
    }
    catch { }
    try {
        adaptivePressure.stop();
    }
    catch { }
    try {
        runtimeModules.cron?.reset();
    }
    catch { }
    try {
        runtimeModules.profiling?.reset();
    }
    catch { }
    try {
        LoggingSubsystem.reset();
    }
    catch { }
    try {
        resetGlobalErrorHandlers();
    }
    catch { }
    try {
        runtimeModules.autoInstrument?.resetAutoInstrumentations();
    }
    catch { }
    try {
        resetSignalHandlers();
    }
    catch { }
    try {
        resetBeforeExitFlushHandler();
    }
    catch { }
    // Do not await resets that might themselves block on a stuck component;
    // kick them off so worker threads and storage timers still tear down.
    try {
        void TransportRouter.reset().catch(() => undefined);
    }
    catch { }
    try {
        void SerializationPool.reset().catch(() => undefined);
    }
    catch { }
    try {
        void persistentStorage.shutdown().catch(() => undefined);
    }
    catch { }
    try {
        FeatureController.reset();
    }
    catch { }
    try {
        KillswitchEngine.reset();
    }
    catch { }
    try {
        EntitlementGate.reset();
    }
    catch { }
    try {
        SamplingEngine.reset();
    }
    catch { }
    try {
        LimitsEngine.reset();
    }
    catch { }
    try {
        SecurityScrubber.reset();
    }
    catch { }
    try {
        ConfigManager.reset();
    }
    catch { }
    try {
        client.clearExtensions();
    }
    catch { }
    try {
        client.clearConfig();
    }
    catch { }
    if (client.getState() !== 'stopping' && client.getState() !== 'stopped') {
        try {
            client.setState('disabled');
        }
        catch { }
    }
    try {
        client.setDisabledReason('disabled: activation-timeout');
    }
    catch { }
}
/**
 * Initialize from exactly one complete remote snapshot returned by POST
 * /v1/init. Failure is fail-open to the host application but does not invent
 * a runtime configuration or start telemetry with defaults.
 */
export async function init(options) {
    const initStartTime = Date.now();
    let normalizedOptions;
    if (typeof options === 'string') {
        normalizedOptions = { apiKey: options };
    }
    else if (options && typeof options === 'object') {
        normalizedOptions = { ...options };
    }
    else {
        normalizedOptions = { apiKey: '' };
    }
    // Fallback to environment variables if apiKey is not explicitly set
    if (!normalizedOptions.apiKey && typeof process !== 'undefined' && process.env) {
        const envKey = process.env['LYNKTRACE_API_KEY'] || process.env['PULSE_API_KEY'] || process.env['PULSE_KEY'];
        if (envKey && typeof envKey === 'string' && envKey.trim().length > 0) {
            normalizedOptions = { ...normalizedOptions, apiKey: envKey.trim() };
        }
    }
    await waitForShutdownCompletion();
    if (isSDKShuttingDown() || client.getState() === 'stopping') {
        return undefined;
    }
    if (client.getState() === 'stopped') {
        client.setState('created');
    }
    // Initialization owns lifecycle state from the moment its promise is
    // published. A concurrent malformed call is an inert no-op; it must never
    // reset instrumentation, buffers, or the state machine underneath startup.
    const existing = client.getInitPromise();
    if (existing) {
        const validationError = checkInitOptions(normalizedOptions);
        if (validationError) {
            getLogger().warn('Ignoring invalid init options while initialization is in progress', {
                error: validationError.message,
            });
            return existing;
        }
        if (!client.hasSamePendingIdentity(normalizedOptions)) {
            throw new SDKError('Telemetry initialization already in progress with different options', 'SDK_INIT_IN_PROGRESS');
        }
        return existing;
    }
    setDebugMode(normalizedOptions.debug ?? false);
    if (normalizedOptions.logLevel)
        setLogLevel(normalizedOptions.logLevel);
    if (client.initialized) {
        const validationError = checkInitOptions(normalizedOptions);
        if (validationError) {
            getLogger().warn('Ignoring invalid re-initialization options; keeping current SDK configuration', {
                error: validationError.message,
            });
            return ConfigManager.getInstance().getConfig();
        }
        if (!client.hasSameIdentity(normalizedOptions)) {
            throw new SDKError('Telemetry already initialized with different options', 'SDK_ALREADY_INITIALIZED');
        }
        return ConfigManager.getInstance().getConfig();
    }
    const validationError = checkInitOptions(normalizedOptions);
    if (validationError) {
        const logger = getLogger();
        if (validationError.code === 'INVALID_API_KEY' || validationError.code === 'SDK_API_KEY_MISSING') {
            logger.error('SDK disabled: missing or invalid API key');
        }
        else {
            logger.error('SDK disabled: invalid telemetry init options');
        }
        runtimeModules.autoInstrument?.resetAutoInstrumentations();
        eventQueue.drainAll();
        await enterDormantState(validationError, normalizedOptions);
        if (client.getState() !== 'stopping' && client.getState() !== 'stopped') {
            try {
                client.setState('disabled');
            }
            catch { }
        }
        return undefined;
    }
    const overallDeadlineMs = normalizedOptions.initTimeoutMs ?? 3_000;
    if (client.getState() === 'recovering') {
        if (!client.hasSameIdentity(normalizedOptions)) {
            throw new SDKError('Telemetry initialization already in progress with different options', 'SDK_INIT_IN_PROGRESS');
        }
        BackgroundRecoveryWorker.stop();
    }
    if (normalizedOptions.nonBlocking) {
        client.setPendingIdentity(normalizedOptions);
        const operation = new Promise(resolve => setImmediate(resolve))
            .then(() => {
            if (client.getInitPromise() !== operation)
                return undefined;
            if (isSDKShuttingDown() || client.getState() === 'stopping' || client.getState() === 'stopped')
                return undefined;
            return initialize(normalizedOptions, overallDeadlineMs);
        })
            .catch(() => undefined)
            .finally(() => {
            if (client.getInitPromise() !== operation)
                return;
            client.clearPendingIdentity();
            client.setInitPromise(null);
        });
        client.setInitPromise(operation);
        return DEFAULT_REMOTE_CONFIG;
    }
    client.setPendingIdentity(normalizedOptions);
    const operation = initialize(normalizedOptions, overallDeadlineMs);
    client.setInitPromise(operation);
    try {
        return await operation;
    }
    finally {
        if (client.getInitPromise() === operation) {
            client.clearPendingIdentity();
            client.setInitPromise(null);
        }
    }
}
async function initialize(options, budgetMs) {
    const logger = getLogger();
    if (isSDKShuttingDown() || client.getState() === 'stopping' || client.getState() === 'stopped') {
        return undefined;
    }
    client.setOptions(options);
    client.initBreadcrumbs(100);
    client.setState('initializing');
    const stopped = () => isSDKShuttingDown() || client.getState() !== 'initializing' || client.options !== options;
    const resolvedBaseUrl = resolveApiBaseUrl();
    if (!resolvedBaseUrl) {
        logMissingIngestOriginOnce(msg => logger.error(msg));
        TransportRouter.getInstance()?.disable();
        try {
            client.setState('disabled');
        }
        catch { }
        try {
            client.setDisabledReason('disabled: missing-origin');
        }
        catch { }
        return undefined;
    }
    let coldBootstrap = false;
    if (options.mode !== 'light') {
        const { autoInstrument } = await loadFullModules();
        coldBootstrap = await autoInstrument.prepareBootstrap(stopped);
        if (stopped())
            return undefined;
        autoInstrument.registerBootstrapAutoInstrumentations();
    }
    // The first fetch can synchronously load Node's HTTP client. Let timers
    // and pending application I/O run after installing the cold hooks.
    if (coldBootstrap) {
        await new Promise(resolve => setImmediate(resolve));
        if (stopped())
            return undefined;
    }
    logger.info('Telemetry initialization started', {
        endpoint: '/v1/init',
    });
    const overallTimeoutMs = budgetMs ?? options.initTimeoutMs ?? 3_000;
    let timeoutTimer;
    let initTimedOut = false;
    try {
        // Startup performs one config operation. Transient failures may use the
        // bounded /v1/init retry; there is no config prefetch, fallback, or
        // immediate /v1/sdk-config request.
        const remoteClient = new RemoteConfigClient({
            apiKey: options.apiKey,
            initTimeoutMs: overallTimeoutMs,
            initRetries: options.initRetries,
        });
        const initAbortController = new AbortController();
        const timeoutPromise = new Promise((_, reject) => {
            timeoutTimer = setTimeout(() => {
                initTimedOut = true;
                initAbortController.abort();
                reject(new SDKError('Control-plane request timed out', 'NETWORK_ERROR', {
                    reason: 'timeout',
                    timeoutMs: overallTimeoutMs,
                }));
            }, overallTimeoutMs);
        });
        // Scope initTimeoutMs strictly to the /v1/init control-plane request;
        // local activateSDK() setup (module imports, plugins, inspector connect,
        // replay) must not fail as a "Control-plane request timed out".
        const requestPromise = remoteClient.initialize(initAbortController.signal);
        requestPromise.catch(() => undefined);
        const response = await Promise.race([requestPromise, timeoutPromise]);
        if (timeoutTimer) {
            clearTimeout(timeoutTimer);
            timeoutTimer = undefined;
        }
        const cancelled = () => initTimedOut || isSDKShuttingDown() || client.getState() === 'stopping' || client.getState() === 'stopped';
        if (cancelled()) {
            return undefined;
        }
        return await activateSDK(remoteClient, response, options, 'cold_start', cancelled);
    }
    catch (error) {
        if (isSDKShuttingDown() || client.getState() === 'stopping' || client.getState() === 'stopped') {
            return undefined;
        }
        logger.error('Telemetry initialization failed; entering dormant state', { error });
        await enterDormantState(error, options);
        if (initTimedOut && client.getState() !== 'stopping' && client.getState() !== 'stopped') {
            try {
                client.setDisabledReason('disabled: init-timeout');
            }
            catch { }
        }
        return undefined;
    }
    finally {
        if (timeoutTimer)
            clearTimeout(timeoutTimer);
    }
}
export async function activateSDK(remoteClient, response, options, mode = 'cold_start', isCancelled) {
    const logger = getLogger();
    const manager = ConfigManager.getInstance();
    const activateTimeoutMs = resolveActivateTimeoutMs(options.activateTimeoutMs);
    let activateTimedOut = false;
    let activateExpiryWarned = false;
    let activateTimer;
    // A deadline can reset the singleton while a plugin or detector is pending.
    // Never let the previous activation install hooks into its replacement.
    const cancelled = () => activateTimedOut || isCancelled?.() || isSDKShuttingDown()
        || client.getState() === 'stopping' || client.getState() === 'stopped'
        || ConfigManager.getCurrent() !== manager;
    if (cancelled())
        return undefined;
    const timeoutPromise = new Promise((_, reject) => {
        activateTimer = setTimeout(() => {
            activateTimedOut = true;
            if (!activateExpiryWarned) {
                activateExpiryWarned = true;
                logger.warn('Local telemetry activation timed out; disabling telemetry and failing open', {
                    activateTimeoutMs,
                    mode,
                });
            }
            reject(ACTIVATE_TIMEOUT_SENTINEL);
        }, activateTimeoutMs);
    });
    const activationBody = (async () => {
        assertRemoteConfig(response.config);
        const config = manager.initialize(remoteClient, response.config);
        client.setInitResponse(response);
        client.applyRemoteIdentity(config);
        const killswitchEngine = KillswitchEngine.initialize(config.killswitches);
        const isAdaptive = config.sampling.adaptive ??
            config.features.adaptiveSampling ??
            false;
        const samplingEngine = SamplingEngine.initialize(config.sampling, {
            adaptive: isAdaptive,
        });
        const featureController = FeatureController.initialize(config.features);
        const limitsEngine = LimitsEngine.initialize(config.limits);
        const securityScrubber = SecurityScrubber.initialize(config.privacy);
        const entitlementGate = EntitlementGate.initialize(config.entitlements);
        tenantGovernor.configure(config.limits.tenantGovernance);
        tenantGovernor.start();
        persistenceGovernor.configure(config.limits.persistenceGovernance);
        SerializationPool.initialize(1);
        // Disk replay is required before initialization completes, but it does not
        // depend on transport construction or subsystem registration. Start it
        // early so its file I/O overlaps SDK-owned CPU setup instead of extending
        // the application readiness path.
        const persistedEventsPromise = setupPersistentStorage(options.apiKey, config, options);
        const ownsSingleton = () => client.options === options && (ConfigManager.getCurrent() === manager || ConfigManager.getCurrent() === null);
        const transportRouter = await TransportRouter.initialize(config.transport, options.apiKey, undefined, config.limits);
        if (cancelled()) {
            try {
                void transportRouter.shutdown().catch(() => undefined);
            }
            catch { }
            if (TransportRouter.getInstance() === transportRouter) {
                try {
                    void TransportRouter.reset().catch(() => undefined);
                }
                catch { }
            }
            return undefined;
        }
        if (config.killswitches.disableTransport || config.killswitches.disableSDK)
            transportRouter.disable();
        killswitchEngine.registerSubsystem('disableTransport', {
            shutdown: () => transportRouter.disable(),
            startup: () => {
                if (!manager.getConfig().killswitches.disableSDK)
                    transportRouter.enable();
            },
        });
        killswitchEngine.registerSubsystem('disableSDK', {
            shutdown: () => transportRouter.disable(),
            startup: () => {
                if (!manager.getConfig().killswitches.disableTransport)
                    transportRouter.enable();
            },
        });
        costGovernor.updateFromConfig({
            maxSpansPerTrace: config.limits.maxSpansPerTrace,
            maxTraceDurationMs: config.tracing?.maxTraceDurationMs ?? TRACING_DEFAULTS.maxTraceDurationMs,
        });
        costGovernor.start();
        if (config.metrics) {
            cardinalityGovernor.configure({
                maxTotalSeries: config.metrics.cardinalityLimit,
                maxDimensionsPerMetric: config.metrics.maxDimensionsPerMetric,
                maxSeriesPerMetric: config.metrics.maxSeriesPerMetric,
            });
        }
        cardinalityGovernor.start();
        eventQueue.configure(config.limits.maxQueueSize);
        if (options.plugins?.length)
            await initializePlugins(options.plugins, config, client.metadata);
        if (cancelled()) {
            if (ownsSingleton()) {
                try {
                    client.clearExtensions();
                }
                catch { }
            }
            return undefined;
        }
        const eventProcessors = options.eventProcessors ?? [];
        if (eventProcessors.length > MAX_EVENT_PROCESSORS) {
            logger.warn('Ignoring event processors beyond the configured maximum', {
                configuredProcessors: eventProcessors.length,
                maxProcessors: MAX_EVENT_PROCESSORS,
            });
        }
        for (const processor of eventProcessors.slice(0, MAX_EVENT_PROCESSORS)) {
            client.registerEventProcessor(processor);
        }
        if (options.sourceMaps) {
            const { sourceMapResolver } = await import('../processors/source-map-resolver.js');
            sourceMapResolver.configure({
                sourceMapPaths: options.sourceMaps.paths ? [...options.sourceMaps.paths] : [],
                allowRemoteSourceMaps: options.sourceMaps.allowRemote ?? false,
                embedSourceContent: options.sourceMaps.embedSourceContent ?? false,
            });
        }
        if (options.handleSignals !== false) {
            registerSignalHandlers();
        }
        getSessionManager();
        errorDeduplicator.start();
        metricsRegistry.start();
        configureAdaptivePressure(config);
        adaptivePressure.start();
        // Dynamic module loading is independent of the remaining local setup.
        // Await it before the SDK accepts capture traffic below.
        const payloadScrubberPromise = configurePayloadScrubber(config);
        void payloadScrubberPromise.catch(() => { });
        const isLight = options.mode === 'light';
        const fullMods = isLight ? null : await loadFullModules();
        const resources = await withTracingSuppressed(() => detectResourcesAsync(client.metadata.sdkVersion, undefined, {
            enabled: options.resourceDetection?.cloudMetadata !== false && !client.resource?.['cloud.region'],
            timeoutMs: options.resourceDetection?.timeoutMs ?? 300,
            useOtelResources: !isLight,
        }));
        if (cancelled())
            return undefined;
        client.setDetectedResource(sanitizeResourceAttributes(resources));
        const startTracing = async () => {
            if (cancelled() || !fullMods)
                return;
            const active = manager.getConfig();
            if (active.killswitches.disableTracing)
                return;
            fullMods.tracer.initTracer(active, (client.resource ?? resources), options.tailSampling !== false, options.otlpTraces);
            fullMods.autoInstrument.registerAutoInstrumentations();
            await fullMods.autoInstrument.waitForPendingInstrumentations();
            if (cancelled() && ownsSingleton()) {
                await stopTracing();
            }
        };
        const stopTracing = async () => {
            if (!fullMods)
                return;
            await fullMods.tracer.shutdownTracer();
            fullMods.autoInstrument.resetAutoInstrumentations();
        };
        if (options.mode !== 'light')
            await featureController.register('tracing', startTracing, stopTracing);
        if (cancelled())
            return undefined;
        killswitchEngine.registerSubsystem('disableTracing', {
            shutdown: stopTracing,
            startup: () => {
                if (featureController.isEnabled('tracing'))
                    return startTracing();
            },
        });
        const startMetrics = () => {
            if (cancelled() || !fullMods)
                return;
            const active = manager.getConfig();
            if (active.killswitches.disableMetrics)
                return;
            fullMods.otelMetricsMod.otelMetrics.init({
                service: active.sdk.service ?? active.sdk.projectId,
                environment: client.metadata.environment,
                release: client.metadata.release,
            }, {
                maxHistogramBuckets: 160,
                percentiles: [50, 75, 90, 95, 99],
                cardinalityLimit: active.metrics?.cardinalityLimit ?? 2_000,
                otlp: options.otlpMetrics,
            }, (client.resource ?? resources));
        };
        RuntimeMetricsSubsystem.getInstance().configure(config);
        const stopMetrics = async () => {
            RuntimeMetricsSubsystem.getInstance().stop();
            if (fullMods)
                await fullMods.otelMetricsMod.otelMetrics.shutdown();
        };
        await featureController.register('metrics', startMetrics, stopMetrics);
        if (cancelled())
            return undefined;
        killswitchEngine.registerSubsystem('disableMetrics', {
            shutdown: stopMetrics,
            startup: () => {
                if (featureController.isEnabled('metrics'))
                    startMetrics();
            },
        });
        await featureController.register('errors', () => {
            if (cancelled())
                return;
            const active = manager.getConfig();
            if (!active.killswitches.disableErrors && EntitlementGate.isAllowed('errors'))
                setupGlobalErrorHandlers();
        }, () => resetGlobalErrorHandlers());
        if (cancelled())
            return undefined;
        killswitchEngine.registerSubsystem('disableErrors', {
            shutdown: () => resetGlobalErrorHandlers(),
            startup: () => {
                if (featureController.isEnabled('errors') && EntitlementGate.isAllowed('errors'))
                    setupGlobalErrorHandlers();
            },
        });
        let otlpLogPipeline = null;
        await featureController.register('logging', async () => {
            if (cancelled())
                return;
            const active = manager.getConfig();
            if (!isLight && options.otlpLogs && !otlpLogPipeline) {
                const { createOtlpLogPipeline } = await import('../logs/otlp-log-processor.js');
                if (cancelled())
                    return;
                const baseAttrs = {
                    'service.name': active.sdk.service ?? active.sdk.projectId,
                    'service.version': client.metadata.release,
                    'deployment.environment.name': client.metadata.environment,
                };
                const rawRes = (client.resource ?? resources);
                for (const [k, v] of Object.entries(rawRes)) {
                    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')
                        baseAttrs[k] = v;
                }
                otlpLogPipeline = createOtlpLogPipeline(options.otlpLogs, baseAttrs);
            }
            const subsystem = LoggingSubsystem.initialize(active, otlpLogPipeline ? event => { otlpLogPipeline?.emit(event); } : event => { processEvent(event); }, client.metadata);
            if (!killswitchEngine.isKilled('disableLogs') && EntitlementGate.isAllowed('logging'))
                subsystem.start();
        }, async () => {
            LoggingSubsystem.reset();
            if (otlpLogPipeline) {
                const current = otlpLogPipeline;
                otlpLogPipeline = null;
                await current.shutdown();
            }
        });
        if (cancelled())
            return undefined;
        killswitchEngine.registerSubsystem('disableLogs', {
            shutdown: () => LoggingSubsystem.getInstance()?.stop(),
            startup: () => {
                if (EntitlementGate.isAllowed('logging'))
                    LoggingSubsystem.getInstance()?.start();
            },
        });
        if (fullMods)
            await featureController.register('profiling', async () => {
                if (cancelled())
                    return;
                const active = manager.getConfig();
                const { ProfilingSubsystem } = await import('../subsystems/profiling-subsystem.js');
                if (cancelled())
                    return;
                const subsystem = ProfilingSubsystem.initialize(active, event => { processEvent(event); }, client.metadata);
                if (!killswitchEngine.isKilled('disableProfiling') && EntitlementGate.isAllowed('profiling')) {
                    await subsystem.start();
                    if (cancelled()) {
                        try {
                            await subsystem.stop();
                        }
                        catch { }
                        if (ProfilingSubsystem.getInstance() === subsystem) {
                            try {
                                ProfilingSubsystem.reset();
                            }
                            catch { }
                        }
                    }
                }
            }, async () => { await runtimeModules.profiling?.stopAndReset(); });
        if (cancelled())
            return undefined;
        killswitchEngine.registerSubsystem('disableProfiling', {
            shutdown: async () => { await runtimeModules.profiling?.getInstance()?.stop(); },
            startup: async () => {
                if (EntitlementGate.isAllowed('profiling'))
                    await runtimeModules.profiling?.getInstance()?.start();
            },
        });
        await featureController.register('crons', async () => {
            if (cancelled())
                return;
            const { CronSubsystem } = await import('../subsystems/cron-subsystem.js');
            if (cancelled())
                return;
            CronSubsystem.initialize(event => { processEvent(event); }, client.metadata, manager.getConfig().crons);
        }, () => runtimeModules.cron?.reset());
        if (cancelled())
            return undefined;
        manager.setApplier(new ConfigApplier({
            identity: async ({ previous, current }) => {
                client.applyRemoteIdentity(current);
                LoggingSubsystem.getInstance()?.updateMetadata(client.metadata);
                runtimeModules.profiling?.getInstance()?.updateMetadata(client.metadata);
                runtimeModules.cron?.getInstance()?.updateMetadata(client.metadata);
                // OTel Resource identity is immutable. Restart only providers that
                // remained active; feature/killswitch transitions own starts/stops.
                if (previous.features.tracing && current.features.tracing
                    && !previous.killswitches.disableTracing && !current.killswitches.disableTracing) {
                    await stopTracing();
                    await startTracing();
                }
                if (previous.features.metrics && current.features.metrics
                    && !previous.killswitches.disableMetrics && !current.killswitches.disableMetrics) {
                    await stopMetrics();
                    startMetrics();
                }
            },
            killswitches: async ({ diff, current }) => {
                await killswitchEngine.handleConfigChange(diff, current);
            },
            sampling: ({ diff, current }) => {
                samplingEngine.handleConfigChange(diff, current);
                if (diff.changes.has('sampling.profiles'))
                    updateProfilingConfig(current);
            },
            features: async ({ diff, current }) => {
                await featureController.handleConfigChange(diff, current);
                if (pressureFeaturesChanged(diff))
                    configureAdaptivePressure(current);
                RuntimeMetricsSubsystem.getInstance().handleConfigChange(diff, current);
            },
            limits: ({ diff, current }) => {
                limitsEngine.handleConfigChange(diff, current);
                if (diff.changes.has('limits.tenantGovernance')) {
                    tenantGovernor.configure(current.limits.tenantGovernance);
                }
                persistenceGovernor.configure(current.limits.persistenceGovernance);
                if (diff.changes.has('limits.maxMemoryMb'))
                    configureAdaptivePressure(current);
                if (diff.changes.has('limits.maxQueueSize'))
                    eventQueue.configure(current.limits.maxQueueSize);
                if (diff.changes.has('limits.maxSpansPerTrace') || diff.changes.has('tracing.maxTraceDurationMs')) {
                    costGovernor.updateFromConfig({
                        maxSpansPerTrace: current.limits.maxSpansPerTrace,
                        maxTraceDurationMs: current.tracing?.maxTraceDurationMs ?? TRACING_DEFAULTS.maxTraceDurationMs,
                    });
                }
            },
            privacy: async ({ diff, current }) => {
                securityScrubber.handleConfigChange(diff, current);
                await configurePayloadScrubber(current);
            },
            transport: async ({ diff, current }) => {
                await transportRouter.handleConfigChange(diff, current);
            },
            instrumentation: ({ diff, previous, current }) => {
                if (options.mode === 'light')
                    return;
                const tracingLifecycleChanged = diff.sdkChanged
                    || diff.changes.has('features.tracing')
                    || diff.changes.has('killswitches.disableTracing')
                    || diff.changes.has('entitlements.tracing')
                    || diff.changes.has('entitlements.customSpans');
                // A lifecycle transition starts/stops instrumentation from the new
                // snapshot. Rebuild only when tracing remained active throughout.
                if (fullMods && !tracingLifecycleChanged
                    && previous.features.tracing && current.features.tracing
                    && !killswitchEngine.isKilled('disableTracing')) {
                    fullMods.autoInstrument.resetAutoInstrumentations();
                    fullMods.autoInstrument.registerAutoInstrumentations();
                }
            },
            entitlements: async ({ diff, current }) => {
                await entitlementGate.handleConfigChange(diff, current);
                if (fullMods && (diff.changes.has('entitlements.tracing') || diff.changes.has('entitlements.customSpans'))
                    && current.features.tracing && !current.killswitches.disableTracing) {
                    fullMods.autoInstrument.resetAutoInstrumentations();
                    fullMods.autoInstrument.registerAutoInstrumentations();
                }
                if (diff.changes.has('entitlements.logging')) {
                    if (current.entitlements.logging && current.features.logging && !current.killswitches.disableLogs) {
                        LoggingSubsystem.getInstance()?.start();
                    }
                    else {
                        LoggingSubsystem.getInstance()?.stop();
                    }
                }
                if (fullMods && diff.changes.has('entitlements.profiling')
                    && current.entitlements.profiling && current.features.profiling
                    && !current.killswitches.disableProfiling) {
                    await runtimeModules.profiling?.getInstance()?.start();
                }
                if (diff.changes.has('entitlements.errors')) {
                    if (current.entitlements.errors && current.features.errors && !current.killswitches.disableErrors) {
                        setupGlobalErrorHandlers();
                    }
                    else {
                        resetGlobalErrorHandlers();
                    }
                }
            },
            offlineQueue: ({ current }) => {
                if (options.offlineQueue === undefined || options.offlineQueue === true) {
                    persistentStorage.updateLimits({
                        enabled: options.offlineQueue === true || current.offlineQueue?.enabled === true,
                        maxFileSizeBytes: current.offlineQueue?.maxFileSizeBytes,
                        maxEvents: current.offlineQueue?.maxEvents,
                        eventTtlMs: current.offlineQueue?.eventTtlMs,
                        ioTimeoutMs: current.offlineQueue?.ioTimeoutMs,
                    });
                }
            },
            metrics: ({ diff, current }) => {
                RuntimeMetricsSubsystem.getInstance().handleConfigChange(diff, current);
                if (current.metrics) {
                    cardinalityGovernor.configure({
                        maxTotalSeries: current.metrics.cardinalityLimit,
                        maxDimensionsPerMetric: current.metrics.maxDimensionsPerMetric,
                        maxSeriesPerMetric: current.metrics.maxSeriesPerMetric,
                    });
                }
            },
            tracing: ({ current }) => {
                costGovernor.updateFromConfig({
                    maxSpansPerTrace: current.limits.maxSpansPerTrace,
                    maxTraceDurationMs: current.tracing?.maxTraceDurationMs ?? TRACING_DEFAULTS.maxTraceDurationMs,
                });
            },
        }));
        // Await any asynchronous instrumentation setups (e.g. Axios ESM patching)
        if (fullMods)
            await fullMods.autoInstrument.waitForPendingInstrumentations();
        // Only now may capture paths leave the pre-init buffer.
        await payloadScrubberPromise;
        // Final shutdown/timeout check before marking initialized
        if (cancelled())
            return undefined;
        const persistedEvents = await persistedEventsPromise;
        if (cancelled())
            return undefined;
        registerBeforeExitFlushHandler();
        registerExitPersistenceHandler();
        client.markInitialized();
        persistentStorage.watchVolume(events => replayBufferedEvents(events, transportRouter));
        filterBufferedEvents(config);
        // Do not make application readiness wait for queued network delivery. The
        // persistent store keeps replayed items durable until the server ACKs them.
        setImmediate(() => {
            void replayBufferedEvents(persistedEvents, transportRouter).catch(error => {
                logger.warn('Background offline event replay failed; events remain eligible for a later replay', { error });
            });
        });
        adaptivePressure.resetWarmup();
        const pressureSnapshot = adaptivePressure.getSnapshot();
        const quotaSnapshot = quotaController.getSnapshot();
        logger.info('Telemetry initialized from remote configuration', {
            mode,
            sdkVersion: client.metadata.sdkVersion,
            projectId: config.sdk.projectId,
            activeSubsystems: featureController.getActiveSubsystems(),
            pressureState: pressureSnapshot.state,
            pressureScore: pressureSnapshot.score,
            quotaState: quotaSnapshot.state,
        });
        return manager.getConfig();
    })();
    activationBody.catch(() => undefined);
    try {
        return await Promise.race([activationBody, timeoutPromise]);
    }
    catch (error) {
        if (error === ACTIVATE_TIMEOUT_SENTINEL || activateTimedOut) {
            disableTelemetryAfterActivationTimeout(manager, options);
            return undefined;
        }
        if (cancelled())
            return undefined;
        logger.error('Telemetry activation failed; entering dormant state', { error });
        await enterDormantState(error, options);
        return undefined;
    }
    finally {
        if (activateTimer) {
            clearTimeout(activateTimer);
            activateTimer = undefined;
        }
    }
}
function checkInitOptions(options) {
    try {
        validateApiKey(options.apiKey);
    }
    catch (err) {
        if (err instanceof SDKError)
            return err;
        return new SDKError('apiKey is required', 'INVALID_API_KEY');
    }
    const result = sdkInitOptionsSchema.safeParse(options);
    if (!result.success) {
        const issues = result.error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`);
        const isApiKeyIssue = result.error.issues.some(issue => issue.path.includes('apiKey'));
        return new SDKError(`Invalid telemetry init options: ${issues.join('; ')}`, isApiKeyIssue ? 'INVALID_API_KEY' : 'INVALID_INIT_OPTIONS', { issues });
    }
    return null;
}
function validateInitOptions(options) {
    const error = checkInitOptions(options);
    if (error)
        throw error;
}
function getQueueUtilization() {
    let utilization = eventQueue.getUtilization();
    const health = TransportRouter.getInstance()?.getHealth();
    if (!health)
        return utilization;
    for (const route of Object.values(health.routes)) {
        if (route.queueCapacity > 0) {
            utilization = Math.max(utilization, route.queueSize / route.queueCapacity);
        }
    }
    return Math.min(1, Math.max(0, utilization));
}
function configureAdaptivePressure(config) {
    adaptivePressure.configure({
        maxMemoryMb: resolveMaxMemoryMb(config.limits.maxMemoryMb),
        getQueueUtilization: getQueueUtilization,
        runtimeMetrics: config.features.runtimeMetrics,
        eventLoopMonitoring: config.features.eventLoopMonitoring,
        gcMonitoring: config.features.gcMonitoring,
        protectApplication: true,
    });
}
async function configurePayloadScrubber(config) {
    const { apiPayloadScrubber } = await import('../processors/sanitizer.js');
    apiPayloadScrubber.configure({
        sensitiveHeaders: [...config.privacy.scrubbing.headers],
        sensitiveKeys: [...config.privacy.scrubbing.fields],
        redactRequestBody: !config.privacy.capture.body,
        redactResponseBody: !config.privacy.capture.response,
    });
}
function pressureFeaturesChanged(diff) {
    return diff.changes.has('features.runtimeMetrics')
        || diff.changes.has('features.eventLoopMonitoring')
        || diff.changes.has('features.gcMonitoring');
}
function updateProfilingConfig(config) {
    runtimeModules.profiling?.getInstance()?.handleConfigChange(config);
}
function filterBufferedEvents(config) {
    eventQueue.filter(event => {
        if (event.type === 'error')
            return config.features.errors && !config.killswitches.disableErrors;
        if (event.type === 'request')
            return config.features.requestCapture && !config.killswitches.disableTracing;
        if (event.type === 'metric')
            return config.features.metrics && !config.killswitches.disableMetrics;
        return true;
    });
}
async function replayBufferedEvents(persisted, router) {
    if (TransportRouter.getInstance() !== router)
        return;
    const killswitch = KillswitchEngine.getInstance();
    if (router && !killswitch?.isSDKDisabled() && persisted.length > 0) {
        let chunkCount = 0;
        let deferredCount = 0;
        for (let index = 0; index < persisted.length; index++) {
            // Yield before admission so full/disabled routes cannot skip this boundary
            // via continue and monopolize the event loop while replaying old files.
            if (index > 0 && index % 100 === 0)
                await new Promise(resolve => setImmediate(resolve));
            if (TransportRouter.getInstance() !== router || isSDKShuttingDown() || client.getState() === 'stopping' || client.getState() === 'stopped')
                return;
            const ev = persisted[index];
            if (ev && typeof ev === 'object' && 'type' in ev) {
                if (!router.send(ev)) {
                    // Queue saturation is recoverable because replay files remain on
                    // disk until their event IDs are acknowledged. Drain once and retry
                    // admission so startup can continue through large offline queues.
                    await router.flushAll();
                    if (!router.send(ev)) {
                        deferredCount++;
                        if (deferredCount === 1 || deferredCount % 1000 === 0) {
                            getLogger().warn('Offline event replay deferred because the transport queue is full', {
                                eventId: ev.eventId,
                                eventType: ev.type,
                                deferredCount,
                            });
                        }
                        continue;
                    }
                }
                chunkCount++;
            }
            if (chunkCount >= 1_000) {
                await router.flushAll();
                chunkCount = 0;
            }
        }
    }
    if (TransportRouter.getInstance() !== router || isSDKShuttingDown() || client.getState() === 'stopping' || client.getState() === 'stopped')
        return;
    const buffered = eventQueue.drainAll();
    for (let index = 0; index < buffered.length; index++) {
        const accepted = processEvent(buffered[index]);
        if (!accepted && (isSDKShuttingDown() || client.getState() === 'stopping' || client.getState() === 'stopped')) {
            persistentStorage.persist(buffered[index]);
        }
        if ((index + 1) % 100 === 0) {
            await new Promise(resolve => setImmediate(resolve));
        }
    }
}
function setupPersistentStorage(apiKey, config, options) {
    const apiKeyHash = createHash('sha256').update(apiKey).digest('hex');
    const optQueue = options.offlineQueue;
    const remoteQueue = config.offlineQueue;
    let enabled = remoteQueue?.enabled ?? false;
    let directory;
    let maxFileSizeBytes = remoteQueue?.maxFileSizeBytes;
    let maxEvents = remoteQueue?.maxEvents;
    let eventTtlMs = remoteQueue?.eventTtlMs;
    let ioTimeoutMs = remoteQueue?.ioTimeoutMs;
    if (optQueue === false) {
        enabled = false;
    }
    else if (optQueue === true) {
        enabled = true;
    }
    else if (typeof optQueue === 'object' && optQueue !== null) {
        enabled = optQueue.enabled ?? true;
        if (optQueue.directory !== undefined)
            directory = optQueue.directory;
        if (optQueue.maxFileSizeBytes !== undefined)
            maxFileSizeBytes = optQueue.maxFileSizeBytes;
        if (optQueue.maxEvents !== undefined)
            maxEvents = optQueue.maxEvents;
        if (optQueue.eventTtlMs !== undefined)
            eventTtlMs = optQueue.eventTtlMs;
        if (optQueue.ioTimeoutMs !== undefined)
            ioTimeoutMs = optQueue.ioTimeoutMs;
    }
    persistentStorage.configure({
        apiKeyHash,
        enabled,
        ...(directory !== undefined ? { directory } : {}),
        ...(maxFileSizeBytes !== undefined ? { maxFileSizeBytes } : {}),
        ...(maxEvents !== undefined ? { maxEvents } : {}),
        ...(eventTtlMs !== undefined ? { eventTtlMs } : {}),
        ...(ioTimeoutMs !== undefined ? { ioTimeoutMs } : {}),
    });
    if (!enabled) {
        return Promise.resolve([]);
    }
    const persistedEventsPromise = persistentStorage.init();
    void persistedEventsPromise.catch(() => { });
    return persistedEventsPromise;
}
async function enterDormantState(_error, options) {
    const logger = getLogger();
    try {
        closePipelineWorker();
    }
    catch { }
    try {
        await TransportRouter.reset();
    }
    catch { }
    try {
        FeatureController.reset();
    }
    catch { }
    try {
        KillswitchEngine.reset();
    }
    catch { }
    try {
        EntitlementGate.reset();
    }
    catch { }
    try {
        SamplingEngine.reset();
    }
    catch { }
    try {
        LimitsEngine.reset();
    }
    catch { }
    try {
        SecurityScrubber.reset();
    }
    catch { }
    ConfigManager.reset();
    client.clearConfig();
    if (client.getState() !== 'stopping' && client.getState() !== 'stopped') {
        if (client.getState() !== 'recovering' && client.getState() !== 'created' && client.getState() !== 'disabled') {
            try {
                client.setState('recovering');
            }
            catch { }
        }
    }
    const decision = classifyError(_error);
    const permanent = _error !== undefined && (decision.permanent || isPermanentError(_error));
    if (permanent) {
        BackgroundRecoveryWorker.stop();
        logger.warn('Control-plane permanent failure during init; recovery worker will not start', {
            reason: decision.reason,
        });
        return;
    }
    const recoveryOptions = options ?? client.options;
    if (recoveryOptions && !isSDKShuttingDown() && client.getState() === 'recovering') {
        BackgroundRecoveryWorker.start(recoveryOptions, {
            activateFn: async (response) => {
                const recoveryRemoteClient = new RemoteConfigClient({
                    apiKey: recoveryOptions.apiKey,
                    initTimeoutMs: recoveryOptions.initTimeoutMs ?? 3_000,
                    initRetries: 0,
                });
                await activateSDK(recoveryRemoteClient, response, recoveryOptions, 'recovery');
            },
        });
    }
}
export const cleanupFailedInitialization = enterDormantState;
