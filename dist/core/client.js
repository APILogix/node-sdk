import { createHash } from 'node:crypto';
import { hostname } from 'node:os';
import { captureResourceOverrides, removeResourceAuthValue, resolveResourceContext } from '../utils/resource-context.js';
import { RingBuffer } from './ring-buffer.js';
import { SDKError } from './errors.js';
import { ConfigManager } from './config-manager.js';
import { SDK_NAME, SDK_VERSION } from '../constants/version.js';
import { resolveApplicationPackage } from '../utils/package-metadata.js';
import { LifecycleStateMachine } from './state.js';
import { SingleFlight } from './single-flight.js';
class SDKClient {
    static instance;
    stateMachine = new LifecycleStateMachine();
    singleFlight = new SingleFlight();
    initMetadataValue = null;
    apiKeyValue = null;
    initIdentityValue = null;
    pendingInitIdentityValue = null;
    optionsValue = null;
    pluginRegistry = [];
    eventProcessorRegistry = [];
    disabledBeforeSendHooksUntil = new WeakMap();
    beforeSendTimeoutCount = 0;
    disabledReasonValue = null;
    detectedResource = Object.freeze({});
    localResource = Object.freeze({});
    resourceValue = null;
    metadataValue = Object.freeze({
        sdkName: SDK_NAME,
        sdkVersion: SDK_VERSION,
        applicationName: 'unknown-application',
        applicationVersion: '0.0.0-unknown',
        // Bootstrap-only placeholder. The authoritative value is applied by
        // `applyRemoteIdentity()` from `config.sdk.projectId` before the SDK
        // is marked initialized — no event can transport with this placeholder.
        projectId: 'unknown-project',
        environment: 'production',
        release: '0.0.0-unknown',
        serverName: hostname(),
    });
    breadcrumbBuffer = new RingBuffer(100);
    constructor() { }
    static getInstance() {
        if (!SDKClient.instance)
            SDKClient.instance = new SDKClient();
        return SDKClient.instance;
    }
    get initialized() {
        const state = this.stateMachine.getState();
        return (state === 'initialized' || state === 'stopping') && ConfigManager.getCurrent()?.isLive() === true;
    }
    getState() {
        return this.stateMachine.getState();
    }
    setState(nextState) {
        this.stateMachine.transition(nextState);
        if (nextState === 'initializing' || nextState === 'initialized') {
            this.disabledReasonValue = null;
        }
    }
    getDisabledReason() {
        return this.disabledReasonValue;
    }
    setDisabledReason(reason) {
        this.disabledReasonValue = reason;
    }
    clearExtensions() {
        this.pluginRegistry.length = 0;
        this.eventProcessorRegistry.length = 0;
    }
    get remoteConfig() {
        return ConfigManager.getCurrent()?.getConfigOrNull() ?? null;
    }
    get initResponse() {
        const config = this.remoteConfig;
        if (!this.initMetadataValue || !config)
            return null;
        return Object.freeze({ ...this.initMetadataValue, config });
    }
    get projectId() {
        return this.remoteConfig?.sdk.projectId ?? null;
    }
    get options() {
        return this.optionsValue;
    }
    get metadata() {
        return this.metadataValue;
    }
    get resource() { return this.resourceValue; }
    setDetectedResource(resource) {
        this.detectedResource = removeResourceAuthValue(resource, this.apiKeyValue ?? '');
        const config = this.remoteConfig;
        if (config)
            this.applyRemoteIdentity(config);
    }
    get plugins() {
        return this.pluginRegistry;
    }
    get eventProcessors() {
        return this.eventProcessorRegistry;
    }
    get breadcrumbs() {
        return this.breadcrumbBuffer;
    }
    setOptions(options) {
        this.optionsValue = options;
        this.apiKeyValue = options.apiKey;
        this.initIdentityValue = createInitIdentity(options);
        this.localResource = removeResourceAuthValue(captureResourceOverrides(options), options.apiKey);
        this.detectedResource = Object.freeze({});
        this.resourceValue = null;
        const applicationPackage = resolveApplicationPackage(options);
        this.metadataValue = Object.freeze({
            sdkName: SDK_NAME,
            sdkVersion: SDK_VERSION,
            applicationName: applicationPackage.name,
            applicationVersion: applicationPackage.version,
            // Bootstrap-only. The validated backend identity (including
            // projectId) is applied via applyRemoteIdentity() before the SDK is
            // marked initialized.
            projectId: this.metadataValue.projectId,
            environment: 'production',
            release: applicationPackage.version,
            serverName: hostname(),
        });
    }
    /**
     * Apply the authoritative identity fields from the active remote
     * configuration snapshot. `projectId` always comes exclusively from
     * `config.sdk.projectId` — never from init options, local config,
     * package.json, environment variables, or any other fallback.
     */
    applyRemoteIdentity(config) {
        this.resourceValue = removeResourceAuthValue(resolveResourceContext(this.detectedResource, this.localResource, config.sdk, {
            name: this.metadataValue.applicationName,
            version: this.metadataValue.applicationVersion,
        }), this.apiKeyValue ?? '');
        const resource = this.resourceValue;
        const stringValue = (key) => typeof resource[key] === 'string' ? resource[key] : undefined;
        const { region: _region, cloudProvider: _provider, serviceName: _service, serviceVersion: _version, ...previous } = this.metadataValue;
        this.metadataValue = Object.freeze({
            ...previous,
            projectId: config.sdk.projectId,
            environment: stringValue('deployment.environment.name') ?? 'unknown',
            release: config.sdk.release,
            serverName: stringValue('host.name') ?? 'unknown',
            ...(stringValue('cloud.region') ? { region: stringValue('cloud.region') } : {}),
            ...(stringValue('cloud.provider') ? { cloudProvider: stringValue('cloud.provider') } : {}),
            ...(stringValue('service.name') ? { serviceName: stringValue('service.name') } : {}),
            ...(stringValue('service.version') ? { serviceVersion: stringValue('service.version') } : {}),
        });
    }
    markInitialized() {
        this.setState('initialized');
    }
    setInitResponse(response) {
        const { config: _config, ...metadata } = response;
        this.initMetadataValue = deepFreeze(structuredClone(metadata));
    }
    clearConfig() {
        if (this.stateMachine.canTransitionTo('recovering')) {
            this.setState('recovering');
        }
        this.initMetadataValue = null;
    }
    clear() {
        if (this.stateMachine.getState() !== 'stopped') {
            this.stateMachine.reset();
        }
        this.initMetadataValue = null;
        this.apiKeyValue = null;
        this.initIdentityValue = null;
        this.pendingInitIdentityValue = null;
        this.optionsValue = null;
        this.detectedResource = Object.freeze({});
        this.localResource = Object.freeze({});
        this.resourceValue = null;
        this.singleFlight.reset();
        this.pluginRegistry.length = 0;
        this.eventProcessorRegistry.length = 0;
        this.disabledBeforeSendHooksUntil = new WeakMap();
        this.beforeSendTimeoutCount = 0;
        this.disabledReasonValue = null;
        this.breadcrumbBuffer.clear();
    }
    getApiKey() {
        if (!this.apiKeyValue)
            throw new SDKError('Telemetry API key missing', 'SDK_API_KEY_MISSING');
        return this.apiKeyValue;
    }
    hasSameIdentity(options) {
        return this.initIdentityValue === createInitIdentity(options);
    }
    setPendingIdentity(options) {
        this.pendingInitIdentityValue = createInitIdentity(options);
    }
    clearPendingIdentity() {
        this.pendingInitIdentityValue = null;
    }
    hasSamePendingIdentity(options) {
        if (this.pendingInitIdentityValue !== null) {
            return this.pendingInitIdentityValue === createInitIdentity(options);
        }
        if (this.initIdentityValue !== null) {
            return this.initIdentityValue === createInitIdentity(options);
        }
        return false;
    }
    get singleFlightCoordinator() {
        return this.singleFlight;
    }
    setInitPromise(promise) {
        this.singleFlight.setPromise(promise);
    }
    getInitPromise() {
        return this.singleFlight.getPromise();
    }
    isInFlight() {
        return this.singleFlight.isInFlight();
    }
    registerPlugin(plugin) {
        if (this.pluginRegistry.some(existing => existing.meta.name === plugin.meta.name)) {
            throw new SDKError(`Plugin "${plugin.meta.name}" is already registered`, 'DUPLICATE_PLUGIN', {
                pluginName: plugin.meta.name,
            });
        }
        this.pluginRegistry.push(plugin);
    }
    unregisterPlugin(plugin) {
        const index = this.pluginRegistry.indexOf(plugin);
        if (index >= 0)
            this.pluginRegistry.splice(index, 1);
    }
    registerEventProcessor(processor) {
        this.eventProcessorRegistry.push(processor);
    }
    unregisterEventProcessor(processor) {
        const index = this.eventProcessorRegistry.indexOf(processor);
        if (index >= 0)
            this.eventProcessorRegistry.splice(index, 1);
    }
    isBeforeSendHookDisabled(hook) {
        const disabledUntil = this.disabledBeforeSendHooksUntil.get(hook);
        if (!disabledUntil)
            return false;
        if (Date.now() >= disabledUntil) {
            this.disabledBeforeSendHooksUntil.delete(hook);
            return false;
        }
        return true;
    }
    disableBeforeSendHook(hook, cooldownMs = 30_000) {
        this.disabledBeforeSendHooksUntil.set(hook, Date.now() + cooldownMs);
        this.beforeSendTimeoutCount++;
    }
    enableBeforeSendHook(hook) {
        this.disabledBeforeSendHooksUntil.delete(hook);
    }
    getBeforeSendTimeoutCount() {
        return this.beforeSendTimeoutCount;
    }
    initBreadcrumbs(capacity) {
        this.breadcrumbBuffer = new RingBuffer(capacity);
    }
}
export const client = SDKClient.getInstance();
function createInitIdentity(options) {
    const attributes = options.resourceAttributes
        ? Object.fromEntries(Object.keys(options.resourceAttributes).sort().map(key => [key, options.resourceAttributes[key]])) : undefined;
    return createHash('sha256').update(options.apiKey).update(JSON.stringify({
        mode: options.mode ?? 'full',
        tailSampling: options.tailSampling !== false,
        otlpTraces: options.otlpTraces,
        otlpMetrics: options.otlpMetrics,
        otlpLogs: options.otlpLogs,
        environment: options.environment, region: options.region, serverName: options.serverName,
        resourceAttributes: attributes, resourceDetection: {
            cloudMetadata: options.resourceDetection?.cloudMetadata !== false,
            timeoutMs: options.resourceDetection?.timeoutMs ?? 300,
        },
    })).digest('hex');
}
function deepFreeze(value) {
    if (value && typeof value === 'object') {
        for (const nested of Object.values(value))
            deepFreeze(nested);
        Object.freeze(value);
    }
    return value;
}
